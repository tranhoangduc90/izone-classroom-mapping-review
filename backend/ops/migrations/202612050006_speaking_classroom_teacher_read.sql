BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('mapping_db_schema_migrations'));

ALTER TABLE speaking_independent.classroom_copy ADD COLUMN classroom_student_name TEXT;
GRANT UPDATE (classroom_student_name) ON speaking_independent.classroom_copy TO speaking_independent_api;
CREATE INDEX speaking_classroom_copy_teacher ON speaking_independent.classroom_copy(course_id,course_work_id,assignment_code)
  WHERE cta_verified_at IS NOT NULL;
COMMIT;
