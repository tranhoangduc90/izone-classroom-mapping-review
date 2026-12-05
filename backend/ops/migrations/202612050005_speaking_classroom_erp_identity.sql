BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('mapping_db_schema_migrations'));

ALTER TABLE speaking_independent.classroom_copy
  ADD COLUMN erp_class_id BIGINT,
  ADD COLUMN erp_class_code TEXT,
  ADD COLUMN erp_student_ref UUID,
  ADD CONSTRAINT classroom_copy_erp_identity_complete CHECK (
    (erp_class_id IS NULL AND erp_class_code IS NULL AND erp_student_ref IS NULL)
    OR (erp_class_id IS NOT NULL AND erp_class_code IS NOT NULL AND erp_student_ref IS NOT NULL)
  );
COMMIT;
