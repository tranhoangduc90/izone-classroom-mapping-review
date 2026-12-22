BEGIN;
SET LOCAL lock_timeout='2s';
CREATE TABLE IF NOT EXISTS learning.ai_import_origin (
 family uuid PRIMARY KEY, draft_id uuid NOT NULL REFERENCES learning.form_draft(id),
 request_id uuid NOT NULL, actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 initial_shape jsonb NOT NULL, applied_at timestamptz
);
CREATE INDEX IF NOT EXISTS ai_import_source ON learning.ai_import_origin(draft_id,request_id);
CREATE TABLE IF NOT EXISTS learning.ai_import_confirmation (
 actor text NOT NULL, content_hash text NOT NULL, confirmed_at timestamptz NOT NULL DEFAULT now(),
 summary jsonb NOT NULL, PRIMARY KEY(actor,content_hash)
);
REVOKE ALL ON learning.ai_import_origin,learning.ai_import_confirmation FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE(applied_at) ON learning.ai_import_origin TO learning_api;
GRANT SELECT,INSERT ON learning.ai_import_confirmation TO learning_api;
COMMIT;
