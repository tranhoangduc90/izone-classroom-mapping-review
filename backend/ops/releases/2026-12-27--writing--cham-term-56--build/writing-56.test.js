import {createHash} from 'node:crypto';
import {studentWritingGrading} from '../src/k56-live/k56-student-writing-release.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {createMiniFixture} from './helpers/mini-answer-sheet-fixture.js';
import {createTermTestWritingGradingService} from '../src/k56-live/term-test-writing-grading.js';
import {createExamPublisher} from '../src/k56-live/portal-sync/client/exam-source.mjs';

const profiles = [
  {slug:'term-test-1-k56', task:2},
  {slug:'term-test-2-k56', task:1},
  {slug:'mini-test-k56', task:2, homework:true},
];
const homeworkUrl = 'https://ducizone.ddns.net/writing/shared/writing-essays/'+'a'.repeat(48)+'/view?v=1';

async function setup(t, profile, active) {
  const {db,pool}=await createMiniFixture({completeSchema:true,examOrder:true});
  t.after(()=>db.close());
  if (!process.env.K67_ORDER_NATIVE_URL) {
    await db.exec('ALTER TABLE assessment.term_test_attempt ADD PRIMARY KEY (id)');
  }
  await db.exec(await readFile(new URL('../db/k56-offline-fixture.sql',import.meta.url),'utf8'));
  await db.query(`INSERT INTO assessment.test_definition
    (slug,title,version,listening_definition,reading_definition,is_active)
    SELECT $1,$1,1,listening_definition,reading_definition,true
    FROM assessment.test_definition WHERE slug='mini-test-lesson-5' `,[profile.slug]);
  await db.exec('CREATE ROLE k56_shared_api');
  await db.exec('BEGIN;'+await readFile(new URL('../db/class-policy.sql',import.meta.url),'utf8')+'COMMIT;');
  if (active) await db.exec("UPDATE assessment_k56.writing_activation SET activated_at=clock_timestamp()-interval '1 second'");
  await db.query('INSERT INTO assessment_k56.term_test_class_access VALUES ($1,1293,true)',[profile.slug]);
  return {db,pool};
}

// Exactly 75/125 words exercises publication at the boundary. Three words exercise the hold.
function taskText(n,veryShort) {
  return 'Synthetic Task '+n+' word'.repeat(veryShort?0:(n===1?72:122));
}

async function insertAttempt(db, {slug,task,veryShort}, student) {
  const {rows:[attempt]}=await db.query(`INSERT INTO assessment.term_test_attempt
    (client_submission_id,test_slug,definition_version,erp_course_class_id,class_name_snapshot,
    erp_student_contact_id,student_name_snapshot,listening_answers,listening_result,listening_submitted_at,
    reading_answers,reading_result,reading_submitted_at,completed_at,combined_result,
    writing_task_1,writing_task_2,writing_started_at,writing_updated_at,writing_submitted_at,exam_mode,attempt_mode)
    VALUES ($1,$2,1,1293,'IC2304',$3,'Synthetic learner','{}','{}',now(),
      '{}','{}',now(),now(),'{}',$4,$5,now(),now(),now(),'lis_first','cbt') RETURNING id `,
    [randomUUID(),slug,student,task===1?taskText(1,veryShort):'',task===2?(slug==='mini-test-k56'?'I gett ready. They can feel':taskText(2,veryShort)):'']);
  await db.query('INSERT INTO assessment_k56.term_test_roster VALUES ($1,1293,$2,true)',[slug,student]);
  return {attemptToken:attempt.id,testSlug:slug,task1:taskText(1,veryShort),task2:slug==='mini-test-k56'?'I gett ready. They can feel':taskText(2,veryShort),
    taskDefinitions:[{id:'task'+task,prompt:'Synthetic prompt'}]};
}

