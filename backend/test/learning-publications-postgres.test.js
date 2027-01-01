import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {postgresFixture,publishedFixture} from './learning-postgres-fixture.js';
import {createLearningFormDraftService} from '../src/learning-form-drafts.js';
import {createLearningFormLibrary} from '../src/learning-form-library.js';
import {previewFormImport} from '../src/learning-form-import.js';
import {createLearningService} from '../src/learning-service.js';
import {createScheduleMonitor} from '../src/learning-schedule-reconciliation.js';
import {importReviewContent} from '../src/learning-form-authoring.js';
import {readCourseCurrentRoster,rosterIsVerified} from '../src/learning-course-overview.js';
import {provisionPortalRosterRefs} from '../src/learning-portal-roster-provision.js';

test('Làm nóng định nghĩa theo giờ mở hoặc đúng giờ đã ghim của buổi',async()=>{
  const clock={value:Date.parse('2026-11-14T11:21:00Z')};
  const fixture=await postgresFixture({asApplication:true,clock,studentCount:1});
  try{
    await fixture.pool.query(await readFile(new URL('../ops/learning-migrations/202611040001_form_assignment_portal_target.sql',import.meta.url),'utf8'));
    const publish=async(session,opensAt,pinnedStart)=>{
      const assignment=await fixture.service.publishReflectionForm({
        reviewer:{email:'teacher@example.test',canAccessAllClasses:false},
        title:'Phiếu kiểm làm nóng '+session,courseCode:'course-67',classId:'2139',sessionNumber:session,
        opensAt,closesAt:null,items:[{libraryItemId:'10000000-0000-4000-8000-000000000001',checkpoint:1,required:true}]
      });
      if(pinnedStart)await fixture.pool.query(`INSERT INTO learning.form_assignment_portal_target
        (assignment_id,portal_session_id,starts_at,attendance_fingerprint) VALUES($1,$2,$3,'fixture')`,
        [assignment.assignmentId,90000+session,pinnedStart]);
      return assignment;
    };
    const explicit=await publish(1,'2026-11-14T11:30:00Z',null);
    const pinned=await publish(2,null,'2026-11-14 18:30:00');
    const explicitLater=await publish(3,'2026-11-14T12:15:00Z','2026-11-14 18:30:00');
    const old=await publish(4,null,'2026-11-13 18:30:00');
    const unlinked=await publish(5,null,null);
    const pool={...fixture.clockPool,query:(sql,params)=>fixture.clockPool.query(sql.replaceAll('now()','clock_timestamp()'),params)};
    const service=createLearningService({pool});
    assert.deepEqual(await service.warmPublicDefinitions(['2139']),{candidates:2,failed:0});
    await assert.rejects(()=>service.getPublicAssignment(explicit.publicToken),{code:'ASSIGNMENT_NOT_AVAILABLE'});
    clock.value=Date.parse('2026-11-14T12:16:00Z');
    for(const [assignment,expected] of [[pinned,'hit'],[explicit,'hit'],[explicitLater,'miss'],[old,'miss'],[unlinked,'miss']]){
      const timing={};
      const opened=await service.getPublicAssignment(assignment.publicToken,timing);
      assert.equal(opened.assignmentId,assignment.assignmentId);
      assert.equal(opened.formVersionId,assignment.formVersionId);
      assert.equal(timing.definitionCache,expected,'Buổi '+opened.sessionNumber);
    }
    await fixture.pool.query("UPDATE learning.form_assignment SET status='closed' WHERE id=$1",[pinned.assignmentId]);
    await assert.rejects(()=>service.getPublicAssignment(pinned.publicToken),{code:'ASSIGNMENT_NOT_AVAILABLE'});
  }finally{await fixture.close();}
});

test('Kho chung PostgreSQL: quyền khóa, lưu cách ly và rollback xuất bản khi mục kho lỗi',{timeout:60000},async()=>{
  const fixture=await postgresFixture({asApplication:true});
  try{
    for(const file of ['202610010001_progress_log_form_drafts.sql','202610220002_form_library.sql','202610280001_form_publications.sql','202611090002_shared_course_drafts.sql'])
      await fixture.pool.query(await readFile(new URL('../ops/learning-migrations/'+file,import.meta.url),'utf8'));
    await fixture.pool.query(`INSERT INTO mapping.reviewer_account VALUES('lead67@example.test','active');
      INSERT INTO learning.course_content_authority(reviewer_email,course_code,can_self_approve_scored_forms,grant_reference)
      VALUES('lead67@example.test','67',true,'Isolated fixture only')`);
    const reviewer={email:'lead67@example.test',canAccessAllClasses:false};
    const drafts=createLearningFormDraftService({pool:fixture.clockPool});
    const payload=previewFormImport('type,prompt,skill\nreflection,Câu Kho chung,reading').payload;
    payload.definition.courseCode='67';
    const draft=await drafts.create({...payload,scope:'izone',operationId:randomUUID(),reviewer});
    assert.equal(draft.classId,null);
    await assert.rejects(()=>drafts.save({...payload,definition:{...payload.definition,courseCode:'56'},
      id:draft.id,expectedRevision:1,reviewer}),{code:'SHARED_COURSE_ACCESS_DENIED'});
    const review={id:draft.id,expectedRevision:1,expectedHash:draft.contentHash,reviewer};
    await drafts.requestReview(review);
    await drafts.approve(review);
    await fixture.pool.query(`ALTER TABLE learning.form_library_entry ADD CONSTRAINT fixture_reject_shared CHECK(sharing_scope<>'izone')`);
    const operation={...review,operationId:randomUUID()};
    await assert.rejects(()=>drafts.publishLibrary(operation),{code:'23514'});
    assert.equal((await fixture.pool.query('SELECT 1 FROM learning.form_publication WHERE source_draft_id=$1',[draft.id])).rowCount,0);
    assert.equal((await fixture.pool.query('SELECT 1 FROM learning.form_version WHERE id=$1',[draft.definition.formVersionId])).rowCount,0);
    await fixture.pool.query('ALTER TABLE learning.form_library_entry DROP CONSTRAINT fixture_reject_shared');
    const [one,two]=await Promise.all([drafts.publishLibrary(operation),drafts.publishLibrary({...operation,operationId:randomUUID()})]);
    assert.equal(one.libraryEntryId,two.libraryEntryId);
    assert.equal((await fixture.pool.query('SELECT 1 FROM learning.form_library_entry WHERE source_draft_id=$1',[draft.id])).rowCount,1);
    assert.equal((await fixture.pool.query('SELECT 1 FROM learning.form_assignment')).rowCount,0);
    await fixture.pool.query("UPDATE learning.course_content_authority SET status='revoked',revoked_at=now() WHERE reviewer_email=$1",[reviewer.email]);
    await assert.rejects(()=>drafts.get({id:draft.id,reviewer}),{code:'SHARED_COURSE_ACCESS_DENIED'});
  }finally{await fixture.close();}
});

