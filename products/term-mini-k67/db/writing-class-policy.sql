-- Run transactionally as schema owner. Both routes start disabled.
-- No FK to the replaceable class snapshot. Never cascade or reseed on refresh.
CREATE TABLE IF NOT EXISTS assessment.writing_activation (
  slug text PRIMARY KEY CHECK (slug IN ('term-test-1','term-test-2')),
  activated_at timestamptz
);
INSERT INTO assessment.writing_activation(slug) VALUES ('term-test-1'),('term-test-2') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS assessment.writing_class_policy (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  test_slug text NOT NULL REFERENCES assessment.writing_activation(slug),
  class_id bigint NOT NULL,
  assigned_at timestamptz NOT NULL,
  activation_snapshot timestamptz,
  UNIQUE(test_slug,class_id)
);
-- Existing grants, plus previously examined classes even if no longer in the snapshot.
LOCK TABLE mapping.classroom_course_mapping,assessment.test_definition IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO assessment.writing_class_policy(test_slug,class_id,assigned_at)
SELECT a.slug,c.erp_course_class_id,statement_timestamp()
FROM assessment.writing_activation a CROSS JOIN mapping.classroom_course_mapping c
-- An absent definition has never opened. Pin it on its first active INSERT.
-- A disabled definition may be a closed exam. Preserve any prior grant,
-- and require a verified grant history before installing over an ambiguous closure.
WHERE EXISTS (SELECT 1 FROM assessment.test_definition d WHERE d.slug=a.slug AND d.is_active)
UNION
SELECT test_slug,erp_course_class_id,statement_timestamp() FROM assessment.term_test_attempt
WHERE test_slug IN ('term-test-1','term-test-2')
ON CONFLICT DO NOTHING;
-- Before initial installation a disabled definition may have opened in the past.
-- Once tracking is installed, a missing grant means the class has not had access.
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='mapping.classroom_course_mapping'::regclass
                 AND tgname='writing_first_class_grant' AND tgenabled IN ('O','A'))
     AND EXISTS (
      SELECT 1 FROM assessment.test_definition d
      JOIN assessment.writing_activation a ON a.slug=d.slug
      CROSS JOIN mapping.classroom_course_mapping c
      WHERE d.is_active IS NOT TRUE AND NOT EXISTS (
        SELECT 1 FROM assessment.writing_class_policy p
        WHERE p.test_slug=d.slug AND p.class_id=c.erp_course_class_id)
     ) THEN
    RAISE EXCEPTION 'WRITING_CLASS_HISTORY_UNVERIFIED';
  END IF;
END $guard$;
CREATE OR REPLACE FUNCTION assessment.pin_writing_class() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO assessment.writing_class_policy(test_slug,class_id,assigned_at,activation_snapshot)
  SELECT a.slug,NEW.erp_course_class_id,statement_timestamp(),a.activated_at
  FROM assessment.writing_activation a JOIN assessment.test_definition d ON d.slug=a.slug AND d.is_active
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION assessment.pin_writing_class() FROM PUBLIC;
CREATE OR REPLACE TRIGGER writing_first_class_grant AFTER INSERT OR UPDATE OF erp_course_class_id
ON mapping.classroom_course_mapping FOR EACH ROW EXECUTE FUNCTION assessment.pin_writing_class();
CREATE OR REPLACE FUNCTION assessment.pin_writing_definition() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO assessment.writing_class_policy(test_slug,class_id,assigned_at,activation_snapshot)
  SELECT a.slug,c.erp_course_class_id,statement_timestamp(),a.activated_at
  FROM assessment.writing_activation a CROSS JOIN mapping.classroom_course_mapping c
  WHERE a.slug=NEW.slug AND NEW.is_active
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION assessment.pin_writing_definition() FROM PUBLIC;
CREATE OR REPLACE TRIGGER writing_first_definition_grant AFTER INSERT OR UPDATE OF is_active
ON assessment.test_definition FOR EACH ROW EXECUTE FUNCTION assessment.pin_writing_definition();
GRANT SELECT ON assessment.writing_class_policy TO k67_app;
