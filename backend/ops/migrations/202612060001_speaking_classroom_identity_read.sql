BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('mapping_db_schema_migrations'));

-- The existing Speaking source role can verify Classroom/ERP identity without
-- access to contact metadata or permission to modify the mapping.
GRANT SELECT (erp_student_contact_id, status, google_user_id, google_email_snapshot)
  ON mapping.student_identity_mapping TO speaking_homework_api;
COMMIT;