test('R30 PostgreSQL: giao bản chụp đợi save đang commit, không khóa nhầm revision mới; hai lần giao cạnh tranh chỉ có một phiếu',{timeout:60000},async()=>{
  const f=await postgresFixture({asApplication:true});let resume;
  try{
    for(const file of ['202609160005_publisher_account_lookup.sql','202610010001_progress_log_form_drafts.sql','202610220002_form_library.sql','202610280001_form_publications.sql'])
      await f.pool.query(await readFile(new URL('../ops/learning-migrations/'+file,import.meta.url),'utf8'));
    await f.pool.query(`ALTER TABLE mapping.reviewer_account ADD COLUMN role text DEFAULT 'teacher';
      INSERT INTO mapping.erp_class_membership_snapshot SELECT erp_course_class_id,erp_student_contact_id FROM mapping.student_mapping_review;
      INSERT INTO learning.course_content_authority(reviewer_email,course_code,can_self_approve_scored_forms,grant_reference)
        VALUES('teacher@example.test','56',true,'Native isolated fixture only');`);
    await f.pool.query("INSERT INTO learning.progress_log_admin(reviewer_email,status,grant_reference) VALUES('teacher@example.test','active','Explicit shared catalog fixture authority')");
    const reviewer={email:'teacher@example.test',canAccessAllClasses:false},drafts=createLearningFormDraftService({pool:f.clockPool}),library=createLearningFormLibrary({pool:f.clockPool,drafts});
    const payload=previewFormImport('type,prompt,skill\nreflection,Câu của bản chụp,reading').payload;payload.definition.courseCode='56';
    const draft=await drafts.create({classId:'2139',sessionNumber:1,operationId:randomUUID(),...payload,reviewer});
    await drafts.approve({id:draft.id,expectedRevision:1,expectedHash:draft.contentHash,reviewer});
    const entry=await library.store({draftId:draft.id,expectedRevision:1,expectedHash:draft.contentHash,scope:'izone',operationId:randomUUID(),reviewer});
    let savedBeforeCommit;const beforeCommit=new Promise(done=>{savedBeforeCommit=done;}),gate=new Promise(done=>{resume=done;});
    const slowPool={query:(...args)=>f.clockPool.query(...args),async connect(){const client=await f.clockPool.connect();return {release:()=>client.release(),async query(sql,params){
      if(sql.trim()==='COMMIT'){savedBeforeCommit();await gate;}return client.query(sql,params);
    }};}};
    const slowDrafts=createLearningFormDraftService({pool:slowPool}),definition=structuredClone(draft.definition);definition.title='Nháp mới vẫn được sửa';definition.blocks[0].items[0].prompt='Câu mới sau bản chụp';
    const saving=slowDrafts.save({id:draft.id,expectedRevision:1,sessionNumber:1,definition,gradingKey:draft.gradingKey,reviewer});await beforeCommit;
    let completed=false;const adopting=drafts.publicationFromSource({source:'library',id:entry.id,operationId:randomUUID(),reviewer}).then(value=>{completed=true;return value;});
    const deadline=Date.now()+5000;let waiting=false;
    while(Date.now()<deadline){const locks=await f.pool.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND (query LIKE '%FROM learning.form_draft WHERE id=%' OR query LIKE '%FROM learning.form_publication_lock%')");if(locks.rowCount){waiting=true;break;}await new Promise(done=>setTimeout(done,20));}
    assert.equal(waiting,true,'Adapter phải đợi khóa của save thật');assert.equal(completed,false);resume();await saving;const publication=await adopting;
    assert.notEqual(publication.formVersionId,draft.definition.formVersionId);
    const current=await drafts.get({id:draft.id,reviewer});assert.equal(current.revision,2);assert.equal(current.definition.title,definition.title);
    assert.equal((await drafts.save({id:draft.id,expectedRevision:2,sessionNumber:1,definition:current.definition,gradingKey:current.gradingKey,reviewer})).revision,3);
    const args={id:publication.id,reviewer,targets:[{classId:'2139',sessionNumber:2}]};
    const outcomes=await Promise.all([drafts.assignPublication({...args,operationId:randomUUID()}),drafts.assignPublication({...args,operationId:randomUUID()})]);
    assert.deepEqual(outcomes.map(o=>o.status).sort(),['failure','success']);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM learning.form_assignment')).rows[0].n,1);
    const assignment=(await f.pool.query('SELECT id,public_token FROM learning.form_assignment')).rows[0],student=(await f.pool.query('SELECT student_ref FROM learning.form_assignment_roster WHERE assignment_id=$1 LIMIT 1',[assignment.id])).rows[0];
    const journeyInput={publicToken:assignment.public_token,studentRef:student.student_ref};
    const journey=await f.service.getStudentCourseJourney(journeyInput);assert.equal(journey.sessions[1].submissionWindow.canSubmit,true);assert.equal(journey.sessions[1].submissionWindowSource,undefined);
    assert.equal(journey.sessions[1].firstBlockStatus,'open');assert.equal(journey.sessions[0].firstBlockStatus,null);
    await f.pool.query("UPDATE learning.form_assignment SET closes_at='2020-01-01T00:00:00Z' WHERE id=$1",[assignment.id]);
    const closed=await f.service.getStudentCourseJourney(journeyInput);assert.equal(closed.sessions[1].submissionWindow.canSubmit,false);assert.equal(closed.sessions[1].submissionWindow.reason,'manual_cutoff');
    assert.equal((await f.service.listTeacherOptions(reviewer)).classes[0].student_count,18);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM learning.submission')).rows[0].n,0);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM learning.outbox_job')).rows[0].n,0);
  }finally{resume?.();await f.close();}
});

