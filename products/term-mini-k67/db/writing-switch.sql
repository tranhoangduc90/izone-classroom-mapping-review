-- Load in a dedicated operator session. No activation until explicitly called.
-- Use READ COMMITTED, a short lock_timeout and one target per transaction.
-- Pass the exact previously read timestamp to stop. NULL means currently off.
CREATE OR REPLACE FUNCTION pg_temp.switch_writing67(p_slug text, p_expected timestamptz, p_enable boolean)
RETURNS timestamptz LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $body$
DECLARE
  previous_at timestamptz;
  changed_at timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR
     p_enable IS NULL OR p_enable <> (p_expected IS NULL) THEN
    RAISE EXCEPTION 'WRITING_INVALID_SWITCH';
  END IF;
  LOCK TABLE mapping.classroom_course_mapping, assessment.test_definition IN SHARE ROW EXCLUSIVE MODE;
  SELECT activated_at INTO previous_at FROM assessment.writing_activation
    WHERE slug = p_slug FOR UPDATE;
  IF NOT FOUND OR previous_at IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'WRITING_SWITCH_CONFLICT';
  END IF;
  IF p_enable AND (NOT EXISTS (
    SELECT FROM pg_trigger WHERE tgrelid = 'mapping.classroom_course_mapping'::regclass
      AND tgname = 'writing_first_class_grant' AND tgenabled IN ('O','A')) OR NOT EXISTS (
    SELECT FROM pg_trigger WHERE tgrelid = 'assessment.test_definition'::regclass
      AND tgname = 'writing_first_definition_grant' AND tgenabled IN ('O','A'))) THEN
    RAISE EXCEPTION 'WRITING_GRANT_TRIGGER_MISSING';
  END IF;
  UPDATE assessment.writing_activation SET activated_at =
    CASE WHEN p_enable THEN clock_timestamp() ELSE NULL END
    WHERE slug = p_slug RETURNING activated_at INTO changed_at;
  RETURN changed_at;
END
$body$;
