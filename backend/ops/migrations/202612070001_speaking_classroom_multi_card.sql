BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('mapping_db_schema_migrations'));

-- Keep every existing copy, challenge and session while adding the card identity.
ALTER TABLE speaking_independent.classroom_challenge ADD COLUMN assignment_code TEXT;
ALTER TABLE speaking_independent.classroom_session ADD COLUMN assignment_code TEXT;
UPDATE speaking_independent.classroom_challenge x SET assignment_code=c.assignment_code
FROM speaking_independent.classroom_copy c WHERE x.document_id=c.document_id;
UPDATE speaking_independent.classroom_session x SET assignment_code=c.assignment_code
FROM speaking_independent.classroom_copy c WHERE x.document_id=c.document_id;

ALTER TABLE speaking_independent.classroom_challenge DROP CONSTRAINT classroom_challenge_document_id_fkey;
ALTER TABLE speaking_independent.classroom_session DROP CONSTRAINT classroom_session_document_id_fkey;
ALTER TABLE speaking_independent.classroom_copy DROP CONSTRAINT classroom_copy_pkey,
  ADD PRIMARY KEY (document_id,assignment_code);
ALTER TABLE speaking_independent.classroom_challenge ADD FOREIGN KEY (document_id,assignment_code)
  REFERENCES speaking_independent.classroom_copy(document_id,assignment_code);
ALTER TABLE speaking_independent.classroom_session ADD FOREIGN KEY (document_id,assignment_code)
  REFERENCES speaking_independent.classroom_copy(document_id,assignment_code);
-- Nullable during the rolling update. The new entry code only accepts an
-- unscoped pre-update nonce when the document still has exactly one card.
COMMIT;