test('PostgreSQL learning_api: lọc buổi theo ngày Việt Nam, giao và nhận bài vào đúng ID Portal',{timeout:60000},async t=>{
  const f=await postgresFixture({clock:{get value(){return Date.now();}},asApplication:true,studentCount:2});
  try{
    for(const file of ['202609160005_publisher_account_lookup.sql','202610010001_progress_log_form_drafts.sql',
      '202610220002_form_library.sql','202610280001_form_publications.sql','202611040001_form_assignment_portal_target.sql'])
      await f.pool.query(await readFile(new URL('../ops/learning-migrations/'+file,import.meta.url),'utf8'));
    await f.pool.query(`ALTER TABLE mapping.reviewer_account ADD COLUMN role text DEFAULT 'teacher';
      INSERT INTO mapping.erp_class_membership_snapshot SELECT erp_course_class_id,erp_student_contact_id FROM mapping.student_mapping_review;
      INSERT INTO learning.course_content_authority(reviewer_email,course_code,can_self_approve_scored_forms,grant_reference)
        VALUES('teacher@example.test','56',true,'Native isolated fixture only');`);
    const startsAt='2026-11-04 18:30:00',endsAt='2026-10-29 21:00:00';
    const slot={erpSessionId:'71901',startsAt,endsAt,date:'2026-11-04',statusCode:1};
    const prior={erpSessionId:'71900',startsAt:'2026-11-03 18:30:00',endsAt:'2026-11-03 21:00:00',date:'2026-11-03',statusCode:1};
    const upcoming={erpSessionId:'71902',startsAt:'2026-11-05 18:30:00',endsAt:'2026-11-05 21:00:00',date:'2026-11-05',statusCode:0};
    const schedule={classId:'2139',sessions:[prior,slot,upcoming]};
    const portalAssignmentReader=async()=>schedule;
    const reviewer={email:'teacher@example.test',canAccessAllClasses:false};
    const drafts=createLearningFormDraftService({pool:f.clockPool,portalAssignmentReader});
    const service=createLearningService({pool:f.clockPool,portalAssignmentReader});
    const payload=previewFormImport('type,prompt,skill\nreflection,Phiếu kiểm thử Portal,reading').payload;
    payload.definition.courseCode='56';
    const draft=await drafts.create({classId:'2139',sessionNumber:1,operationId:randomUUID(),...payload,reviewer});
    await drafts.approve({id:draft.id,expectedRevision:1,expectedHash:draft.contentHash,reviewer});
    const publication=await drafts.publishLibrary({id:draft.id,expectedRevision:1,operationId:randomUUID(),reviewer});
    const readOptions=()=>service.getTeacherAssignmentSessions({classId:'2139',source:'portal',reviewer});
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-03T16:59:59Z')});
    assert.deepEqual((await readOptions()).sessions.map(s=>s.sessionNumber),[1,2,3]);
    t.mock.timers.setTime(Date.parse('2026-11-03T17:00:00Z'));
    assert.deepEqual((await readOptions()).sessions.map(s=>[s.sessionNumber,s.date]),[[2,'2026-11-04'],[3,'2026-11-05']]);
    const assignmentInput={id:publication.id,reviewer,operationId:randomUUID()};
    const target={classId:'2139',sessionNumber:2,portalTarget:{id:'71901',startsAt}};
    const stale=await drafts.assignPublication({...assignmentInput,targets:[{...target,portalTarget:{...target.portalTarget,startsAt:'2026-11-04 17:00:00'}}]});
    assert.equal(stale.results[0].error,'ERP_SESSION_REVIEW_REQUIRED');
    const delivery=(await drafts.assignPublication({...assignmentInput,targets:[target]})).results[0];
    assert.equal(delivery.ok,true,JSON.stringify(delivery));
    assert.equal((await drafts.assignPublication({...assignmentInput,targets:[target]})).results[0].delivery.replayed,true);
    assert.deepEqual((await readOptions()).sessions.map(s=>s.sessionNumber),[3]);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM learning.class_journey_plan')).rows[0].n,0);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM learning.outbox_job')).rows[0].n,0);
    const assignment=await service.getPublicAssignment(delivery.delivery.publicToken);
    const start=student=>service.startAttempt({publicToken:delivery.delivery.publicToken,studentRef:student.studentRef,
      identityConfirmed:true,clientIdempotencyKey:randomUUID()});
    const attempt=await start(assignment.roster[0]);
    await service.submit({attemptToken:attempt.attemptToken,submissionId:randomUUID(),definitionHash:assignment.definitionHash,draftRevision:0,responses:{}});
    const binding=(await f.pool.query('SELECT target_session_id::text,schedule_fingerprint FROM learning.portal_attendance_binding')).rows[0];
    assert.equal(binding.target_session_id,'71901');
    assert.deepEqual(JSON.parse(binding.schedule_fingerprint),['2139',
      [[prior.erpSessionId,prior.startsAt,prior.endsAt,1],['71901',startsAt,endsAt,1],
        [upcoming.erpSessionId,upcoming.startsAt,upcoming.endsAt,0]]]);
    assert.equal((await f.pool.query("SELECT count(*)::int n FROM learning.outbox_job WHERE job_type='sync_portal_attendance'")).rows[0].n,1);
    slot.startsAt='2026-11-04 19:00:00';
    await start(assignment.roster[1]);
    const journey=await service.getStudentCourseJourney({publicToken:delivery.delivery.publicToken,studentRef:assignment.roster[1].studentRef});
    const lesson=journey.sessions.find(row=>row.assignmentId===assignment.assignmentId);
    assert.equal(lesson.erpSessionId,'71901');assert.equal(lesson.sessionStartTime,'19:00:00');
    await assert.rejects(()=>f.clockPool.query('UPDATE learning.form_assignment_portal_target SET portal_session_id=71902'),{code:'42501'});
    for(const file of ['202610070001_student_journey_comments.sql','202611020001_teacher_comment_drafts.sql'])
      await f.pool.query(await readFile(new URL('../ops/learning-migrations/'+file,import.meta.url),'utf8'));
    prior.statusCode=2;
    const portalFirst={pool:f.clockPool,portalAssignmentReader,portalFirstForClass:id=>id==='2139'};
    const nextService=createLearningService(portalFirst),nextDrafts=createLearningFormDraftService(portalFirst);
    const [nextSlot]= (await nextService.getTeacherAssignmentSessions({classId:'2139',source:'portal',reviewer})).sessions;
    assert.deepEqual([nextSlot.sessionNumber,nextSlot.portalTarget.id],[2,'71902']);
    const deliveryAfter=await nextDrafts.assignPublication({...assignmentInput,operationId:randomUUID(),
      targets:[{classId:'2139',sessionNumber:2,portalTarget:nextSlot.portalTarget}]});
    assert.equal(deliveryAfter.status,'success',JSON.stringify(deliveryAfter));
    assert.notEqual(deliveryAfter.results[0].delivery.storageSessionNumber,2);
    assert.equal((await f.pool.query('SELECT target_session_id::text FROM learning.portal_attendance_binding')).rows[0].target_session_id,'71901');
  }finally{await f.close();}
});

