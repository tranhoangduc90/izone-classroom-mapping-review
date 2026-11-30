import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {postgresFixture} from './learning-postgres-fixture.js';
import {readCourseCurrentRoster} from '../src/learning-course-overview.js';

test('Lớp có người thứ 17 sau khi giao phiếu: xác định riêng danh sách lớp và danh sách người nhận', {timeout:60000}, async()=>{
  const fixture=await postgresFixture({asApplication:true,studentCount:16});
  try {
    const {service,pool,clockPool}=fixture;
    await pool.query(`INSERT INTO mapping.erp_class_membership_snapshot
      SELECT erp_course_class_id,erp_student_contact_id FROM mapping.student_mapping_review`);
    const reviewer={email:'teacher@example.test',canAccessAllClasses:false};
    const published=await service.publishReflectionForm({reviewer,classId:'2139',sessionNumber:3,
      courseCode:'course-67',title:'Phiếu giao trước khi có học viên mới',
      items:[{libraryItemId:'10000000-0000-4000-8000-000000000001',checkpoint:1,required:true}]});
    const {assignmentId,publicToken}=published;
    const original=await service.getPublicAssignment(publicToken);
    assert.equal(original.roster.length,16);
    const newRef=randomUUID();
    await pool.query(`INSERT INTO mapping.student_mapping_review(public_id,erp_course_class_id,erp_student_contact_id,erp_student_name_snapshot)
      VALUES($1,2139,9017,'Học viên mẫu mới')`,[newRef]);
    await pool.query('INSERT INTO mapping.erp_class_membership_snapshot VALUES(2139,9017)');
    const refreshed=await readCourseCurrentRoster(clockPool,'2139');
    assert.equal(refreshed.rowCount,17);
    assert.equal(refreshed.rows.some(row=>row.student_ref===newRef),true);
    const same=await service.getPublicAssignment(publicToken);
    assert.equal(same.assignmentId,assignmentId);
    assert.deepEqual(same.roster,original.roster);
    await assert.rejects(()=>service.getStudentCourseJourney({publicToken,studentRef:newRef}),{code:'PROGRESS_LINK_INVALID'});
    const old=await service.getStudentCourseJourney({publicToken,studentRef:original.roster[0].studentRef});
    assert.equal(old.sessions.some(row=>row.assignmentId===assignmentId),true);
  } finally {
    await fixture.close();
  }
});

