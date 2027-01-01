BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE learning.form_assignment ADD COLUMN IF NOT EXISTS makeup_reason text, ADD COLUMN IF NOT EXISTS makeup_evidence text;
GRANT SELECT(makeup_reason,makeup_evidence), INSERT(makeup_reason,makeup_evidence) ON learning.form_assignment TO learning_api;
ALTER TABLE learning.form_assignment ADD CONSTRAINT progress_makeup_window_v1
  CHECK (makeup_reason IS NULL OR (
    (makeup_evidence IS NULL OR makeup_evidence ~ '^(portal|erp:[1-9][0-9]*)$') AND length(btrim(makeup_reason)) BETWEEN 1 AND 300 AND opens_at IS NOT NULL AND closes_at IS NOT NULL
    AND closes_at=opens_at+interval '24 hours' AND extension_closes_at IS NULL
    AND auto_submission_closes_at IS NULL AND auto_submission_threshold_at IS NULL
  )) NOT VALID;
-- Prevent earlier workers from applying ordinary attendance semantics to a makeup.
CREATE OR REPLACE FUNCTION learning.prevent_makeup_attendance() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM learning.form_assignment WHERE id=NEW.assignment_id AND makeup_reason IS NOT NULL) THEN
    RAISE EXCEPTION 'MAKEUP_ATTENDANCE_DISABLED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER prevent_makeup_attendance BEFORE INSERT OR UPDATE ON learning.attendance_record
FOR EACH ROW EXECUTE FUNCTION learning.prevent_makeup_attendance();
COMMIT;