test('K56: roster Portal chưa ghép Classroom, giao và đọc lại đúng 15 học viên', {timeout:60000}, async t => {
  const previousPilot = process.env.LEARNING_PORTAL_ROSTER_CLASS_IDS;
  process.env.LEARNING_PORTAL_ROSTER_CLASS_IDS = '2139';
  t.after(() => {
    if (previousPilot === undefined) delete process.env.LEARNING_PORTAL_ROSTER_CLASS_IDS;
    else process.env.LEARNING_PORTAL_ROSTER_CLASS_IDS = previousPilot;
  });
  const fixture = await postgresFixture({clock:{get value(){return Date.now();}},asApplication:true,studentCount:0});
  try {
    for (const file of ['202609160005_publisher_account_lookup.sql','202610010001_progress_log_form_drafts.sql',
      '202610070001_student_journey_comments.sql','202610220002_form_library.sql','202610280001_form_publications.sql',
      '202610300001_worksheet_revisions.sql','202611020001_teacher_comment_drafts.sql',
      '202611040001_form_assignment_portal_target.sql','202611090001_class_draft_delivery.sql']) {
      await fixture.pool.query(await readFile(new URL('../ops/learning-migrations/'+file,import.meta.url),'utf8'));
    }
    await fixture.pool.query(`ALTER TABLE mapping.reviewer_account ADD COLUMN role text DEFAULT 'teacher';
      ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN IF NOT EXISTS erp_student_name_snapshot text;
      ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN IF NOT EXISTS source_state text;
      ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN IF NOT EXISTS registration_status text;
      ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN IF NOT EXISTS sync_run_id bigint;
      CREATE TABLE IF NOT EXISTS learning.class_student_public_ref(
        erp_course_class_id bigint, erp_student_contact_id bigint, student_ref uuid UNIQUE,
        PRIMARY KEY(erp_course_class_id,erp_student_contact_id));
      GRANT SELECT, INSERT ON learning.class_student_public_ref TO learning_api;
      INSERT INTO mapping.erp_class_membership_snapshot
        (erp_course_class_id,erp_student_contact_id,erp_student_name_snapshot,source_state,registration_status,sync_run_id)
        SELECT 2139,id,CASE WHEN id IN (9001,9002) THEN 'Trùng tên' ELSE 'Học viên mẫu '||id END,'active',
          CASE id WHEN 9016 THEN 'on_hold' WHEN 9017 THEN 'transferred' ELSE 'on_going' END,1787
        FROM generate_series(9001,9017) id;
      INSERT INTO learning.course_content_authority(reviewer_email,course_code,can_self_approve_scored_forms,grant_reference)
        VALUES('teacher@example.test','56',true,'Isolated roster fixture');`);
    const scope={classId:'2139',sourceRunId:'1787',expectedCount:15};
    const preview=await provisionPortalRosterRefs(fixture.clockPool,scope);
    assert.equal(preview.planned,15);
    await assert.rejects(()=>provisionPortalRosterRefs(fixture.clockPool,{...scope,apply:true,expectedFingerprint:'1'.repeat(64)}),
      {message:'PROGRESS_ROSTER_SOURCE_CHANGED'});
    const apply={...scope,apply:true,expectedFingerprint:preview.fingerprint};
    const retries=await Promise.all([provisionPortalRosterRefs(fixture.clockPool,apply),provisionPortalRosterRefs(fixture.clockPool,apply)]);
    assert.deepEqual(retries.map(row=>row.inserted).sort((a,b)=>a-b),[0,15]);
    assert.equal(retries.every(row=>row.verified===15),true);
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-30T09:00:00Z')});
    const startsAt='2026-12-02 19:00:00';
    const portalAssignmentReader=async()=>({classId:'2139', sessions:[
      {erpSessionId:'71921',startsAt,endsAt:'2026-12-02 21:30:00',date:'2026-12-02',statusCode:0}
    ]});
    const portalFirstForClass=async()=>true;
    const service=createLearningService({pool:fixture.clockPool,portalAssignmentReader,portalFirstForClass});
    const reviewer={email:'teacher@example.test',canAccessAllClasses:false};
    const readAvailability=()=>service.getTeacherAssignmentSessions({classId:'2139',source:'portal',reviewer});
    const initial = await readAvailability();
    assert.equal(initial.rosterStatus,'verified');
    assert.equal((await service.listTeacherOptions(reviewer)).classes[0].student_count,15);
    assert.equal(initial.sessions[0].portalTarget.id,'71921');
    const drafts=createLearningFormDraftService({pool:fixture.clockPool,portalAssignmentReader,portalFirstForClass});
    const payload=previewFormImport('type,prompt,skill\nreflection,Câu kiểm thử roster Portal,reading').payload;
    payload.definition.courseCode='56';
    const draft=await drafts.create({classId:'2139',sessionNumber:1,operationId:randomUUID(),...payload,reviewer});
    const deliveryInput={id:draft.id,expectedRevision:draft.revision,expectedHash:draft.contentHash,
      confirmedAnswers:true,reviewer,operationId:randomUUID(),targets:[{classId:'2139',sessionNumber:1,portalTarget:{id:'71921',startsAt}}]};
    const identity=(await fixture.pool.query(`DELETE FROM learning.class_student_public_ref
      WHERE erp_course_class_id=2139 AND erp_student_contact_id=9015 RETURNING student_ref`)).rows[0].student_ref;
    assert.equal((await readAvailability()).rosterStatus,'unverified');
    const rejected=await drafts.assignOwnedDraft(deliveryInput);
    assert.equal(rejected.results[0].error,'DRAFT_ROSTER_UNVERIFIED');
    assert.equal((await fixture.pool.query('SELECT count(*)::int AS count FROM learning.form_assignment')).rows[0].count,0);
    await fixture.pool.query('INSERT INTO learning.class_student_public_ref VALUES (2139,9015,$1)',[identity]);
    const result=(await drafts.assignOwnedDraft(deliveryInput)).results[0];
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.equal(result.delivery.rosterCount,15);
    const {rows}=await fixture.pool.query(`SELECT r.erp_student_contact_id::int AS id,r.student_ref,p.student_ref AS portal_ref,r.display_discriminator
      FROM learning.form_assignment_roster r JOIN learning.class_student_public_ref p
        ON p.erp_course_class_id=2139 AND p.erp_student_contact_id=r.erp_student_contact_id
      WHERE r.assignment_id=$1 ORDER BY r.erp_student_contact_id`,[result.delivery.assignmentId]);
    assert.deepEqual(rows.map(row=>row.id),Array.from({length:15},(_,i)=>9001+i));
    assert.equal(rows.every(row=>row.student_ref===row.portal_ref),true);
    assert.deepEqual(rows.slice(0,2).map(row=>row.display_discriminator).sort(),['Học viên 1','Học viên 2']);
    assert.equal((await drafts.assignOwnedDraft(deliveryInput)).results[0].delivery.replayed,true);
  } finally {
    await fixture.close();
  }
});

