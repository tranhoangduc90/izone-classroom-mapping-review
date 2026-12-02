BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS learning.form_peer_copy (
  operation_id uuid PRIMARY KEY,
  draft_id uuid NOT NULL UNIQUE REFERENCES learning.form_draft(id),
  source_kind text NOT NULL CHECK (source_kind IN ('draft','entry')),
  source_id uuid NOT NULL,
  source_owner_email text NOT NULL,
  source_revision integer NOT NULL,
  source_version text NOT NULL,
  course_code text NOT NULL CHECK (course_code IN ('56','67')),
  copy_title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON learning.form_peer_copy FROM PUBLIC;
GRANT SELECT, INSERT ON learning.form_peer_copy TO learning_api;
GRANT SELECT (display_name) ON mapping.reviewer_account TO learning_api;

COMMIT;
