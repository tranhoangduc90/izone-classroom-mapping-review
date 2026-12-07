BEGIN;

ALTER TABLE speaking_independent.link ADD COLUMN review_captured_at timestamptz;

-- Kept separately from accepted snapshots and history. Only independent API/worker may read it.
CREATE TABLE speaking_independent.review_snapshot (
  link_id uuid PRIMARY KEY REFERENCES speaking_independent.link(id) ON DELETE CASCADE,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  messages jsonb NOT NULL CHECK (jsonb_typeof(messages) = 'array'),
  expires_at timestamptz NOT NULL DEFAULT (statement_timestamp() + interval '7 days')
);
CREATE INDEX speaking_review_snapshot_expiry ON speaking_independent.review_snapshot(expires_at);
GRANT SELECT, INSERT, DELETE ON speaking_independent.review_snapshot TO speaking_independent_api;

CREATE TABLE speaking_independent.review_retry (
  link_id uuid NOT NULL REFERENCES speaking_independent.link(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  previous_code text,
  requested_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY(link_id,request_id)
);
GRANT SELECT, INSERT ON speaking_independent.review_retry TO speaking_independent_api;

COMMIT;