test('Kho cá nhân PostgreSQL: lưu theo chủ, phân trang và giữ đúng bản sau xuất bản',{timeout:60000},async()=>{
  const fixture=await postgresFixture({asApplication:true,studentCount:1});
  try{
    const migrations=['202609160005_publisher_account_lookup.sql','202610010001_progress_log_form_drafts.sql',
      '202610220002_form_library.sql','202610280001_form_publications.sql','202610300001_worksheet_revisions.sql',
      '202611050002_form_catalog_archive.sql','202611090002_shared_course_drafts.sql','202611090001_class_draft_delivery.sql',
      '202611140001_personal_library_drafts.sql'];
    for(const name of migrations)await fixture.pool.query(await readFile(new URL('../ops/learning-migrations/'+name,import.meta.url),'utf8'));
    await fixture.pool.query(`ALTER TABLE mapping.reviewer_account ADD COLUMN role text DEFAULT 'teacher';
      INSERT INTO learning.course_content_authority(reviewer_email,course_code,can_self_approve_scored_forms,grant_reference)
        VALUES('teacher@example.test','56',true,'Isolated draft fixture');`);
    const drafts=createLearningFormDraftService({pool:fixture.clockPool});
    const reviewer={email:'teacher@example.test',canAccessAllClasses:false},other={email:'other@example.test',canAccessAllClasses:false};
    const payload=previewFormImport('type,prompt,skill\nreflection,Câu mẫu từ bản nhập,reading').payload;
    const {definition,gradingKey}=payload;
    Object.assign(definition,{title:'Lesson 20 · fixture',courseCode:'56'});
    const itemVersionId=definition.blocks[0].items[0].itemVersionId;
    gradingKey.importReviews={[itemVersionId]:{sourceLabel:'Câu đã nhập',sourceQuote:'Câu gốc',sourceKey:'',
      sourceHash:'c'.repeat(64),keyStatus:'missing',candidates:[],messages:[]}};
    const input={scope:'personal',operationId:randomUUID(),reviewer,...payload};
    const created=await drafts.create(input);
    assert.equal(created.scope,'personal');
    assert.equal(created.classId,null);
    assert.equal(created.sessionNumber,null);
    assert.equal((await drafts.create(input)).id,created.id);
    await assert.rejects(()=>drafts.create({...input,classId:'2139',sessionNumber:1}),{code:'DRAFT_SCOPE_MISMATCH'});
    await assert.rejects(()=>drafts.create({...input,reviewer:other}),{code:'DRAFT_OPERATION_CONFLICT'});
    assert.deepEqual((await drafts.listPersonal({reviewer:other})).drafts,[]);
    await assert.rejects(()=>drafts.get({id:created.id,reviewer:other}),{code:'DRAFT_NOT_FOUND'});
    assert.deepEqual(await drafts.list({classId:'2139',reviewer,worksheetHeads:true}),[]);
    const readyToSave={id:created.id,expectedRevision:1,reviewer,definition,gradingKey};
    const saved=await drafts.save(readyToSave);
    assert.equal(saved.revision,2);
    await assert.rejects(()=>drafts.save({...readyToSave,definition:{...definition,title:'Sửa từ tab cũ'}}),{code:'DRAFT_STALE'});
    await assert.rejects(()=>drafts.save({...readyToSave,expectedRevision:2,sessionNumber:1}),{code:'DRAFT_STALE'});
    const blockedApprove={id:saved.id,expectedRevision:2,expectedHash:saved.contentHash,libraryOnly:true,reviewer};
    await assert.rejects(()=>drafts.approve(blockedApprove),error=>error.code==='DRAFT_IMPORT_REVIEW_REQUIRED'
      &&error.issues[0].itemVersionId===itemVersionId&&error.issues[0].field==='importReview');
    const blocked=await drafts.assignOwnedDraft({...blockedApprove,operationId:randomUUID(),confirmedAnswers:true,
      targets:[{classId:'2139',sessionNumber:1,portalTarget:{id:'71925',startsAt:'2026-12-02 19:00:00'}}]});
    assert.equal(blocked.results[0].issues[0].itemVersionId,itemVersionId);
    assert.equal((await fixture.pool.query('SELECT count(*)::int AS n FROM learning.form_assignment')).rows[0].n,0);
    await fixture.pool.query(`INSERT INTO learning.form_draft(id,create_operation_id,owner_email,draft_scope,
      public_definition,private_definition,content_hash,updated_at)
      SELECT gen_random_uuid(),gen_random_uuid(),owner_email,draft_scope,public_definition,private_definition,content_hash,updated_at
      FROM learning.form_draft,generate_series(1,100) WHERE id=$1`,[created.id]);
    const first=await drafts.listPersonal({reviewer});
    const second=await drafts.listPersonal({reviewer,...first.next});
    assert.equal(first.drafts.length,100);
    assert.equal(second.drafts.length,1);
    assert.equal(new Set([...first.drafts,...second.drafts].map(row=>row.id)).size,101);
    assert.equal(second.next,null);
    const cleared=structuredClone(gradingKey);
    cleared.importReviews[itemVersionId].reviewedContent=importReviewContent(definition.blocks[0].items[0],cleared);
    const final=await drafts.save({...readyToSave,expectedRevision:2,gradingKey:cleared});
    await drafts.approve({...blockedApprove,expectedRevision:final.revision,expectedHash:final.contentHash});
    const publication=await drafts.publishLibrary({id:created.id,
      expectedRevision:final.revision,operationId:randomUUID(),reviewer});
    const current=(await drafts.listPersonal({reviewer})).drafts.find(row=>row.id===created.id);
    assert.equal(current.publication.id,publication.id);
    assert.equal(current.status,'published');
    await assert.rejects(()=>drafts.save({...readyToSave,expectedRevision:final.revision}),{code:'DRAFT_ALREADY_PUBLISHED'});
    const edit=await drafts.editWorksheet({id:created.id,operationId:randomUUID(),reviewer});
    assert.notEqual(edit.id,created.id);
    assert.equal(edit.worksheetId,created.id);
    assert.equal(edit.classId,null);
    const editable=(await drafts.listPersonal({reviewer})).drafts.filter(row=>row.worksheetId===created.id);
    assert.deepEqual(editable.map(row=>[row.id,row.status]),[[edit.id,'draft']]);
    assert.equal((await drafts.listPublications({reviewer}))[0].id,publication.id);
  }finally{await fixture.close();}
});