test('Bổ sung từ Portal vào cùng phiếu và đọc đúng Hành trình, không tạo lượt làm', {timeout:60000}, async t=>{
  const oldScope=process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS;
  process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS='2139';
  t.after(()=>{if(oldScope===undefined)delete process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS;
    else process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS=oldScope;});
  const fixture=await postgresFixture({asApplication:true,studentCount:16});
  try{
    const {pool,clockPool,service}=fixture;
    const {createLearningAssignmentRoster}=await import('../src/learning-assignment-roster.js');
    const {portalClassRegistrations}=await import('../src/learning-portal-class-roster.js');
    for(const name of ['202611040001_form_assignment_portal_target.sql','202611300010_assignment_roster_operation.sql',
      '202611300011_progress_log_intraday_roster.sql']){
      await pool.query(await readFile(new URL('../ops/learning-migrations/'+name,import.meta.url),'utf8'));
    }
    await pool.query(`CREATE TABLE IF NOT EXISTS learning.class_student_public_ref(
      erp_course_class_id bigint,erp_student_contact_id bigint,student_ref uuid UNIQUE,
      PRIMARY KEY(erp_course_class_id,erp_student_contact_id));
      GRANT SELECT,INSERT ON learning.class_student_public_ref TO learning_api;
      ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN source_state text DEFAULT 'active',
        ADD COLUMN registration_status text DEFAULT 'on_going';
      INSERT INTO mapping.erp_class_membership_snapshot
        (erp_course_class_id,erp_student_contact_id)
        SELECT erp_course_class_id,erp_student_contact_id FROM mapping.student_mapping_review`);
    const reviewer={email:'teacher@example.test',canAccessAllClasses:false},classId='2139';
    const originalScope=process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS;
    delete process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS;
    const {assignmentId,publicToken}=await service.publishReflectionForm({reviewer,classId,sessionNumber:3,
      courseCode:'course-67',title:'Phiếu lớp 16 người',
      items:[{libraryItemId:'10000000-0000-4000-8000-000000000001',checkpoint:1,required:true}]});
    process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS=originalScope;
    const before=await service.getPublicAssignment(publicToken);
    const startsAt='2026-12-02 19:00:00',portalSessionId='71601';
    await pool.query(`INSERT INTO learning.form_assignment_portal_target
      (assignment_id,portal_session_id,starts_at,attendance_fingerprint) VALUES($1,$2,$3,'fixture')`,
    [assignmentId,portalSessionId,startsAt]);
    const registrations=Array.from({length:17},(_,i)=>({
      full_name:'Học viên mẫu '+(i===16?1:i+1),student_id:9001+i,status:'on_going'}));
    registrations.push({full_name:'Học viên chuyển lớp',student_id:9018,status:'transferred'});
    const api=createLearningAssignmentRoster({pool:clockPool,enabled:id=>id===classId,
      portalRoster:async id=>({...portalClassRegistrations({meta:{class_registrations:registrations,
        class_sessions:[{course_class_id:2139}]}},id),checkedAt:new Date().toISOString()}),
      portalSchedule:async()=>({classId,sessions:[{erpSessionId:portalSessionId,startsAt,statusCode:0}]})});
    const request={assignmentId,reviewer};
    await assert.rejects(()=>api.preview({...request,reviewer:{email:'outsider@example.test',canAccessAllClasses:false}}),
      {code:'ASSIGNMENT_ACCESS_DENIED'});
    const preview=await api.preview(request);
    assert.deepEqual(preview.additions,[{name:'Học viên mẫu 1'}]);
    assert.equal(preview.portalSessionId,portalSessionId);
    assert.equal((await api.preview(request)).rosterCount,16);
    const operation={...request,revision:preview.revision,operationId:randomUUID()};
    const results=await Promise.all([api.apply(operation),api.apply(operation)]);
    assert.equal(results.filter(result=>result.replayed).length,1);
    assert.equal(results.every(result=>result.rosterCount===17&&result.added===1),true);
    const after=await service.getPublicAssignment(publicToken);
    assert.equal(after.roster.length,17);
    assert.equal(after.formVersionId,before.formVersionId);
    assert.deepEqual(after.roster.filter(student=>before.roster.some(old=>old.studentRef===student.studentRef)),before.roster);
    const {rows:[target]}=await pool.query(`SELECT student_ref::text FROM learning.class_student_public_ref
      WHERE erp_course_class_id=2139 AND erp_student_contact_id=9017`);
    const journey=await service.getStudentCourseJourney({publicToken,studentRef:target.student_ref});
    assert.equal(journey.student.studentRef,target.student_ref);
    assert.equal(journey.sessions.some(session=>session.assignmentId===assignmentId),true);
    const {rows:[writes]}=await pool.query(`SELECT
      (SELECT count(*)::int FROM learning.attempt) AS attempts,
      (SELECT count(*)::int FROM learning.outbox_job) AS outbox,
      (SELECT count(*)::int FROM learning.assignment_roster_operation) AS operations`);
    assert.deepEqual(writes,{attempts:0,outbox:0,operations:1});
    const {createLearningRouter}=await import('../src/learning-routes.js');
    const {default:express}=await import('express');
    const {default:http}=await import('supertest');
    const app=express();
    app.use(express.json());
    app.use(createLearningRouter({pool:clockPool,authenticate:(req,_res,next)=>{req.reviewer=reviewer;next();},
      portalClassRosterReader:async id=>{
        const checkedAt=new Date().toISOString();
        return {...portalClassRegistrations({meta:{class_registrations:registrations,
          class_sessions:[{course_class_id:2139}]}},id),checkedAt,startedAt:checkedAt};
      },
      portalAssignmentScheduleReader:async()=>({classId,sessions:[{erpSessionId:portalSessionId,startsAt,statusCode:0}]})}));
    const path='/teacher/assignments/'+assignmentId+'/roster-update';
    const reply=await http(app).get(path).expect(200);
    assert.equal(reply.body.preview.rosterCount,17);
    assert.deepEqual(reply.body.preview.additions,[]);
    assert.equal((await readCourseCurrentRoster(clockPool,classId)).rowCount,17);
    await pool.query("UPDATE learning.form_assignment SET closes_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[assignmentId]);
    await assert.rejects(()=>api.preview(request),{code:'ROSTER_ASSIGNMENT_CLOSED'});
    assert.equal((await api.apply(operation)).replayed,true);
  }finally{
    await fixture.close();
  }
});

test('Danh sách trong ngày kiểm phiên bản, dữ liệu thiếu, bảo lưu và đúng mã theo lớp',{timeout:60000},async t=>{
  const classId='2139',before=process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS;
  process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS=classId;
  t.after(()=>{if(before===undefined)delete process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS;
    else process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS=before;});
  const f=await postgresFixture({asApplication:true,studentCount:16});
  try{
    await f.pool.query(await readFile(new URL('../ops/learning-migrations/202611300011_progress_log_intraday_roster.sql',import.meta.url),'utf8'));
    await f.pool.query(`CREATE TABLE IF NOT EXISTS learning.class_student_public_ref(
      erp_course_class_id bigint,erp_student_contact_id bigint,student_ref uuid UNIQUE,
      PRIMARY KEY(erp_course_class_id,erp_student_contact_id));
      GRANT SELECT,INSERT ON learning.class_student_public_ref TO learning_api;
      ALTER TABLE mapping.erp_class_membership_snapshot ADD COLUMN source_state text DEFAULT 'active',
        ADD COLUMN registration_status text DEFAULT 'on_going';
      INSERT INTO mapping.erp_class_membership_snapshot
        (erp_course_class_id,erp_student_contact_id)
        SELECT erp_course_class_id,erp_student_contact_id FROM mapping.student_mapping_review;
      INSERT INTO mapping.erp_class_membership_snapshot
        (erp_course_class_id,erp_student_contact_id,registration_status) VALUES(2139,9999,NULL)`);
    const {createIntradayClassRoster}=await import('../src/learning-intraday-class-roster.js');
    const {portalClassRegistrations}=await import('../src/learning-portal-class-roster.js');
    const base=Array.from({length:16},(_,i)=>({student_id:9001+i,full_name:'Người '+i,status:'on_going'}));
    const newStudent={student_id:9017,full_name:'Người 0',status:'on_going'};
    const start=Date.now()-6000;
    function observed(list,delta){
      return {...portalClassRegistrations({meta:{class_registrations:list,class_sessions:[{course_class_id:2139}]}},classId),
        startedAt:new Date(start+delta).toISOString(),checkedAt:new Date(start+delta+1).toISOString()};
    }
    const refresh=createIntradayClassRoster({pool:f.clockPool});
    const initial=await readCourseCurrentRoster(f.clockPool,classId);
    assert.deepEqual([initial.rowCount,initial.portalSource],[16,'awaiting_sync']);
    const first=await refresh(classId,{observed:observed(base,100)});
    const added=await refresh(classId,{observed:observed([...base,newStudent],200)});
    assert.notEqual(first.revision,added.revision);
    await assert.rejects(()=>refresh(classId,{observed:observed(base,150)}),{code:'ROSTER_READ_SUPERSEDED'});
    await assert.rejects(()=>refresh(classId,{observed:observed([newStudent],300)}),{code:'ROSTER_SOURCE_INCOMPLETE'});
    const read=await readCourseCurrentRoster(f.clockPool,classId);
    assert.deepEqual([read.rowCount,read.rosterRevision,read.portalSource],[17,added.revision,'verified']);
    for(const previous of first.rows){
      const current=read.rows.find(row=>row.student_id===previous.student_id);
      assert.equal(current.student_ref,previous.student_ref);
    }
    const labels=read.rows.filter(row=>row.student_name===newStudent.full_name).map(row=>row.display_discriminator);
    assert.deepEqual(labels.sort(),['Học viên 1','Học viên 2']);
    await refresh(classId,{observed:observed([...base,{...newStudent,status:'on_hold'}],400)});
    assert.equal((await readCourseCurrentRoster(f.clockPool,classId)).rowCount,16);
    await refresh(classId,{observed:observed([...base,newStudent],500)});
    const promoted=(await readCourseCurrentRoster(f.clockPool,classId)).rows.find(row=>row.student_id==='9017');
    assert.equal(promoted.student_ref,read.rows.find(row=>row.student_id==='9017').student_ref);
    await f.pool.query(`UPDATE learning.progress_log_intraday_roster
      SET checked_at=clock_timestamp()-interval '3 minutes',started_at=clock_timestamp()-interval '4 minutes'`);
    assert.deepEqual([(await readCourseCurrentRoster(f.clockPool,classId)).rowCount,
      (await readCourseCurrentRoster(f.clockPool,classId)).portalSource],[17,'stale']);
  }finally{await f.close();}
});

test('Tự bổ sung chỉ xét phiếu giao cả lớp, buổi tương lai và dùng chế độ quan sát trước khi ghi',{timeout:60000},async()=>{
  const f=await postgresFixture({asApplication:true,studentCount:1});
  try{
    const {createLearningAssignmentRoster}=await import('../src/learning-assignment-roster.js');
    const {portalClassRegistrations}=await import('../src/learning-portal-class-roster.js');
    for(const name of ['202611040001_form_assignment_portal_target.sql','202611300010_assignment_roster_operation.sql']){
      await f.pool.query(await readFile(new URL('../ops/learning-migrations/'+name,import.meta.url),'utf8'));
    }
    await f.pool.query(`CREATE TABLE learning.class_student_public_ref(
      erp_course_class_id bigint,erp_student_contact_id bigint,student_ref uuid UNIQUE,
      PRIMARY KEY(erp_course_class_id,erp_student_contact_id));
      CREATE TABLE learning.form_delivery(assignment_id uuid,erp_course_class_id bigint);
      CREATE TABLE learning.class_draft_delivery(form_version_id uuid,erp_course_class_id bigint);
      GRANT SELECT,INSERT ON learning.class_student_public_ref TO learning_api;
      GRANT SELECT ON learning.form_delivery,learning.class_draft_delivery TO learning_api`);
    const classId='2139',reviewer={email:'teacher@example.test',canAccessAllClasses:false};
    const publish=sessionNumber=>f.service.publishReflectionForm({reviewer,classId,sessionNumber,
      courseCode:'course-67',title:'Phiếu thử '+sessionNumber,
      items:[{libraryItemId:'10000000-0000-4000-8000-000000000001',checkpoint:1,required:true}]});
    const [whole,unknown]=[await publish(3),await publish(4)];
    const toLocal=time=>new Date(time).toLocaleString('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'});
    const now=Date.now(),startsAt=toLocal(now+3600000);
    await f.pool.query(`INSERT INTO learning.form_delivery VALUES($1,2139)`,[whole.assignmentId]);
    await f.pool.query(`INSERT INTO learning.form_assignment_portal_target
      (assignment_id,portal_session_id,starts_at,attendance_fingerprint) VALUES($1,7111,$3,'fixture'),($2,7112,$3,'fixture')`,
    [whole.assignmentId,unknown.assignmentId,startsAt]);
    const registrations=[{student_id:9001,full_name:'Học viên mẫu 1',status:'on_going'},
      {student_id:9002,full_name:'Học viên mẫu 2',status:'on_going'}];
    let scheduleStart=startsAt;
    const api=createLearningAssignmentRoster({pool:f.clockPool,enabled:id=>id===classId,
      portalRoster:async id=>({...portalClassRegistrations({meta:{class_registrations:registrations,
        class_sessions:[{course_class_id:2139}]}},id),checkedAt:new Date(now).toISOString()}),
      portalSchedule:async()=>({classId,sessions:[{erpSessionId:'7111',startsAt:scheduleStart,statusCode:0},
        {erpSessionId:'7112',startsAt,statusCode:0}]})});
    assert.deepEqual(await api.reconcileAutomatic(classId,'observe'),[{assignmentId:whole.assignmentId,pending:1}]);
    assert.equal((await f.service.getPublicAssignment(whole.publicToken)).roster.length,1);
    scheduleStart=toLocal(now-3600000);
    assert.deepEqual(await api.reconcileAutomatic(classId,'apply'),
      [{assignmentId:whole.assignmentId,reason:'ROSTER_MANUAL_REVIEW_REQUIRED'}]);
    scheduleStart=startsAt;
    assert.equal((await api.reconcileAutomatic(classId,'apply'))[0].added,1);
    assert.equal((await f.service.getPublicAssignment(whole.publicToken)).roster.length,2);
    assert.equal((await f.service.getPublicAssignment(unknown.publicToken)).roster.length,1);
    assert.deepEqual(await api.reconcileAutomatic(classId,'apply'),[]);
  }finally{await f.close();}
});

