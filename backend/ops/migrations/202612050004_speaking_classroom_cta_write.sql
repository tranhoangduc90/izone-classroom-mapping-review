BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('mapping_db_schema_migrations'));
ALTER TABLE speaking_independent.classroom_copy
  ADD COLUMN cta_before_digest CHAR(64) CHECK (cta_before_digest ~ '^[a-f0-9]{64}$');
GRANT UPDATE (cta_before_digest) ON speaking_independent.classroom_copy TO speaking_independent_api;
COMMIT;