test('Cửa sổ Portal PostgreSQL: cùng mã đổi giờ, link cũ và điểm danh giữ đúng đích',{timeout:60000},async()=>{
  const clock={value:Date.parse('2026-12-02T11:57:00Z')};
  const fixture=await postgresFixture({asApplication:true,clock,studentCount:2});
  try{
    await fixture.pool.query(await readFile(new URL('../ops/learning-migrations/202611040001_form_assignment_portal_target.sql',import.meta.url),'utf8'));
    const reviewer={email:'teacher@example.test',canAccessAllClasses:false};
    const publish=(sessionNumber,opensAt=null)=>fixture.service.publishReflectionForm({
      reviewer,title:'Fixture Portal '+sessionNumber,courseCode:'course-67',classId:'2139',sessionNumber,opensAt,closesAt:null,
      items:[{libraryItemId:'10000000-0000-4000-8000-000000000001',checkpoint:1,required:true}]
    });
    const first=await publish(21),manual=await publish(22,'2000-01-01T12:00:00Z');
    for(const [assignment,id] of [[first,'71921'],[manual,'71922']]){
      await fixture.pool.query(`INSERT INTO learning.form_assignment_portal_target(assignment_id,portal_session_id,starts_at,attendance_fingerprint)
        VALUES ($1,$2,'2026-12-02 19:00:00','fixture')`,[assignment.assignmentId,id]);
    }
    let startsAt='2026-12-02 20:00:00',status=0,failPortal=false;
    const lesson=(erpSessionId,time,statusCode)=>({erpSessionId,startsAt:'2026-12-02 '+time,
      endsAt:'2026-12-02 21:30:00',date:'2026-12-02',statusCode});
    const portalAssignmentReader=async()=>{
      if(failPortal)throw Error('FIXTURE_PORTAL_TIMEOUT');
      return {classId:'2139',sessions:[
        lesson('71921',startsAt.slice(11),status),lesson('71922','21:00:00',0),lesson('71923','22:00:00',0)
      ]};
    };
    const service=createLearningService({pool:fixture.clockPool,portalAssignmentReader,portalFirstForClass:()=>true,portalWindowForClass:()=>true});
    const read=()=>service.getPublicAssignment(first.publicToken);
    const future=await read();
    assert.equal(future.submissionWindow.effectiveOpensAt,'2026-12-02T12:55:00.000Z');
    assert.equal(future.submissionWindow.reason,'not_open');
    const start=student=>service.startAttempt({publicToken:first.publicToken,studentRef:student.studentRef,
      clientIdempotencyKey:randomUUID(),identityConfirmed:true});
    await assert.rejects(()=>start(future.roster[0]),{code:'ASSIGNMENT_CLOSED'});
    const withManual=(await service.getPublicAssignment(manual.publicToken)).submissionWindow;
    assert.equal(withManual.canSubmit,true);
    assert.equal(withManual.effectiveOpensAt,'2000-01-01T12:00:00.000Z');
    startsAt='2026-12-02 19:00:00';
    assert.equal((await read()).submissionWindow.canSubmit,true);
    const attempt=await start(future.roster[0]);
    const block=future.definition.blocks[0],responses={[block.items[0].itemVersionId]:'Lời giải thử đủ.'};
    const input={attemptToken:attempt.attemptToken,submissionId:randomUUID(),definitionHash:future.definitionHash,draftRevision:1,responses};
    startsAt='2026-12-02 20:00:00';
    await assert.rejects(()=>service.submit(input),{code:'ASSIGNMENT_CLOSED'});
    assert.equal((await service.saveDraft({...input,revision:1})).revision,1);
    status=2;
    clock.value=Date.parse('2026-12-02T13:00:00Z');
    assert.equal((await read()).submissionWindow.portalSession.status,'cancelled');
    await assert.rejects(()=>service.submit(input),{code:'ERP_SESSION_REVIEW_REQUIRED'});
    status=0;
    failPortal=true;
    assert.equal((await read()).submissionWindow.reason,'schedule_unavailable');
    await assert.rejects(()=>service.submit(input),{code:'ERP_SCHEDULE_UNAVAILABLE'});
    failPortal=false;
    assert.equal((await read()).submissionWindow.canSubmit,true);
    const submitted=await service.submit(input);
    assert.equal(submitted.receipt.submissionId,input.submissionId);
    const bound=(await fixture.pool.query('SELECT target_session_id::text FROM learning.portal_attendance_binding WHERE assignment_id=$1',[first.assignmentId])).rows[0];
    assert.equal(bound.target_session_id,'71921');
    status=2;
    assert.equal((await service.getResult({attemptToken:attempt.attemptToken})).receipt.submissionId,input.submissionId);
    assert.equal((await service.submit(input)).replayed,true);
  }finally{await fixture.close();}
});