test('Chỉ làm mới nền lớp đang xem, có buổi trong ngày hoặc có phiếu gần giờ còn nhận',{timeout:60000},async()=>{
  const f=await postgresFixture({asApplication:true,studentCount:1,clock:{value:'2026-12-02T12:00:00Z'}});
  try{
    const {classIdsForRosterRefresh}=await import('../src/learning-intraday-class-roster.js');
    await f.pool.query(await readFile(new URL('../ops/learning-migrations/202611040001_form_assignment_portal_target.sql',import.meta.url),'utf8'));
    const {assignmentId}=await f.service.publishReflectionForm({reviewer:{email:'teacher@example.test',canAccessAllClasses:false},
      classId:'2139',sessionNumber:2,courseCode:'course-67',title:'Phiếu buổi gần giờ',
      items:[{libraryItemId:'10000000-0000-4000-8000-000000000001',checkpoint:1,required:true}]});
    await f.pool.query(`INSERT INTO learning.form_assignment_portal_target
      (assignment_id,portal_session_id,starts_at,attendance_fingerprint) VALUES($1,7123,'2026-12-02 19:30:00','fixture')`,[assignmentId]);
    await f.pool.query(`INSERT INTO learning.class_journey_plan(erp_course_class_id,total_sessions,session_dates,revision,confirmed_by_email)
      VALUES(2140,1,'[{"date":"2026-12-02","sessionNumber":1}]',1,'teacher@example.test')`);
    const approved=['2139','2140','2141','2142'],recent=['2141','9999'];
    assert.deepEqual((await classIdsForRosterRefresh(f.clockPool,approved,recent)).sort(),['2139','2140','2141']);
    await f.pool.query("UPDATE learning.form_assignment SET closes_at='2026-12-02T11:55:00Z' WHERE id=$1",[assignmentId]);
    assert.deepEqual((await classIdsForRosterRefresh(f.clockPool,approved,recent)).sort(),['2140','2141']);
  }finally{await f.close();}
});