function resultFor({task,homework}, score=6) {
  if(homework)return {mode:'homework',lmsUrl:homeworkUrl};
  const components={TA:['ta_key_features_overview','ta_data_support'],
    TR:['tr_task_coverage','tr_position','tr_idea_development'],
    CC:['cc_organization','cc_cohesive_devices','cc_referencing'],
    LR:['lr_range','lr_word_choice','lr_word_formation_spelling'],GRA:['gra_detail']};
  return {taskScore:score,report:'Thiếu từ nên áp trần điểm 5.',criteria:[task===1?'TA':'TR','CC','LR','GRA'].map(code=>({
    code,bandScore:score,feedback:({
      CC:'Bài đủ 260 từ, không mắc các lỗi giới hạn điểm số.',
      LR:'Điểm bị giới hạn ở 5 do nhiều yếu tố. Thứ nhất, chỉ có 173 từ. Thứ hai, bài thiếu ví dụ.',
      GRA:'Độ dài đạt yêu cầu, nhưng sai số liệu nên không thể vượt 5.'
    })[code]??'Synthetic feedback',components:components[code].map(id=>({code:id,label:id,feedback:'Synthetic detail'})),
  }))};
}

async function startCollect(db, service, profile, student, workerId) {
  const submission=await insertAttempt(db,profile,student);
  await service.ensureSubmission(submission);
  const [dispatch]=await service.claimJobs({workerId,limit:1,testSlug:profile.slug});
  assert.equal(dispatch.jobType,'dispatch');
  await service.completeDispatch({jobId:dispatch.jobId,workerId,sourceRecordId:'synthetic-record'});
  await db.query(`UPDATE assessment.term_test_writing_grading_job
    SET next_attempt_at=now() WHERE idempotency_key=$1 `,[dispatch.runKey+':collect']);
  const [collect]=await service.claimJobs({workerId,limit:1,testSlug:profile.slug});
  assert.equal(collect.jobType,'collect');
  return {submission,input:{jobId:collect.jobId,workerId,runKey:collect.runKey,result:resultFor(profile)}};
}

async function readResult(db, submission) {
  const {rows:[row]}=await db.query(`SELECT final.writing_score::float AS score,run.task_number,
    run.result_json,job.status,job.attempt_count
    FROM assessment.term_test_writing_grading_final final
    JOIN assessment.term_test_writing_grading_run run ON run.attempt_id=final.attempt_id AND run.grading_version=final.grading_version
    JOIN assessment.term_test_writing_grading_job job ON job.run_id=run.id AND job.job_type='collect'
    WHERE final.attempt_id=$1 AND final.status='ready' `,[submission.attemptToken]);
  return row;
}

