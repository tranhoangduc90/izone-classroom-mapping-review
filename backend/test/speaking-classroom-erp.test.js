import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createSpeakingClassroomErp } from '../src/speaking-classroom-erp.js';

test('Classroom ERP authority requires current approved class, consistent Google identity and active membership',async t=>{
  const pool=new PGlite();
  t.after(()=>pool.close());
  await pool.exec("CREATE SCHEMA mapping; CREATE SCHEMA speaking_homework; CREATE SCHEMA speaking_independent; " +
    "CREATE TABLE mapping.classroom_course_mapping(classroom_course_id text,erp_course_class_id bigint,status text,erp_class_name_snapshot text); " +
    "CREATE TABLE mapping.student_mapping_review(erp_course_class_id bigint,classroom_course_id text,erp_student_contact_id bigint,public_id uuid," +
    "status text,classroom_user_id text,classroom_email_snapshot text); " +
    "CREATE TABLE mapping.student_identity_mapping(erp_student_contact_id bigint,status text,google_user_id text,google_email_snapshot text,private_notes text); " +
    "CREATE TABLE mapping.erp_class_membership_snapshot(erp_course_class_id bigint,erp_student_contact_id bigint,source_state text,registration_status text); " +
    "CREATE TABLE speaking_homework.assignment(assignment_code text,course_id text,course_work_id text); " +
    "CREATE TABLE speaking_independent.route_source(assignment_code text,course_id text,course_work_id text);");
  const authority=createSpeakingClassroomErp({pool});
  const input={courseId:'6201',classId:'1746',googleUserId:'1001001',email:'Test@school.example'};
  const studentRef='cd9ea807-0118-49ff-9e8d-76e9bd09fbb1';
  await pool.exec("INSERT INTO mapping.classroom_course_mapping VALUES('6201',1746,'approved','QA-MAPPED'); " +
    "INSERT INTO mapping.student_mapping_review VALUES(1746,'6201',8146,'"+studentRef+"','approved','1001001',' test@school.example '); " +
    "INSERT INTO mapping.student_identity_mapping VALUES(8146,'approved','1001001','TEST@school.example','private fixture'); " +
    "INSERT INTO mapping.erp_class_membership_snapshot VALUES(1746,8146,'active','on_going'); " +
    "INSERT INTO speaking_homework.assignment VALUES('67-speaking-existing','6201','391');");
  await pool.exec("CREATE ROLE speaking_homework_api; CREATE ROLE speaking_homework_login; " +
    "GRANT speaking_homework_api TO speaking_homework_login; " +
    "GRANT USAGE ON SCHEMA mapping,speaking_homework,speaking_independent TO speaking_homework_api; " +
    "GRANT SELECT ON mapping.classroom_course_mapping,mapping.student_mapping_review,mapping.erp_class_membership_snapshot, " +
    "speaking_homework.assignment,speaking_independent.route_source TO speaking_homework_api;");
  await pool.exec('SET ROLE speaking_homework_login');
  await assert.rejects(authority.classroomMember(input),{code:'42501'});
  await pool.exec('RESET ROLE');
  const permissions=await readFile(new URL('../ops/migrations/202612060001_speaking_classroom_identity_read.sql',import.meta.url),'utf8');
  await pool.exec(permissions);
  await pool.exec(permissions);
  await pool.exec('SET ROLE speaking_homework_login');
  assert.deepEqual(await authority.classroomMapping('6201','390'),{state:'mapped',classId:'1746',classCode:'QA-MAPPED'});
  assert.deepEqual(await authority.classroomMember(input),{state:'mapped',classId:'1746',classCode:'QA-MAPPED',studentRef});
  assert.deepEqual(await authority.classroomMember({...input,email:'other@school.example'}),{state:'review'});
  await assert.rejects(pool.query('SELECT * FROM mapping.student_identity_mapping'),{code:'42501'});
  await assert.rejects(pool.query("UPDATE mapping.student_identity_mapping SET status='pending_review'"),{code:'42501'});
  await pool.exec('RESET ROLE');
  assert.deepEqual(await authority.classroomMapping('6201','390'),{state:'mapped',classId:'1746',classCode:'QA-MAPPED'});
  assert.deepEqual(await authority.classroomMapping('6201','391'),{state:'existing',assignmentCode:'67-speaking-existing'});
  assert.deepEqual(await authority.classroomMember(input),{state:'mapped',classId:'1746',classCode:'QA-MAPPED',studentRef});
  assert.deepEqual(await authority.classroomMapping('6299'),{state:'unmapped'});
  await pool.exec("INSERT INTO speaking_independent.route_source VALUES('67-speaking-existing','6299','504')");
  assert.deepEqual(await authority.classroomMapping('6299','504'),{state:'existing',assignmentCode:'67-speaking-existing'});
  for(const wrong of [{courseId:'6299'},{classId:'1846'},{googleUserId:'1001002'},{email:'other@school.example'}])
    assert.deepEqual(await authority.classroomMember({...input,...wrong}),{state:'review'});
  await pool.exec("UPDATE mapping.student_identity_mapping SET google_user_id='1001002'");
  assert.deepEqual(await authority.classroomMember(input),{state:'review'});
  await pool.exec("UPDATE mapping.student_identity_mapping SET google_user_id='1001001'; " +
    "UPDATE mapping.erp_class_membership_snapshot SET registration_status='dropped';");
  assert.deepEqual(await authority.classroomMember(input),{state:'review'});
  await pool.exec("UPDATE mapping.classroom_course_mapping SET status='pending_review'");
  assert.deepEqual(await authority.classroomMapping('6201'),{state:'review'});
});
