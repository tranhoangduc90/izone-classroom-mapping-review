BEGIN;
CREATE TABLE IF NOT EXISTS learning.progress_log_intraday_roster (
  erp_course_class_id bigint PRIMARY KEY,
  revision text NOT NULL CHECK(length(revision)=64),
  members jsonb NOT NULL CHECK(jsonb_typeof(members)='array'),
  checked_at timestamptz NOT NULL,
  started_at timestamptz NOT NULL CHECK(checked_at>=started_at)
);
GRANT SELECT,INSERT,UPDATE ON learning.progress_log_intraday_roster TO learning_api;
COMMIT;
