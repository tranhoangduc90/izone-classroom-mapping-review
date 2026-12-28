import {createHash} from 'node:crypto';
import { resolveClassExam } from '../src/writing-class-policy.js';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { calculateWritingTaskScore, calculateTermTestWritingOverall } from '../src/term-test-writing-grading.js';
import { finalHalf, sumBands } from '../src/writing-policy.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createMiniFixture } from './helpers/mini-answer-sheet-fixture.js';
import { createTermTestWritingGradingService } from '../src/term-test-writing-grading.js';
const workerId = 'synthetic-writer';
// Rounding and version tests must not trigger the separate very-short response review.
function fixtureEssay(task,delta=0){
  return 'Synthetic Task '+task+' '+'word '.repeat((task===1?75:125)+delta-3).trim();
}
async function seedAttempt(db, studentId, slug = 'term-test-2',delta=0) {
  const { rows: [row] } = await db.query(`INSERT INTO assessment.term_test_attempt
    (client_submission_id,test_slug,definition_version,erp_course_class_id,class_name_snapshot,
    erp_student_contact_id,student_name_snapshot,listening_answers,listening_result,listening_submitted_at,
    reading_answers,reading_result,reading_submitted_at,completed_at,combined_result,
    writing_task_1,writing_task_2,writing_started_at,writing_updated_at,writing_submitted_at,exam_mode,exam_delivery)
    VALUES ($1,$2,1,$4,$5,$3,'Synthetic learner','{}','{}',now(),
    '{}','{}',now(),now(),'{}',$6,$7,now(),now(),now(),'lis_first','cbt')
    RETURNING id`, [randomUUID(), slug, studentId,studentId===900001?1293:8012,studentId===900001?'IC2304':'IC8012',fixtureEssay(1),fixtureEssay(2,delta)]);
  return row.id;
}

function taskResult(taskNumber) {
  return { taskScore: 6, criteria: [taskNumber === 1 ? 'TA' : 'TR', 'CC', 'LR', 'GRA']
    .map(code => ({ code, bandScore: 6, feedback: 'Synthetic feedback' })) };
}

async function collectJobs(db, service, attempts, slug = 'term-test-2') {
  const taskNumbers = slug === 'term-test-1' ? [2] : [1, 2];
  for (const attemptToken of attempts) {
    await service.ensureSubmission({ attemptToken, testSlug: slug,
      taskDefinitions: taskNumbers.map(n => ({ id: `task${n}`, prompt: 'Synthetic writing prompt' })) });
  }
  await db.query(`INSERT INTO assessment.term_test_writing_grading_job
    (run_id,job_type,idempotency_key,status,worker_id,leased_at,lease_until)
    SELECT id,'collect',run_key||':collect','processing',$1,now(),now()+interval '10 minutes'
    FROM assessment.term_test_writing_grading_run WHERE attempt_id=ANY($2::uuid[])`, [workerId, attempts]);
  const { rows } = await db.query(`SELECT job.id,run.run_key,run.attempt_id,run.task_number
    FROM assessment.term_test_writing_grading_job AS job
    JOIN assessment.term_test_writing_grading_run AS run ON run.id=job.run_id
    WHERE job.job_type='collect' AND run.attempt_id=ANY($1::uuid[]) ORDER BY run.task_number`, [attempts]);
  return rows.map(row => ({ attemptId: row.attempt_id, taskNumber: row.task_number,
    input: { jobId: row.id, runKey: row.run_key, workerId, result: taskResult(row.task_number) } }));
}

