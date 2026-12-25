-- Disposable PostgreSQL only.
CREATE SCHEMA mapping;
CREATE SCHEMA learning;
CREATE SCHEMA writing_classroom_access;
CREATE SCHEMA k67_context_api_v1;
CREATE TABLE mapping.classroom_course_mapping(erp_course_class_id bigint,classroom_course_id text,status text);
CREATE TABLE mapping.course67_matching_scope(class_id bigint,class_code text,active boolean,course_key text,source_key text);
CREATE TABLE mapping.student_mapping_review(erp_course_class_id bigint,erp_student_contact_id bigint,public_id uuid UNIQUE DEFAULT gen_random_uuid(),classroom_course_id text,classroom_user_id text,status text,erp_student_name_snapshot text,PRIMARY KEY(erp_course_class_id,erp_student_contact_id));
CREATE TABLE mapping.student_identity_mapping(id bigint,erp_student_contact_id bigint,google_user_id text,status text);
CREATE TABLE mapping.erp_class_membership_snapshot(erp_course_class_id bigint,erp_student_contact_id bigint,source_state text,last_seen_at timestamptz,registration_status text);
CREATE TABLE mapping.k67_cta_classes(class_id bigint,class_code text,membership_observed_at timestamptz,course_id text);
CREATE TABLE learning.class_student_public_ref(erp_course_class_id bigint,erp_student_contact_id bigint,student_ref uuid);
CREATE VIEW writing_classroom_access.unpaired_practice WITH(security_barrier=true) AS SELECT 1::bigint class_id,''::text class_code,now() membership_observed_at,gen_random_uuid() student_ref,''::text label,''::text google_user_id WHERE false;
CREATE VIEW mapping.k67_practice_rooms AS SELECT class_id,class_code,membership_observed_at,student_ref,label FROM writing_classroom_access.unpaired_practice;
INSERT INTO mapping.student_identity_mapping VALUES (1,55,'888','approved'),(2,57,'890','approved'),(3,56,'889','pending');
INSERT INTO learning.class_student_public_ref VALUES(81,57,'12345678-abcd-4abc-8def-111111111111');
INSERT INTO mapping.course67_matching_scope VALUES(80,'IC1080',false,'67','erp:course:5');
\ir install.sql
BEGIN;
DO $$
DECLARE p jsonb:=jsonb_build_object('course','67','complete',true,'observed',now()-interval '6 minutes','rooms',
 '[{"id":"80","code":"IC1080","people":[{"contact":"55","label":"Same"},{"contact":"56","label":"Same"}]},{"id":"81","code":"IC1081","people":[{"contact":"57","label":"Same"}]}]'::jsonb);
 ref1 uuid;ref2 uuid;nextp jsonb; total integer;
