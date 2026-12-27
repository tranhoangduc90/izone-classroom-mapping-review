-- Begin a transaction as schema owner before installation. Do not update existing results.
LOCK TABLE assessment_k56.term_test_class_access IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE IF NOT EXISTS assessment_k56.writing_activation(
  slug text PRIMARY KEY CHECK(slug IN ('term-test-1-k56','term-test-2-k56','mini-test-k56')),
  activated_at timestamptz
);
INSERT INTO assessment_k56.writing_activation(slug) VALUES ('term-test-1-k56'),('term-test-2-k56'),('mini-test-k56') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS assessment_k56.writing_class_policy(
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  test_slug text NOT NULL REFERENCES assessment_k56.writing_activation(slug),
  class_id bigint NOT NULL,
  assigned_at timestamptz NOT NULL,
  activation_snapshot timestamptz,
  UNIQUE(test_slug,class_id)
);
INSERT INTO assessment_k56.writing_class_policy(test_slug,class_id,assigned_at)
SELECT a.slug,c.erp_course_class_id,statement_timestamp()
FROM assessment_k56.writing_activation a JOIN assessment_k56.term_test_class_access c ON c.test_slug=a.slug
ON CONFLICT DO NOTHING;
-- An older attempt still proves prior assignment if access was removed.
INSERT INTO assessment_k56.writing_class_policy(test_slug,class_id,assigned_at)
SELECT a.slug,t.erp_course_class_id,min(t.created_at)
FROM assessment_k56.writing_activation a JOIN assessment_k56.term_test_attempt t ON t.test_slug=a.slug
WHERE t.erp_course_class_id IS NOT NULL
GROUP BY a.slug,t.erp_course_class_id
ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION assessment_k56.pin_writing_class() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.enabled THEN
    INSERT INTO assessment_k56.writing_class_policy(test_slug,class_id,assigned_at,activation_snapshot)
    SELECT a.slug,NEW.erp_course_class_id,statement_timestamp(),a.activated_at
    FROM assessment_k56.writing_activation a WHERE a.slug=NEW.test_slug
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION assessment_k56.pin_writing_class() FROM PUBLIC;
CREATE OR REPLACE TRIGGER pin_first_writing_access AFTER INSERT OR UPDATE OF enabled,erp_course_class_id,test_slug
ON assessment_k56.term_test_class_access FOR EACH ROW EXECUTE FUNCTION assessment_k56.pin_writing_class();
GRANT SELECT ON assessment_k56.writing_class_policy TO k56_shared_api;
