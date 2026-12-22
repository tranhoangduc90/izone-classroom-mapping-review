BEGIN;
SET LOCAL lock_timeout='2s';
CREATE TABLE IF NOT EXISTS learning.form_exchange (
 id uuid PRIMARY KEY,
 source_id uuid NOT NULL REFERENCES learning.form_draft(id),
 source_revision integer NOT NULL,
 source_hash text NOT NULL,
 sender text NOT NULL,
 recipient text,
 course text NOT NULL CHECK(course IN ('56','67')),
 definition jsonb NOT NULL,
 grading_key jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 decision text CHECK(decision IN ('returned','copied','review')),
 reason text,
 decided_by text,
 decided_at timestamptz,
 result_id uuid UNIQUE REFERENCES learning.form_draft(id),
 CHECK(recipient IS NULL OR recipient<>sender)
);
CREATE UNIQUE INDEX IF NOT EXISTS form_exchange_once ON learning.form_exchange(source_id,source_revision,coalesce(recipient,'')) WHERE decision IS DISTINCT FROM 'returned';
REVOKE ALL ON learning.form_exchange FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE(decision,reason,decided_at,decided_by,result_id) ON learning.form_exchange TO learning_api;
COMMIT;
