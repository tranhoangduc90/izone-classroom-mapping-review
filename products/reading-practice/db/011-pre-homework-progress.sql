CREATE TABLE IF NOT EXISTS reading_practice.pre_homework_progress (
  subject_key text NOT NULL,
  content_id uuid NOT NULL REFERENCES reading_practice.content(id),
  pre_version text NOT NULL,
  marks jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (subject_key, content_id, pre_version)
);
GRANT SELECT, INSERT, UPDATE ON reading_practice.pre_homework_progress TO reading_practice_app;