test('K56: roster nguồn cũ vẫn đọc được và bị chặn khi chưa xác minh lượt mới',{timeout:60000},async t=>{
  const value=process.env.LEARNING_PORTAL_ROSTER_SYNC;
  process.env.LEARNING_PORTAL_ROSTER_SYNC='true';
  t.after(()=>{
    if(value===undefined)delete process.env.LEARNING_PORTAL_ROSTER_SYNC;
    else process.env.LEARNING_PORTAL_ROSTER_SYNC=value;
  });
  const fixture=await postgresFixture({asApplication:true,studentCount:0});
  try{
    await fixture.pool.query(`ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN IF NOT EXISTS erp_student_name_snapshot text;
      ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN IF NOT EXISTS source_state text;
      ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN IF NOT EXISTS registration_status text;
      ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN IF NOT EXISTS sync_run_id bigint;
      CREATE TABLE IF NOT EXISTS mapping.sync_run(id bigint PRIMARY KEY, source text, status text, finished_at timestamptz);
      CREATE TABLE IF NOT EXISTS learning.class_student_public_ref(
        erp_course_class_id bigint,erp_student_contact_id bigint,student_ref uuid UNIQUE,PRIMARY KEY(erp_course_class_id,erp_student_contact_id));
      CREATE TABLE learning.progress_log_roster_sync(erp_course_class_id bigint,source_run_id bigint,source_observed_at timestamptz,state text);
      CREATE TABLE learning.progress_log_roster_membership(erp_course_class_id bigint,source_run_id bigint,student_ids bigint[]);
      GRANT SELECT ON mapping.sync_run,learning.class_student_public_ref,learning.progress_log_roster_sync,
        learning.progress_log_roster_membership TO learning_api;
      INSERT INTO mapping.sync_run VALUES(101,'n8n_k56_erp_ongoing','completed',now());
      INSERT INTO mapping.erp_class_membership_snapshot(erp_course_class_id,erp_student_contact_id,erp_student_name_snapshot,source_state,registration_status,sync_run_id)
        VALUES(2139,9001,'Học viên A','active','on_going',101),(4410,9001,'Học viên B','active','on_going',null);
      INSERT INTO learning.class_student_public_ref VALUES(2139,9001,'00000000-0000-4000-a000-000000009001');`);
    let roster=await readCourseCurrentRoster(fixture.clockPool,'2139');
    assert.equal(roster.portalSource,'awaiting_sync');assert.equal(rosterIsVerified(roster),false);
    await fixture.pool.query(`INSERT INTO learning.progress_log_roster_sync VALUES(2139,101,now(),'verified');
      INSERT INTO learning.progress_log_roster_membership VALUES(2139,101,ARRAY[9001]::bigint[]);`);
    roster=await readCourseCurrentRoster(fixture.clockPool,'2139');
    assert.equal(roster.portalSource,'verified');assert.equal(rosterIsVerified(roster),true);
    assert.deepEqual(roster.rows.map(row=>row.student_id),['9001']);
    const legacy=await readCourseCurrentRoster(fixture.clockPool,'4410');
    assert.equal(legacy.portalSource,undefined);
    await fixture.pool.query(`UPDATE mapping.erp_class_membership_snapshot SET sync_run_id=102,registration_status='transferred'
      WHERE erp_course_class_id=2139;`);
    roster=await readCourseCurrentRoster(fixture.clockPool,'2139');
    assert.equal(roster.portalSource,'awaiting_sync');assert.equal(rosterIsVerified(roster),false);
    assert.deepEqual(roster.rows.map(row=>row.student_id),['9001']);
    await fixture.pool.query(`UPDATE learning.progress_log_roster_sync SET source_observed_at=now()-interval '37 hours';`);
    roster=await readCourseCurrentRoster(fixture.clockPool,'2139');
    assert.equal(roster.portalSource,'stale');assert.equal(rosterIsVerified(roster),false);
    assert.deepEqual(roster.rows.map(row=>row.student_id),['9001']);
  }finally{await fixture.close();}
});

