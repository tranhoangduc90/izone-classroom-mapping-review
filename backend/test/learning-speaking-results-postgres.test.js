import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {postgresFixture,publishedFixture} from './learning-postgres-fixture.js';
import {createLearningService} from '../src/learning-service.js';

test('Speaking • lưu, xác nhận lại, Hành trình, chỉnh sửa và lịch sử đúng lớp, người, buổi', {timeout:60000},async t=>{
  const fixture=await postgresFixture({asApplication:true,studentCount:3});
  t.after(()=>fixture.close());
  const {pool,clockPool}=fixture;
  const {published,assignment,inputs}=await publishedFixture(fixture,3);
  for(const file of ['202610070001_student_journey_comments','202611020001_teacher_comment_drafts',
    '202610230001_teacher_live_updates','202612170001_speaking_feedback']) {
    await pool.query(await readFile(new URL('../ops/learning-migrations/'+file+'.sql',import.meta.url),'utf8'));
  }
  await pool.query(`INSERT INTO learning.class_journey_plan(erp_course_class_id,total_sessions,revision,confirmed_by_email)
    VALUES(2139,6,1,'teacher@example.test') ON CONFLICT DO NOTHING`);
  let enabled=true;
  const service=createLearningService({pool:clockPool,journeyCommentsEnabled:true,
    resultsForClass:async id=>({tree:true,speaking:enabled&&id==='2139'})});
  const reviewer={email:'teacher@example.test',displayName:'Giáo viên',canAccessAllClasses:false};
  const assignmentId=published.assignmentId,studentRef=assignment.roster[0].studentRef;
  const target={reviewer,classId:'2139',studentRef,sessionNumber:3};
  const old={...target,sessionNumber:1,noteText:'Phát âm rõ hơn nhé.',expectedRevision:0,operationId:id()};
  const board=async()=> (await service.getTeacherDashboard({assignmentId,reviewer})).students.find(x=>x.studentRef===studentRef);
  const learner=async (i=0)=>(await service.getStudentSessionComments({attemptToken:inputs[i].attemptToken})).comments;
  await service.saveSessionComment(old);
  await service.saveSessionComment({...old,sessionNumber:2,operationId:id()});
  await service.saveSessionComment({...old,sessionNumber:4,operationId:id()});
  const legacy={assignmentId,studentRef,noteText:'Nội dung trước khi đổi giao diện.',reviewer,operationId:id(),expectedRevision:0};
  const other=assignment.roster[1].studentRef;
  const before=await service.getTeacherDashboard({assignmentId,reviewer});
  assert.equal(before.students.find(s=>s.studentRef===other).speakingStats.count,0);
  const editor=await service.getSessionCommentEditor(target);
  assert.equal(editor.previous?.sessionNumber,2,'Đúng góp ý trước buổi đang chọn');
  assert.equal(editor.previous?.quote,old.noteText);
  assert.equal((await board()).speakingStats.count,2);
  const {sessionNumber,revision,digest}=editor.previous;
  const speaking={strengths:'Ý hay.',improvements:'Luyện âm cuối.',review:{sessionNumber,revision,digest,fixed:true}};
  const input={...target,expectedRevision:0,expectedDraftRevision:0,operationId:id(),speaking,
    noteText:'Điểm mạnh\nÝ hay.\n\nCần cải thiện\nLuyện âm cuối.'};
  await service.saveSessionCommentDraft(input);
  assert.equal((await service.getSessionCommentEditor(target)).draft.review.fixed,true);
  assert.equal((await learner()).length,3);
  assert.equal((await board()).speakingStats.count,2);
  const send={...input,expectedDraftRevision:1,operationId:id()};
  await service.sendSessionComment(send); // mất phản hồi tại client
  const status=await service.checkSessionCommentOperation({...send,action:'send'});
  assert.equal(status.operationStatus,'accepted');
  assert.equal(status.comment.review.fixed,true);
  assert.equal(status.comment.review.quote,old.noteText);
  assert.equal(status.draft.noteText,null);
  assert.equal(status.draft.review,undefined);
  assert.equal((await service.sendSessionComment(send)).replayed,true);
  const visible=(await learner()).find(x=>x.sessionNumber===3);
  assert.equal(visible.noteText,input.noteText);
  assert.deepEqual(visible.speaking,{strengths:'Ý hay.',improvements:'Luyện âm cuối.'});
  assert.doesNotMatch(JSON.stringify(visible),/review|fixed|digest|Phát âm rõ|quote|draft|teacher_email/i);
  assert.deepEqual(await learner(1),[]);
  assert.equal((await board()).speakingStats.count,3);
  await assert.rejects(()=>service.saveSessionComment({...old,sessionNumber:3,expectedRevision:1,operationId:id()}),{code:'COMMENT_RELOAD_REQUIRED'});
  await assert.rejects(()=>service.sendSessionComment({...send,speaking:{...speaking,review:{...speaking.review,fixed:false}}}),{code:'COMMENT_OPERATION_CONFLICT'});
  const edit={...send,operationId:id(),expectedRevision:1,expectedDraftRevision:2,
    speaking:{...speaking,strengths:'Ý tốt hơn.'},noteText:send.noteText.replace('Ý hay.','Ý tốt hơn.')};
  await service.sendSessionComment(edit);
  assert.equal((await board()).speakingStats.count,3);
  assert.equal((await service.getSessionCommentHistory(target)).length,2);
  await service.saveSessionComment({...old,sessionNumber:2,expectedRevision:1,operationId:id(),noteText:'Góp ý khác.'});
  await assert.rejects(()=>service.sendSessionComment({...edit,operationId:id(),expectedRevision:2,expectedDraftRevision:3}),{code:'COMMENT_REVIEW_STALE'});
  enabled=false;
  await assert.rejects(()=>service.saveSessionCommentDraft({...edit,operationId:id(),expectedRevision:2,expectedDraftRevision:3}),{code:'SPEAKING_DISABLED'});
  assert.equal((await learner()).find(x=>x.sessionNumber===3).speaking.strengths,'Ý tốt hơn.');
  enabled=true;
  await service.sendTeacherSessionFeedback(legacy);
  assert.equal((await board()).speakingStats.count,3);
  await service.hideSessionComment({...target,operationId:id(),expectedRevision:2});
  assert.equal((await board()).speakingStats.count,2);
  assert.equal((await learner()).some(x=>x.sessionNumber===3),false);
  assert.equal((await service.getSessionCommentHistory(target))[0].review.fixed,true);
  const future=await service.getPreviousSessionComments({...target,sessionNumber:4});
  assert.deepEqual(future.map(row=>row.sessionNumber),[2,1]);
  await assert.rejects(()=>service.getPreviousSessionComments({...target,reviewer:{email:'outside@example.test',canAccessAllClasses:false}}),{code:'CLASS_ACCESS_DENIED'});
  const max={...target,studentRef:other,expectedRevision:0,expectedDraftRevision:0,operationId:id(),
    speaking:{strengths:'x'.repeat(990),improvements:''},noteText:'Điểm mạnh\n'+'x'.repeat(990)};
  assert.equal([...max.noteText].length,1000);
  await service.sendSessionComment(max);
  await assert.rejects(()=>service.sendSessionComment({...max,noteText:max.noteText+'x',operationId:id()}),{code:'INVALID_SESSION_COMMENT'});
  await assert.rejects(()=>service.sendSessionComment({...max,noteText:' ',operationId:id()}),{code:'INVALID_SESSION_COMMENT'});
  const stored=await pool.query('SELECT speaking_feedback FROM learning.student_session_comment_revision WHERE operation_id=$1',[send.operationId]);
  assert.equal(stored.rows[0].speaking_feedback.review.quote,old.noteText);
  await assert.rejects(()=>clockPool.query('UPDATE learning.student_session_comment_revision SET speaking_feedback=NULL'),e=>e.code==='42501');
  await assert.rejects(()=>clockPool.query("UPDATE learning.student_session_comment SET note_text='old tool' WHERE student_ref=$1::uuid AND session_number=3",[other]),e=>e.code==='23514');
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM learning.outbox_job WHERE job_type='sync_portal_attendance'")).rows[0].n,0);
});
