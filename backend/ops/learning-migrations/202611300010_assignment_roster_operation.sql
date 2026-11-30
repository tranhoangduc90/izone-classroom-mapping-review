BEGIN;
CREATE TABLE IF NOT EXISTS learning.assignment_roster_operation (
  operation_id uuid PRIMARY KEY,
  assignment_id uuid NOT NULL REFERENCES learning.form_assignment(id),
  source_revision text NOT NULL CHECK (length(source_revision)=64),
  actor_email text NOT NULL,
  added integer NOT NULL CHECK (added>=0),
  roster_count integer NOT NULL CHECK (roster_count>=added),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON learning.assignment_roster_operation TO learning_api;
COMMIT;