for (const mode of ['legacy','v2']) test('Term 67: '+mode+' callbacks, service recreation and receipt readback', async t=>{
  const {db,pool}=await createMiniFixture({completeSchema:true,examOrder:true});
  t.after(()=>db.close());
  await db.exec(await readFile(new URL('../db/017-writing-scope.sql',import.meta.url),'utf8'));
  await db.query("INSERT INTO assessment.test_definition (slug,title,version,listening_definition,reading_definition,is_active) SELECT 'term-test-2','Demo',1,listening_definition,reading_definition,true FROM assessment.test_definition WHERE slug='mini-test-lesson-5'");
  const ids=[];
  const ddl=await readFile(new URL('../db/writing-class-policy.sql',import.meta.url),'utf8');
  await db.exec('BEGIN;'+ddl+'COMMIT;');
  await db.exec("UPDATE assessment.writing_activation SET activated_at=clock_timestamp()-interval '1 second' WHERE slug='term-test-2'");
  await db.exec("INSERT INTO mapping.classroom_course_mapping VALUES(8012,'IC8012'); UPDATE mapping.student_mapping_review SET erp_course_class_id=8012 WHERE erp_student_contact_id=900002");
  await db.exec("UPDATE assessment.writing_activation SET activated_at=NULL");
  const context=await readFile(new URL('../db/001-context.sql',import.meta.url),'utf8');
  for (const name of ['reviewer_account','reviewer_session','reviewer_class_access']) {
    if (!(await db.query('SELECT to_regclass($1) AS present',['mapping.'+name])).rows[0].present) {
      const from=context.indexOf('CREATE TABLE mapping.'+name+' (');
      assert.ok(from>=0);
      await db.exec(context.slice(from,context.indexOf(');',from)+2));
    }
  }
  const makeApi=service=>request(createApp({pool,config:{authMode:'legacy',legacyReviewToken:'fixture-only-key',
    allowedOrigins:new Set(),trustProxyHops:0,writingTestSyncSecret:'fixture-only-writer',term2ParallelEntryMode:'on'},
    termTestWritingGradingService:service,
    termTestAssetService:{supports:()=>true,getTiming:()=>({writingDurationMinutes:60}),
      getContent:async()=>({writing:{tasks:[1,2].map(n=>({id:'task'+n,prompt:'Synthetic writing prompt'}))}})}}));
  for(const [student,classCode,want] of [[900001,'IC2304',6.5],[900002,'IC8012',7]]) {
    const id=await seedAttempt(db,student);
    ids.push(id);
    const delivered=[];
    const syncErpGrades=async payload=>{delivered.push(payload);return {status:'synced'};};
    const start=createTermTestWritingGradingService({pool,resolveExam:resolveClassExam});
    const jobs=await collectJobs(db,start,[id]);
    const initial=(await db.query('select status from assessment.term_test_writing_grading_final where attempt_id=$1',[id])).rows;
    assert.deepEqual(initial,[{status:'waiting'}]);
    const receiver=createTermTestWritingGradingService({pool,syncErpGrades});
    const exam=await resolveClassExam(db,{test_slug:'term-test-2',definition_version:1,erp_course_class_id:student===900001?1293:8012});
    // This branch exercises a grant strictly after activation, even on a coarse clock.
    if(student===900002)assert.ok(exam.createdMs>exam.activatedMs);
    else assert.equal(exam,null);
    if(mode==='v2')jobs.reverse();
    for (const [i,job] of jobs.entries()) {
      const result=job.input.result;
      const taskIndex=job.taskNumber-1;
      result.criteria.forEach((c,k)=>c.bandScore=[[8,7,8,8],[6,6,6,7]][taskIndex][k]);
      result.taskScore=taskIndex===0?7.5:6;
      if (i===0) {
        // A second run must not borrow the first run's approved source, even if it has no policy.
        const extra=await db.query(`SELECT r.id FROM assessment.term_test_writing_grading_run r
          JOIN assessment.term_test_writing_grading_job j ON j.run_id=r.id WHERE j.id=$1`,[job.input.jobId]);
        const runId=extra.rows[0].id;
        for (const inherited of exam ? [true,false] : [false]) {
          const shadow=randomUUID(), jobId=randomUUID(), runKey=job.input.runKey+'-other-'+inherited;
          const data={id:shadow,run_key:runKey,grading_version:inherited?2:3,essay_text:'',word_count:0};
          if(!inherited)data.result_json={};
          if(!exam)Object.assign(data,{status:'complete',task_score:2.5,completed_at:new Date().toISOString()});
          await db.query(`INSERT INTO assessment.term_test_writing_grading_run
            SELECT (jsonb_populate_record(null::assessment.term_test_writing_grading_run,to_jsonb(r)||$1::jsonb)).*
            FROM assessment.term_test_writing_grading_run r WHERE id=$2`,[JSON.stringify(data),runId]);
          await db.query(`INSERT INTO assessment.term_test_writing_grading_job
            SELECT (jsonb_populate_record(null::assessment.term_test_writing_grading_job,to_jsonb(j)||$1::jsonb)).*
            FROM assessment.term_test_writing_grading_job j WHERE id=$2`,
            [JSON.stringify({id:jobId,run_id:shadow,idempotency_key:runKey+':collect',...(exam?{}:{status:'complete',completed_at:new Date().toISOString(),lease_until:null})}),job.input.jobId]);
          if(!exam){
            // A completed legacy receipt is still idempotent. It must not publish a second score.
            const replay=await receiver.completeResult({...job.input,jobId,runKey});
            assert.equal(replay.status,'duplicate');
            assert.equal(delivered.length,0);
            continue;
          }
          await assert.rejects(receiver.completeResult({...job.input,jobId,runKey}),{code:'WRITING_POLICY_MISMATCH'});
          const other=await db.query('SELECT task_score,status FROM assessment.term_test_writing_grading_run WHERE id=$1',[shadow]);
          assert.equal(other.rows[0].task_score,null);
          assert.notEqual(other.rows[0].status,'complete');
        }
      }
      if(i===0) {
        await assert.rejects(receiver.completeResult({...job.input,result:{...result,taskScore:8}}),{code:'WRITING_GRADING_SCORE_MISMATCH'});
        await assert.rejects(receiver.completeResult({...job.input,runKey:'other'}));
      }
      const api=makeApi(receiver);
      // Length statements must be connected to an actual cap, not just nearby.
      const feedback = [
        taskIndex ? 'Điểm bị giới hạn ở 5 do nhiều yếu tố. Bài viết chỉ có 173từ.'
                  : 'Điểm bị giới hạn ở 5 vì hai lý do. 1) Chỉ có 173 từ. 2) Ví dụ chưa đủ.',
        'Bài đủ 260 từ, không mắc các lỗi giới hạn điểm số. Không có giới hạn điểm theo số từ. '
          + 'Không có yếu tố giới hạn điểm về độ dài. Không có mức giới hạn điểm theo số từ.',
        taskIndex ? 'Điểm bị giới hạn ở 5 vì hai lý do. Thứ nhất, chỉ có 173 từ. Thứ hai, bài thiếu ví dụ.'
                  : 'Điểm bị giới hạn ở 5 do nhiều yếu tố. Bài viết chỉ có 173 từ.',
        'Độ dài đạt yêu cầu, nhưng sai số liệu nên không thể vượt 5. '
          + 'Điểm bị giới hạn ở 5 do hai lý do. Ví dụ thứ nhất có 20 từ. '
          + 'Điểm bị giới hạn ở 5 do lỗi ngữ pháp. Bài viết chỉ có 173 từ.'
      ];
      job.input.result.criteria.forEach((criterion,k)=>{criterion.feedback=feedback[k];});
      const send=()=>api.post('/api/term-tests/writing-grading/jobs/result');
      await send().send(job.input).expect(401);
      const bad=structuredClone(job.input);
      bad.result.criteria[0].bandScore=null;
      await send().set('x-writing-test-sync','fixture-only-writer').send(bad).expect(400);
      const {result:ignored,...identity}=job.input;
      const v2={protocol:'criteria-v2',taskNumber:job.taskNumber,examId:exam?.id??999,
        halfSum:taskIndex===0?62:50,criteria:result.criteria};
      const submit=body=>send().set('x-writing-test-sync','fixture-only-writer').send(body);
      const packet={...identity,resultV2:v2};
      await submit({...packet,result}).expect(400);
      await submit({...job.input,result:{...result,protocol:'unknown'}}).expect(400);
      await submit({...packet,resultV2:{...v2,examId:v2.examId+1}}).expect(409);
      await submit({...packet,resultV2:{...v2,halfSum:1}}).expect(409);
      await submit({...packet,resultV2:{...v2,taskNumber:3-job.taskNumber}}).expect(409);
      if(!exam)await submit(packet).expect(409);
      assert.equal((await receiver.getStatus(id)).ready,false);
      const sent=exam && mode==='v2'?packet:job.input;
      if (exam) {
        const prior=await receiver.getStatus(id);
        for(const n of [1,2]) {
          const change=value=>db.query('UPDATE assessment.term_test_attempt SET writing_task_'+n+'=$1 WHERE id=$2',[value,id]);
          await change(n===1?'':'A later answer');
          await submit(sent).expect(409);
          assert.deepEqual(await receiver.getStatus(id),prior);
          assert.equal(delivered.length,0);
          await change(fixtureEssay(n));
        }
      }
      await submit(sent).expect(200);
      const confirmed=await receiver.getStatus(id);
      const count=delivered.length;
      const duplicate=await submit(sent).expect(200);
      assert.equal(duplicate.body.status,'duplicate');
      if(exam) {
        for(const mutation of ['feedback','band','report']){
          const changed=structuredClone(sent);
          const data=changed.resultV2??changed.result;
          if(mutation==='feedback')data.criteria[0].feedback='Different feedback';
          if(mutation==='report')data.report='Different report';
          if(mutation==='band'){
            const a=data.criteria[0],b=data.criteria[3];
            a.bandScore-=1;
            b.bandScore+=1;
          }
          await submit(changed).expect(409);
        }
        assert.deepEqual(await receiver.getStatus(id),confirmed);
        assert.equal(delivered.length,count);
      }
      assert.equal((await receiver.getStatus(id)).ready,i===1);
    }
    const reopened=createTermTestWritingGradingService({pool});
    const receipt=await reopened.getStatus(id);
      for(const t of receipt.tasks){
        const expected=createHash('sha256').update(fixtureEssay(t.taskNumber),'utf8').digest('hex');
        assert.equal(t.reviewTextSha256,want===7?expected:undefined);
      }
    assert.equal(receipt.writingScore,want);
    if(want===7)assert.deepEqual(receipt.tasks.map(r=>r.protocol),Array(2).fill(mode==='v2'?'criteria-v2':'legacy-v1'));
    if(want===7)assert.deepEqual(receipt.tasks.map(r=>r.rawMean),[7.75,6.25]);
    assert.equal(delivered.length,1);
    assert.equal((await receiver.completeResult(jobs[1].input)).status,'duplicate');
    assert.equal(delivered.length,1);
    assert.deepEqual(await reopened.getStatus(id),receipt);
    assert.equal(delivered[0].grades.writing,want);
    assert.equal(delivered[0].attemptToken,id);
    assert.equal(delivered[0].studentId,String(student));
    assert.equal(delivered[0].classId,student===900001?'1293':'8012');
    const api=makeApi(reopened);
    const ref=student===900001?'11111111-1111-4111-8111-111111111111':'44444444-4444-4444-8444-444444444444';
    const url='/api/term-tests/teacher/results?class='+classCode+'&test=term-test-2';
    await api.get(url).expect(401);
    const before=(await db.query('SELECT * FROM assessment.term_test_writing_grading_final ORDER BY attempt_id')).rows;
    for (let n=0;n<2;n++){
      const learner=await api.post('/api/term-tests/result').send({attemptToken:id}).expect(200);
      assert.equal(learner.body.writing.grading.writingScore,want);
      for(const task of learner.body.writing.grading.tasks){
        assert.equal(task.evidenceReview?.code,want===7?(task.taskNumber===1?'TA':'TR'):undefined);
        assert.equal('essay_text' in task,false);
        assert.deepEqual(task.lengthReview?.possibleCaps,want===7?['criteria.0.feedback','criteria.2.feedback']:undefined);
      }
      const teacher=await api.get(url).set('x-review-token','fixture-only-key').expect(200);
      assert.equal(teacher.body.students.find(s=>s.ref===ref)?.writing.writingScore,want);
      if(mode==='v2' && n===0) {
        for(const task of [1,2]) {
          const endpoint='/api/term-tests/teacher/writing-detail?class='+classCode+'&test=term-test-2&student='+ref+'&task='+task;
          await api.get(endpoint).expect(401);
          const get=()=>api.get(endpoint).set('x-review-token','fixture-only-key').expect(200);
          const first=(await get()).body.writing;
          assert.deepEqual((await get()).body.writing,first);
          assert.deepEqual(first.lengthReview?.possibleCaps,want===7?['criteria.0.feedback','criteria.2.feedback']:undefined);
        }
      }
      const basis=teacher.body.students.find(s=>s.ref===ref).writing.scoreBasis;
      assert.deepEqual(basis,want===7?{version:'term-final-half-v2',task1Mean:7.75,task2Mean:6.25}:undefined);
      if(basis)for(const task of learner.body.writing.grading.tasks){
        assert.equal(basis['task'+task.taskNumber+'Mean'],task.rawMean);
      }
    }
    assert.deepEqual((await db.query('SELECT * FROM assessment.term_test_writing_grading_final ORDER BY attempt_id')).rows,before);
    if (want===7) {
      // A selected final from another version cannot be combined with this run.
      await db.query('UPDATE assessment.term_test_writing_grading_final SET grading_version=2 WHERE attempt_id=$1',[id]);
      const held=await reopened.getStatus(id);
      assert.equal(held.status,'review_required');
      assert.equal(held.reviewReason,'writing_run_mismatch');
      assert.equal(held.writingScore,null);
      assert.deepEqual(held.tasks,[]);
      await db.query('UPDATE assessment.term_test_writing_grading_final SET grading_version=1 WHERE attempt_id=$1',[id]);
      assert.equal((await reopened.getStatus(id)).ready,true);
      const retake=await seedAttempt(db,student);
      await db.query("UPDATE assessment.term_test_attempt SET writing_scope='lr_only',writing_source_attempt_id=$1,writing_submitted_at=NULL,writing_task_1='',writing_task_2='' WHERE id=$2",[id,retake]);
      const read=async()=>{
        const response=await makeApi(start).post('/api/term-tests/result').send({attemptToken:retake}).expect(200);
        assert.equal(response.body.writing.sourceAttemptId,null);
        assert.equal(response.body.writing.task2,'');
        return response.body.writing.grading;
      };
      const legacyView=await api.get(url).set('x-review-token','fixture-only-key').expect(200);
      assert.equal(legacyView.body.students.find(s=>s.ref===ref).writing.listeningReadingRetake,undefined);
      const activeReader=makeApi(start);
      await activeReader.get(url).expect(401);
      const teacherRetake=async()=>{
        const teacher=await activeReader.get(url).set('x-review-token','fixture-only-key').expect(200);
        const target=teacher.body.students.find(s=>s.ref===ref);
        const info=target.writing.listeningReadingRetake;
        assert.deepEqual(Object.keys(info).sort(),['completedAt','sourceAt','verificationRequired','writingScore']);
        assert.ok(info.completedAt);
        assert.ok(!JSON.stringify(info).includes(retake));
        return info;
      };
      const inherited=await read();
      const teacherOriginal=await teacherRetake();
      assert.ok(teacherOriginal.sourceAt);
      assert.equal(teacherOriginal.writingScore,7);
      assert.equal(teacherOriginal.verificationRequired,false);
      assert.equal(inherited.writingScore,7);
      assert.equal(inherited.verificationRequired,false);
      assert.deepEqual(inherited.tasks,[]);
      assert.deepEqual(await read(),inherited);
      // A newer unapproved submission cannot replace an already returned result.
      const competing=await seedAttempt(db,student);
      const disputed=await read();
      assert.equal(disputed.writingScore,7);
      assert.equal(disputed.verificationRequired,true);
      assert.deepEqual(await teacherRetake(),{...teacherOriginal,verificationRequired:true});
      await db.query('UPDATE assessment.term_test_attempt SET superseded_at=now() WHERE id=$1',[competing]);
      assert.deepEqual(await read(),inherited);
      const invalid=async()=>{
        const held=await read();
        assert.equal(held.ready,false);
        const waiting=await teacherRetake();
        assert.equal(waiting.writingScore,null);
        assert.equal(waiting.verificationRequired,true);
        assert.equal(held.status,'verifying');
        assert.equal(held.writingScore,null);
        assert.equal(held.verificationRequired,true);
      };
      await db.query('UPDATE assessment.term_test_attempt SET superseded_at=now() WHERE id=$1',[id]);
      await invalid();
      await db.query('UPDATE assessment.term_test_attempt SET superseded_at=null WHERE id=$1',[id]);
      const tamper=async version=>db.query(
        "UPDATE assessment.term_test_writing_grading_run SET result_json=jsonb_set(result_json,'{policy,version}',to_jsonb($2::text)) WHERE attempt_id=$1 AND task_number=1",
        [id,version]);
      // A finalized score alone is not enough if the linked submission has changed.
      for (const n of [1,2]) {
        const update=async value=>db.query('UPDATE assessment.term_test_attempt SET writing_task_'+n+'=$1 WHERE id=$2',[value,id]);
        for (const replacement of ['', 'Different writing']) {
          await update(replacement);
          await invalid();
          await invalid();
        }
        await update(fixtureEssay(n));
        assert.deepEqual(await read(),inherited);
      }
      assert.equal(delivered.length,1);
      assert.deepEqual((await db.query('SELECT * FROM assessment.term_test_writing_grading_final ORDER BY attempt_id')).rows,before);
      await tamper('unknown');
      await invalid();
      await tamper('term-final-half-v2');
      assert.deepEqual(await read(),inherited);
      for(const other of [ids[0],null]){
        await db.query('UPDATE assessment.term_test_attempt SET writing_source_attempt_id=$1 WHERE id=$2',[other,retake]);
        const held=await read();
        assert.equal(held.status,'verifying');
        assert.equal(held.writingScore,null);
      }
      const query='SELECT count(*)::integer AS n FROM assessment.term_test_writing_grading_run WHERE attempt_id=$1';
      assert.equal((await db.query(query,[retake])).rows[0].n,0);
    }
    console.log({classCode,score:receipt.writingScore,deliveries:delivered.length});
  }
  assert.equal((await createTermTestWritingGradingService({pool}).getStatus(ids[0])).writingScore,6.5);
});
test('Twenty synthetic examples with the same means, legacy and final-only rounding',()=>{
  const rows=[
    [[6],6,6],[[4.75],4.5,5],[[6.25],6,6.5],[[7],7,7],[[6],6,6],
    [[7],7,7],[[6.25],6,6.5],[[6.25],6,6.5],[[6.5],6.5,6.5],[[6.75],6.5,7],
    [[5.25],5,5.5],[[5.25],5,5.5],[[6.5],6.5,6.5],[[5.5],5.5,5.5],[[5.25],5,5.5],
    [[7.75,6.25],6.5,7],[[5.25,5.25],5,5.5],[[6,6],6,6],[[6.25,4.75],5,5.5],[[5.25,5.5],5.5,5.5]
  ];
  let changed=0;
  for(const [index,[means,old,want]] of rows.entries()){
    const sums=[],tasks=[];
    means.forEach((mean,i)=>{
      const task=means.length===2?i+1:index<10?2:1;
      const bands=[task===1?'TA':'TR','CC','LR','GRA'].map((code,k)=>({code,
        bandScore:(Math.floor(mean*2)+(k<mean*8%4?1:0))/2}));
      tasks.push(calculateWritingTaskScore(bands));
      sums.push(sumBands(task,bands));
    });
    assert.equal(tasks.length===1?tasks[0]:calculateTermTestWritingOverall(...tasks),old);
    assert.equal(finalHalf(sums),want);
    if(finalHalf(sums)!==old) changed++;
  }
  assert.equal(changed,11);
});

