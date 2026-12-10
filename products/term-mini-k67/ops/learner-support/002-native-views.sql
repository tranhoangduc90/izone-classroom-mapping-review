BEGIN;

CREATE OR REPLACE VIEW assessment_support.k67_assessment_versions WITH (security_barrier=true) AS
SELECT slug, version
FROM assessment.test_definition
WHERE is_active AND slug IN ('term-test-2', 'term-test-1', 'mini-test-lesson-5');

CREATE OR REPLACE VIEW assessment_support.k67_native_attempts WITH (security_barrier=true) AS
SELECT a.erp_course_class_id, a.erp_student_contact_id, a.test_slug, a.id::text AS receipt,
       a.completed_at, a.reading_submitted_at, a.listening_submitted_at, a.superseded_at,
       CASE WHEN a.combined_result ? 'reading' THEN a.combined_result->'reading'->>'band'
            ELSE a.reading_result->>'band' END AS reading,
       CASE WHEN a.combined_result ? 'listening' THEN a.combined_result->'listening'->>'band'
            ELSE a.listening_result->>'band' END AS listening,
       a.writing_submitted_at, a.writing_scope, f.status AS writing_status,
       f.writing_score, f.task_1_score, f.task_2_score, f.task_1_run_id, f.task_2_run_id,
       f.grading_version, f.updated_at AS writing_updated_at, a.created_at
FROM assessment.term_test_attempt a
JOIN assessment_support.k67_assessment_versions d ON d.slug = a.test_slug AND d.version = a.definition_version
LEFT JOIN assessment.term_test_writing_grading_final f ON f.attempt_id = a.id
WHERE a.erp_course_class_id > 0 AND a.erp_student_contact_id > 0;

CREATE OR REPLACE VIEW assessment_support.k67_paper_mini WITH (security_barrier=true) AS
SELECT erp_course_class_id, erp_student_contact_id, source_submission_key AS receipt,
       result->'reading'->>'band' AS reading, result->'listening'->>'band' AS listening,
       source_submitted_at, id
FROM assessment.mini_test_result
WHERE test_slug='mini-test-lesson-5' AND erp_course_class_id > 0 AND erp_student_contact_id > 0;

REVOKE ALL ON assessment_support.k67_assessment_versions, assessment_support.k67_native_attempts,
  assessment_support.k67_paper_mini FROM PUBLIC;
COMMIT;
