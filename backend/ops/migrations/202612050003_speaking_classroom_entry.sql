BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('mapping_db_schema_migrations'));

ALTER TABLE speaking_independent.classroom_copy
  ADD COLUMN cta_url TEXT,
  ADD COLUMN cta_verified_revision TEXT,
  ADD COLUMN cta_verified_at TIMESTAMPTZ,
  ADD CONSTRAINT classroom_copy_receipt_complete CHECK (
    (cta_url IS NULL AND cta_verified_revision IS NULL AND cta_verified_at IS NULL)
    OR (cta_url IS NOT NULL AND cta_verified_revision IS NOT NULL AND cta_verified_at IS NOT NULL)
  );

CREATE TABLE speaking_independent.classroom_challenge (
  document_id TEXT NOT NULL REFERENCES speaking_independent.classroom_copy(document_id),
  nonce_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (document_id, nonce_hash)
);
CREATE INDEX speaking_classroom_challenge_expiry ON speaking_independent.classroom_challenge(expires_at);

CREATE TABLE speaking_independent.classroom_session (
  token_hash CHAR(64) PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES speaking_independent.classroom_copy(document_id),
  work_unit_id UUID NOT NULL REFERENCES speaking_independent.work_unit(id),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX speaking_classroom_session_expiry ON speaking_independent.classroom_session(expires_at);

REVOKE ALL ON speaking_independent.classroom_challenge, speaking_independent.classroom_session FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON speaking_independent.classroom_challenge, speaking_independent.classroom_session
  TO speaking_independent_api;
GRANT UPDATE (cta_url, cta_verified_revision, cta_verified_at) ON speaking_independent.classroom_copy
  TO speaking_independent_api;
COMMIT;
