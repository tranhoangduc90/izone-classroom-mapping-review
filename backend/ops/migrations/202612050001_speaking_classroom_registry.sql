BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('mapping_db_schema_migrations'));

CREATE TABLE speaking_independent.classroom_assignment (
  course_id TEXT NOT NULL,
  course_work_id TEXT NOT NULL,
  assignment_code TEXT NOT NULL,
  class_name TEXT NOT NULL,
  title TEXT NOT NULL,
  template_document_id TEXT NOT NULL,
  classroom_update_time TEXT NOT NULL,
  template JSONB NOT NULL,
  template_digest CHAR(64) NOT NULL CHECK (template_digest ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (course_id, course_work_id, assignment_code)
);

REVOKE ALL ON speaking_independent.classroom_assignment FROM PUBLIC;
GRANT SELECT, INSERT ON speaking_independent.classroom_assignment TO speaking_independent_api;
COMMIT;