BEGIN
 ASSERT practice67_source.publish(p)='accepted';
 SELECT student_ref INTO STRICT ref1 FROM writing_classroom_access.unpaired_practice WHERE class_id=80;
 ASSERT ref1 IS NOT NULL;
 ASSERT (SELECT count(*) FROM k67_context_api_v1.practice_members WHERE ready AND "erpId"='55' AND "studentRef"=ref1::text)=1;
 ASSERT (SELECT student_ref FROM writing_classroom_access.unpaired_practice WHERE class_id=81)='12345678-abcd-4abc-8def-111111111111';
 ASSERT practice67_source.publish(p)='replay';
 ASSERT (SELECT count(*) FROM practice67_source.people)=2;
 INSERT INTO mapping.course67_matching_scope VALUES(77,'ic1080',true,'67','erp:course:5');
 ASSERT NOT EXISTS(SELECT FROM writing_classroom_access.unpaired_practice WHERE student_ref=ref1);
 DELETE FROM mapping.course67_matching_scope WHERE class_id=77;
 UPDATE mapping.student_identity_mapping SET status='revoked' WHERE id=1;
 ASSERT NOT EXISTS(SELECT FROM writing_classroom_access.unpaired_practice WHERE student_ref=ref1);
 UPDATE mapping.student_identity_mapping SET status='approved' WHERE id=1;
 BEGIN
  PERFORM practice67_source.publish(p||'{"course":"56"}'::jsonb);
  RAISE EXCEPTION 'Wrong cohort';
 EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM='INCOMPLETE_SOURCE';END;
 BEGIN
  PERFORM practice67_source.publish(p||'{"complete":false}'::jsonb);
  RAISE EXCEPTION 'Partial';
 EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM='INCOMPLETE_SOURCE';END;
 INSERT INTO mapping.student_identity_mapping VALUES(4,99,'888','approved');
 ASSERT NOT EXISTS(SELECT FROM writing_classroom_access.unpaired_practice WHERE student_ref=ref1);
 DELETE FROM mapping.student_identity_mapping WHERE id=4;
 ASSERT EXISTS(SELECT FROM writing_classroom_access.unpaired_practice WHERE student_ref=ref1);
 nextp=jsonb_set(p,'{observed}',to_jsonb(now()-interval '5 minutes'));
 nextp=jsonb_set(nextp,'{rooms,0,people}','[]');
 nextp=jsonb_set(nextp,'{rooms,1,people}','[{"contact":"55","label":"Same"}]');
 ASSERT practice67_source.publish(nextp)='accepted';
 ASSERT practice67_source.publish(p)='older';
 ASSERT NOT EXISTS(SELECT FROM writing_classroom_access.unpaired_practice WHERE student_ref=ref1);
 SELECT student_ref INTO STRICT ref2 FROM writing_classroom_access.unpaired_practice WHERE class_id=81;
 ASSERT ref2 IS NOT NULL AND ref2<>ref1;
 BEGIN
  PERFORM practice67_source.publish(jsonb_set(nextp,'{rooms}','[]'));
  RAISE EXCEPTION 'Conflict accepted';
 EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM='CONFLICTING_SOURCE';END;
 ASSERT practice67_source.publish(jsonb_set(p,'{observed}',to_jsonb(now()-interval '4 minutes')))='accepted';
 ASSERT EXISTS(SELECT FROM writing_classroom_access.unpaired_practice WHERE student_ref=ref1);
 UPDATE practice67_source.rooms SET observed=now()-interval '76 minutes';
 ASSERT NOT EXISTS(SELECT FROM writing_classroom_access.unpaired_practice);
 ASSERT practice67_source.publish(jsonb_set(p,'{observed}',to_jsonb(now()-interval '3 minutes')))='accepted';
 INSERT INTO mapping.classroom_course_mapping VALUES(80,'900','approved');
 ASSERT NOT EXISTS(SELECT FROM writing_classroom_access.unpaired_practice WHERE class_id=80);
 INSERT INTO mapping.student_mapping_review VALUES(80,55,default,'900',null,'pending_review','Same');
 ASSERT (SELECT public_id FROM mapping.student_mapping_review WHERE erp_course_class_id=80)=ref1;
 INSERT INTO mapping.erp_class_membership_snapshot VALUES(80,55,'active',now(),'on_going');
 INSERT INTO mapping.k67_cta_classes VALUES(80,'IC1080',now(),'900');
 ASSERT NOT EXISTS(SELECT FROM k67_context_api_v1.practice_members WHERE "studentRef"=ref1::text);
 UPDATE mapping.student_mapping_review SET status='approved',classroom_user_id='888';
 ASSERT (SELECT count(*) FROM k67_context_api_v1.practice_members WHERE "studentRef"=ref1::text)=1;
 INSERT INTO mapping.student_mapping_review VALUES(11,55,'12345678-abcd-4abc-8def-333333333333','600','888','approved','Same');
 ASSERT (SELECT public_id FROM mapping.student_mapping_review WHERE erp_course_class_id=11)='12345678-abcd-4abc-8def-333333333333';
 ASSERT practice67_source.publish(jsonb_set(jsonb_set(p,'{observed}',to_jsonb(now()-interval '2 minutes')),'{rooms}','[]'))='accepted';
 ASSERT NOT EXISTS(SELECT FROM writing_classroom_access.unpaired_practice);
 ASSERT (SELECT count(*) FROM k67_context_api_v1.practice_members WHERE "studentRef"=ref1::text)=1;
END $$;
SELECT 'ERP_ONLY_PASS';
ROLLBACK;
