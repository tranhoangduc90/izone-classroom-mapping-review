import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {postgresFixture,publishedFixture} from './learning-postgres-fixture.js';
import {createLearningService} from '../src/learning-service.js';
import { sha256, stableStringify } from '../src/learning-domain.js';
import {
  buildIc2304Session2ScoredDefinition, buildIc2304Session2ScoredGradingKey, IC2304_SESSION2_SCORED
} from '../src/learning-templates/ic2304-session2-scored.js';

test('Phiếu giấu đáp án • chỉ giáo viên thấy tổng điểm của phần đã nộp', {timeout:60000}, async t => {
  const fixture = await postgresFixture({asApplication:true, studentCount:1});
  t.after(() => fixture.close());
  const {pool, clockPool} = fixture;
  for (const file of ['202610070001_student_journey_comments', '202611020001_teacher_comment_drafts',
    '202610230001_teacher_live_updates', '202612170001_speaking_feedback']) {
    await pool.query(await readFile(new URL('../ops/learning-migrations/' + file + '.sql', import.meta.url), 'utf8'));
  }
  let enabled = true;
  const service = createLearningService({ pool:clockPool, journeyCommentsEnabled:true,
    resultsForClass:async () => ({tree:true, speaking:enabled}) });
  const definition = { ...buildIc2304Session2ScoredDefinition(), answerReleasePolicy: 'hidden' };
  const sampleAnswers = ['B', 'B', 'B', 'B', 'B'];
  const gradingKey = buildIc2304Session2ScoredGradingKey(sampleAnswers);
  const assignmentId = '23040002-0000-4000-8000-000000000005';
  const publicToken = '23040002-0000-4000-8000-000000000006';
  const studentRef = '60000000-0000-4000-8000-000000000001';
  await pool.query(`INSERT INTO mapping.reviewer_account (email) VALUES ('reviewer@example.test');`);
  await pool.query(`INSERT INTO mapping.reviewer_class_access VALUES ('reviewer@example.test', 2139);`);
  await pool.query(`INSERT INTO learning.form_template
    (id, title, kind, created_by_email) VALUES ($1::uuid, $2, 'mixed', 'teacher@example.test');`, [
    IC2304_SESSION2_SCORED.templateId, definition.title
  ]);
  await pool.query(`INSERT INTO learning.form_version
    (id, template_id, version, schema_version, public_definition, definition_hash,
     status, created_by_email, approved_by_email, published_at)
    VALUES ($1::uuid, $2::uuid, 2, 'FormDefinitionV1', $3::jsonb, $4,
      'published', 'teacher@example.test', 'reviewer@example.test', now());`, [
    definition.formVersionId, IC2304_SESSION2_SCORED.templateId,
    JSON.stringify(definition), sha256(stableStringify(definition))
  ]);
  await pool.query(`INSERT INTO learning.form_grading_key
    (form_version_id, schema_version, grader_version, private_definition, content_hash)
    VALUES ($1::uuid, 'FormGradingKeyV1', 1, $2::jsonb, $3);`, [
    definition.formVersionId, JSON.stringify(gradingKey), sha256(stableStringify(gradingKey))
  ]);
  await pool.query(`INSERT INTO learning.form_assignment
    (id, public_token, form_version_id, course_code, erp_course_class_id,
     class_name_snapshot, session_number, title, status, created_by_email)
    VALUES ($1::uuid, $2::uuid, $3::uuid, '67', 2139,
      'IC2139', 2, $4, 'published', 'teacher@example.test');`, [
    assignmentId, publicToken, definition.formVersionId, definition.title
  ]);
  await pool.query(`INSERT INTO learning.form_assignment_roster
    (assignment_id, student_ref, erp_student_contact_id, student_name_snapshot)
    VALUES ($1::uuid, $2::uuid, 9001, 'Học viên mẫu');`, [assignmentId, studentRef]);
  for (const [index, block] of definition.blocks.entries()) {
    await pool.query(`INSERT INTO learning.assignment_block_release
      (assignment_id, block_id, checkpoint, status, release_version, updated_by_email)
      VALUES ($1::uuid, $2::uuid, $3, $4, 1, 'teacher@example.test');`, [
      assignmentId, block.blockId, block.checkpoint, index === 0 ? 'open' : 'locked'
    ]);
  }
  const assignment = await service.getPublicAssignment(publicToken);
  assert.equal(JSON.stringify(assignment).includes('expectedOptionId'), false);
  const attempt = await service.startAttempt({ publicToken, studentRef,
    clientIdempotencyKey: id(), identityConfirmed: true });
  assert.equal(attempt.checkpointSubmissions.length, 0);
  const [block] = definition.blocks;
  const responses = Object.fromEntries(block.items.map((item, index) => [
    item.itemVersionId, ['A', 'B', 'A', 'A', 'B'][index]
  ]));
  const reviewer = {email:'teacher@example.test', canAccessAllClasses:false};
  const scores = async () => (await service.getTeacherDashboard({assignmentId, reviewer})).students[0].checkpointScores;
  const {attemptToken, definitionHash} = attempt;
  await service.saveDraft({attemptToken, definitionHash, revision:1, responses});
  assert.deepEqual(await scores(), []);
  const sent = await service.submitCheckpoint({attemptToken, definitionHash, checkpointSubmissionId:id(),
    blockId:block.blockId, checkpoint:1, draftRevision:1, responses, idempotencyKey:'hidden:' + id()});
  assert.equal(sent.result == null, true);
  const restored = await service.startAttempt({publicToken, studentRef, clientIdempotencyKey:id(), identityConfirmed:true});
  assert.equal(restored.checkpointSubmissions.length, 1);
  assert.equal(restored.checkpointSubmissions[0].result == null, true);
  assert.deepEqual(await scores(), [
    {blockId:block.blockId, checkpoint:1, correct:2, total:5, scoreEarned:2, maxScore:5}
  ]);
  enabled = false;
  assert.deepEqual(await scores(), []);
});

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
