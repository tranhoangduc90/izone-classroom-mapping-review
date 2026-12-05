BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('mapping_db_schema_migrations'));

CREATE TABLE speaking_independent.classroom_copy (
  document_id TEXT PRIMARY KEY,
  tab_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  course_work_id TEXT NOT NULL,
  assignment_code TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  google_user_id TEXT NOT NULL,
  template_digest CHAR(64) NOT NULL CHECK (template_digest ~ '^[a-f0-9]{64}$'),
  verified_revision TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (course_id, course_work_id, assignment_code, submission_id),
  FOREIGN KEY (course_id, course_work_id, assignment_code)
    REFERENCES speaking_independent.classroom_assignment (course_id, course_work_id, assignment_code)
);

REVOKE ALL ON speaking_independent.classroom_copy FROM PUBLIC;
GRANT SELECT, INSERT ON speaking_independent.classroom_copy TO speaking_independent_api;
-- Chỉ cho bộ giữ chỗ kiểm tra ID đã nối ở kho cũ.
CREATE VIEW speaking_independent.legacy_classroom_document AS
  SELECT DISTINCT document_id FROM speaking_homework.assignment_document;
REVOKE ALL ON speaking_independent.legacy_classroom_document FROM PUBLIC;
GRANT SELECT ON speaking_independent.legacy_classroom_document TO speaking_independent_api;
COMMIT;