test('Phát phiếu cũ: chỉ chốt đúng mã, số buổi và giờ Portal của kế hoạch đã xác nhận',{timeout:60000},async()=>{
  const f=await postgresFixture({asApplication:true,studentCount:1});
  try{
    await f.pool.query(await readFile(new URL('../ops/learning-migrations/202611040001_form_assignment_portal_target.sql',import.meta.url),'utf8'));
    const reviewer={email:'teacher@example.test',canAccessAllClasses:false};
    const base=[
      {erpSessionId:'71921',startsAt:'2026-12-01 19:00:00',endsAt:'2026-12-01 21:00:00',date:'2026-12-01',statusCode:0},
      {erpSessionId:'71922',startsAt:'2026-12-02 19:00:00',endsAt:'2026-12-02 21:00:00',date:'2026-12-02',statusCode:0}
    ];
    let calendar={classId:'2139',sessions:structuredClone(base)};
    const service=createLearningService({pool:f.clockPool,portalWindowForClass:()=>true,portalFirstForClass:()=>true,
      portalAssignmentReader:async()=>structuredClone(calendar)});
    const publish=sessionNumber=>service.publishReflectionForm({
      reviewer,title:'Phiếu cũ thử lịch Portal',courseCode:'course-67',classId:'2139',sessionNumber,
      items:[{libraryItemId:'10000000-0000-4000-8000-000000000001',checkpoint:1,required:true}]
    });
    await assert.rejects(()=>publish(1),{code:'ERP_SESSION_NOT_CONFIRMED'});
    await f.pool.query(`INSERT INTO learning.class_journey_plan(erp_course_class_id,total_sessions,session_dates,revision,confirmed_by_email)
      VALUES(2139,2,$1,1,$2)`,[JSON.stringify(base.map((slot,i)=>({sessionNumber:i+1,date:slot.date,erpSessionId:slot.erpSessionId}))),reviewer.email]);
    await f.pool.query(`INSERT INTO learning.journey_plan_change(class_id,operation_id,request_hash,next_plan,erp_snapshot,actor_email)
      VALUES(2139,$1,'fixture','{}',$2,$3)`,[randomUUID(),JSON.stringify(calendar),reviewer.email]);
    calendar.sessions[0].statusCode=2;
    await assert.rejects(()=>publish(1),{code:'ERP_SESSION_REVIEW_REQUIRED'});
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM learning.form_assignment')).rows[0].n,0);
    calendar.sessions=structuredClone(base);
    const assigned=await publish(2);
    const pinned=(await f.pool.query('SELECT portal_session_id::text,starts_at FROM learning.form_assignment_portal_target WHERE assignment_id=$1',
      [assigned.assignmentId])).rows[0];
    assert.deepEqual(pinned,{portal_session_id:'71922',starts_at:base[1].startsAt});
    calendar.sessions[1]={...calendar.sessions[1],statusCode:2,date:'2026-12-03',startsAt:'2026-12-03 20:00:00'};
    const journey=await service.getStudentCourseJourney({publicToken:assigned.publicToken,
      studentRef:(await service.getPublicAssignment(assigned.publicToken)).roster[0].studentRef});
    const history=journey.sessions.find(s=>s.assignmentId===assigned.assignmentId);
    assert.equal(history.scheduleStatus,'cancelled');
    assert.equal(history.sessionDate,'2026-12-02');
    assert.equal(history.submissionWindow.canSubmit,false);
  }finally{await f.close();}
});

test('Cửa sổ Portal: 20 học viên nộp trước hạn với một lần đọc lịch và một biên nhận mỗi người',{timeout:60000},async()=>{
  const fixture=await postgresFixture({asApplication:true,clock:{value:'2026-12-02T12:00:00Z'},studentCount:20});
  try{
    await fixture.pool.query(await readFile(new URL('../ops/learning-migrations/202611040001_form_assignment_portal_target.sql',import.meta.url),'utf8'));
    const {published,inputs}=await publishedFixture(fixture);
    await fixture.pool.query(`INSERT INTO learning.form_assignment_portal_target(assignment_id,portal_session_id,starts_at,attendance_fingerprint)
      VALUES($1,71923,'2026-12-02 18:30:00','fixture')`,[published.assignmentId]);
    let calls=0;
    const portalAssignmentReader=createScheduleMonitor(async classId=>{
      calls++;
      return {classId,sessions:[{erpSessionId:'71923',startsAt:'2026-12-02 18:30:00',
        endsAt:'2026-12-02 20:00:00',date:'2026-12-02',statusCode:0}]};
    },{cacheMs:30000,cacheFromStart:true});
    const service=createLearningService({pool:fixture.clockPool,portalAssignmentReader,portalWindowForClass:()=>true});
    const started=performance.now();
    const submitted=await Promise.all(inputs.map(input=>service.submit(input)));
    assert.equal(submitted.length,20);
    assert.equal(new Set(submitted.map(item=>item.receipt.submissionId)).size,20);
    assert.ok(performance.now()-started<60000);
    assert.equal(calls,1);
    assert.equal((await service.submit(inputs[0])).replayed,true);
    const counts=(await fixture.pool.query(`SELECT (SELECT count(*)::int FROM learning.submission) AS submits,
      (SELECT count(*)::int FROM learning.outbox_job WHERE job_type='sync_portal_attendance') AS jobs`)).rows[0];
    assert.deepEqual(counts,{submits:20,jobs:20});
  }finally{await fixture.close();}
});