test('Term 67: short Task 2 keeps both Tasks private, even after duplicate callbacks',async t=>{
 const {db,pool}=await createMiniFixture({completeSchema:true,examOrder:true});
 t.after(()=>db.close());
 await db.exec(await readFile(new URL('../db/017-writing-scope.sql',import.meta.url),'utf8'));
 await db.query("INSERT INTO assessment.test_definition (slug,title,version,listening_definition,reading_definition,is_active) SELECT 'term-test-2','Demo',1,listening_definition,reading_definition,true FROM assessment.test_definition WHERE slug='mini-test-lesson-5'");
 const ddl=await readFile(new URL('../db/writing-class-policy.sql',import.meta.url),'utf8');
 await db.exec('BEGIN;'+ddl+'COMMIT;');
 await db.exec("UPDATE assessment.writing_activation SET activated_at=clock_timestamp()-interval '1 second' WHERE slug='term-test-2'");
 await db.exec("INSERT INTO mapping.classroom_course_mapping VALUES(8012,'IC8012'); UPDATE mapping.student_mapping_review SET erp_course_class_id=8012 WHERE erp_student_contact_id=900002");
 const id=await seedAttempt(db,900002,'term-test-2',-1);
 const deliveries=[];
 const service=createTermTestWritingGradingService({pool,resolveExam:resolveClassExam,syncErpGrades:async x=>deliveries.push(x)});
 const jobs=await collectJobs(db,service,[id]);
 assert.equal(jobs.length,2);
 const short=jobs[1].input.result;
 short.taskScore=5;
 for(const c of short.criteria) c.bandScore=c.code==='LR'?6:5;
 for(const job of [jobs[1],jobs[0],jobs[1]]){
  await service.completeResult(job.input);
  const view=await service.getStatus(id);
  assert.equal(view.reviewReason,'short_high');
  assert.equal(view.taskStates.task2,'review_required');
  assert.equal(view.writingScore,null);
  assert.deepEqual(view.tasks,[]);
 }
 assert.equal(deliveries.length,0);
 assert.equal((await db.query("select * from assessment.term_test_writing_grading_final where attempt_id=$1 and status='ready'",[id])).rows.length,0);
});
