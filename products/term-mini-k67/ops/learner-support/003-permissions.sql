BEGIN;
-- Create the scoped login separately with credentials held by the scheduled service.
DO $grant$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO k67_support_worker', current_database());
END
$grant$;
GRANT USAGE ON SCHEMA assessment_support TO k67_support_worker, reading67_materials_support_ro;
GRANT SELECT ON assessment_support.k67_assessment_versions, assessment_support.k67_native_attempts,
  assessment_support.k67_paper_mini TO k67_support_worker;
GRANT SELECT (test_slug, erp_course_class_id, erp_student_contact_id, decision)
  ON assessment_support.learner_classification TO k67_support_worker;
GRANT SELECT, INSERT, UPDATE ON assessment_support.k67_classification TO k67_support_worker;

GRANT SELECT (policy_version, erp_course_class_id, erp_student_contact_id, decision, active)
  ON assessment_support.k67_classification TO reading67_materials_support_ro;
COMMIT;