const shortProfiles=profiles.filter(p=>!p.homework).map(p=>({...p,veryShort:true}));
for (const profile of [...profiles,...shortProfiles]) for(const active of [false,true]) {
  test(profile.slug+(profile.veryShort?' three words':'')+' first grant '+(active?'after':'before')+' activation',async t=>{
    const {db,pool}=await setup(t,profile,active);
    await db.exec("UPDATE assessment_k56.writing_activation SET activated_at=clock_timestamp(); UPDATE assessment_k56.term_test_class_access SET enabled=false; UPDATE assessment_k56.term_test_class_access SET enabled=true");
    const sent=[];
    const syncErpGrades=async data=>{sent.push(data);return {status:'synced'};};
    const service=createTermTestWritingGradingService({pool,syncErpGrades,classPolicyReader:true,miniReader:true});
    const {input,submission}=await startCollect(db,service,profile,900001,'synthetic-worker');
    {
      // A second run must not borrow the first run's approved source, even if it has no policy.
      const extra=await db.query(`SELECT r.id FROM assessment.term_test_writing_grading_run r
        JOIN assessment.term_test_writing_grading_job j ON j.run_id=r.id WHERE j.id=$1`,[input.jobId]);
      const runId=extra.rows[0].id;
      for (const inherited of active ? [true,false] : [false]) {
        const shadow=randomUUID(), jobId=randomUUID(), runKey=input.runKey+'-other-'+inherited;
        const data={id:shadow,run_key:runKey,grading_version:inherited?2:3,essay_text:'',word_count:0};
        if(!inherited)data.result_json={};
        if(!active)Object.assign(data,{status:'complete',task_score:2.5,completed_at:new Date().toISOString()});
        await db.query(`INSERT INTO assessment.term_test_writing_grading_run
          SELECT (jsonb_populate_record(null::assessment.term_test_writing_grading_run,to_jsonb(r)||$1::jsonb)).*
          FROM assessment.term_test_writing_grading_run r WHERE id=$2`,[JSON.stringify(data),runId]);
        await db.query(`INSERT INTO assessment.term_test_writing_grading_job
          SELECT (jsonb_populate_record(null::assessment.term_test_writing_grading_job,to_jsonb(j)||$1::jsonb)).*
          FROM assessment.term_test_writing_grading_job j WHERE id=$2`,
          [JSON.stringify({id:jobId,run_id:shadow,idempotency_key:runKey+':collect',...(active?{}:{status:'complete',completed_at:new Date().toISOString(),lease_until:null})}),input.jobId]);
        if(!active){
          // A completed legacy receipt is still idempotent. It must not publish a second score.
          const replay=await service.completeResult({...input,jobId,runKey});
          assert.equal(replay.status,'duplicate');
          assert.equal(sent.length,0);
          continue;
        }
        await assert.rejects(service.completeResult({...input,jobId,runKey}),{code:'WRITING_POLICY_MISMATCH'});
        const other=await db.query('SELECT task_score,status FROM assessment.term_test_writing_grading_run WHERE id=$1',[shadow]);
        assert.equal(other.rows[0].task_score,null);
        assert.notEqual(other.rows[0].status,'complete');
      }
    }
    if(!profile.homework){
      input.result.criteria[0].bandScore=7;
      await assert.rejects(service.completeResult({...input,result:{...input.result,taskScore:7}}),{code:'WRITING_GRADING_SCORE_MISMATCH'});
      const missing=structuredClone(input);
      missing.result.criteria[1].components.pop();
      await assert.rejects(service.completeResult(missing),{code:'WRITING_GRADING_INCOMPLETE_COMPONENTS'});
    }
    const receiver=createTermTestWritingGradingService({pool,syncErpGrades,classPolicyReader:false,miniReader:false});
    if(profile.homework && active){
      const bad=structuredClone(input);
      bad.result.lmsUrl+='&v=2';
      await assert.rejects(receiver.completeResult(bad),{code:'WRITING_POLICY_MISMATCH'});
    }
    if(active){
      const field='writing_task_'+profile.task;
      const set=value=>db.query('UPDATE assessment.term_test_attempt SET '+field+'=$1 WHERE id=$2',[value,submission.attemptToken]);
      await set('');
      await assert.rejects(receiver.completeResult(input),{code:'WRITING_SOURCE_CHANGED'});
      assert.equal(sent.length,0);
      assert.equal((await receiver.getStatus(submission.attemptToken)).ready,false);
      await set(submission['task'+profile.task]);
    }
    await receiver.completeResult(input);
    const r=await readResult(db,submission);
    if(profile.veryShort && active){
      assert.equal(r,undefined);
      assert.equal(sent.length,0);
      const held=await receiver.getStatus(submission.attemptToken);
      assert.equal(held.status,'review_required');
      assert.equal(held.reviewReason,'short_high');
      assert.equal(held.writingScore,null);
      assert.equal((await receiver.completeResult(input)).status,'duplicate');
      assert.equal(sent.length,0);
      return;
    }
    if(profile.homework){
      assert.equal(r.score,null);
      assert.equal(r.result_json.mode,'homework');
      assert.equal(r.result_json.lmsUrl,homeworkUrl);
      assert.equal(sent.length,0);
      const read=()=>receiver.getStatus(submission.attemptToken);
      const ready=await read();
      assert.deepEqual(await read(),ready);
      if(active){
        assert.equal(ready.guidance.revision,1);
        // A stray pending row sorts before Task 2 and has no result_json.
        // It must neither crash status nor let a versioned receipt fall back to legacy.
        await db.query(`INSERT INTO assessment.term_test_writing_grading_run
          (attempt_id,task_number,grading_version,run_key,prompt_text,essay_text)
          SELECT attempt_id,1,grading_version,$2,'Synthetic','' FROM assessment.term_test_writing_grading_run
          WHERE attempt_id=$1 AND task_number=2 AND grading_version=1`,[submission.attemptToken,randomUUID()]);
        const mixed=await read();
        assert.equal(mixed.reviewReason,'submission_mismatch');
        assert.equal(mixed.lmsUrl,undefined);
        assert.equal(mixed.guidance,undefined);
        await db.query('DELETE FROM assessment.term_test_writing_grading_run WHERE attempt_id=$1 AND task_number=1',[submission.attemptToken]);
        assert.deepEqual(await read(),ready);
        assert.deepEqual(ready.guidance.notes.map(n=>[n.kind,n.value]),[['correction','get'],['question',null]]);
        const released=new Date(ready.readyAt).getTime()+7200000;
        for(const when of [released-1,released]){
          const view=studentWritingGrading(profile.slug,ready,when);
          assert.equal(!!view.guidance,when===released);
          assert.equal(!!view.lmsUrl,when===released);
        }
        await db.query("UPDATE assessment.term_test_attempt SET writing_task_2='Another draft' WHERE id=$1",[submission.attemptToken]);
        const mismatch=await read();
        assert.equal(mismatch.guidance,undefined);
        assert.equal(mismatch.lmsUrl,undefined,'Do not expose a different essay');
        assert.equal(mismatch.status,'review_required');
        assert.equal(mismatch.reviewReason,'submission_mismatch');
        assert.equal(studentWritingGrading(profile.slug,mismatch,released-1).reviewReason,undefined);
        assert.equal(studentWritingGrading(profile.slug,mismatch,released).reviewReason,'submission_mismatch');
      }else {
        assert.equal(ready.guidance,undefined);
        assert.equal(ready.lmsUrl,homeworkUrl);
        assert.equal(ready.reviewReason,undefined);
      }
    }else{
      const want=active?6.5:6;
      assert.equal(r.score,want);
      assert.equal(r.result_json.taskScore,6);
      if(active)assert.equal(r.result_json.rawMean,6.25);
      assert.equal(sent.length,1);
      assert.equal(sent[0].grades.writing,want);
      const status=await receiver.getStatus(submission.attemptToken);
      assert.equal(status.writingScore,want);
      assert.equal(status.tasks[0].evidenceReview?.code,active?(status.tasks[0].taskNumber===1?'TA':'TR'):undefined);
      assert.equal('essay_text' in status.tasks[0],false);
      for(const t of status.tasks){
        const expected=createHash('sha256').update(taskText(t.taskNumber,profile.veryShort),'utf8').digest('hex');
        assert.equal(t.reviewTextSha256,active?expected:undefined);
      }
      assert.deepEqual(status.tasks[0].lengthReview?.possibleCaps,active?['report','criteria.2.feedback']:undefined);
      assert.equal(status.tasks[0].report,'Thiếu từ nên áp trần điểm 5.');
    }
    assert.equal((await receiver.completeResult(input)).status,'duplicate');
    if(active){
      const changed=structuredClone(input);
      if(profile.homework)changed.result.lmsUrl=homeworkUrl.replace('?v=1','?v=2');
      else changed.result.criteria[0].components[0].feedback='Different explanation';
      const before=await receiver.getStatus(submission.attemptToken);
      await assert.rejects(receiver.completeResult(changed),{code:'WRITING_GRADING_RECEIPT_CONFLICT'});
      assert.deepEqual(await receiver.getStatus(submission.attemptToken),before);
      if(!profile.homework){
        // A selected final from another version cannot be combined with this run.
        await db.query('UPDATE assessment.term_test_writing_grading_final SET grading_version=2 WHERE attempt_id=$1',[submission.attemptToken]);
        const held=await receiver.getStatus(submission.attemptToken);
        assert.equal(held.status,'review_required');
        assert.equal(held.reviewReason,'writing_run_mismatch');
        assert.equal(held.writingScore,null);
        assert.deepEqual(held.tasks,[]);
        await db.query('UPDATE assessment.term_test_writing_grading_final SET grading_version=1 WHERE attempt_id=$1',[submission.attemptToken]);
        assert.equal((await receiver.getStatus(submission.attemptToken)).ready,true);
        const reportOnly=structuredClone(input);
        reportOnly.result.report='Different overall report, same criteria and scores.';
        await assert.rejects(receiver.completeResult(reportOnly),{code:'WRITING_GRADING_RECEIPT_CONFLICT'});
        assert.deepEqual(await receiver.getStatus(submission.attemptToken),before);
      }
    }
    assert.equal(sent.length,profile.homework?0:1);
  });
}
