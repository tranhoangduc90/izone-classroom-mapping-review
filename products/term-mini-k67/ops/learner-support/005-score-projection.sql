BEGIN;

CREATE TABLE assessment_support.k67_score_projection (
  policy_version text NOT NULL,
  erp_course_class_id bigint NOT NULL,
  erp_student_contact_id bigint NOT NULL,
  assessments jsonb NOT NULL CHECK (jsonb_typeof(assessments) = 'array' AND jsonb_array_length(assessments) = 3),
  decision_source_test text CHECK (decision_source_test IN ('term-test-2','term-test-1','mini-test-lesson-5')),
  verified_at timestamptz NOT NULL DEFAULT now(),
  source_unavailable boolean NOT NULL DEFAULT false,
  PRIMARY KEY (policy_version, erp_course_class_id, erp_student_contact_id),
  FOREIGN KEY (policy_version, erp_course_class_id, erp_student_contact_id)
    REFERENCES assessment_support.k67_classification (policy_version, erp_course_class_id, erp_student_contact_id)
);

REVOKE ALL ON assessment_support.k67_score_projection FROM PUBLIC;
GRANT SELECT, INSERT ON assessment_support.k67_score_projection TO k67_support_worker;
GRANT UPDATE (assessments, decision_source_test, verified_at, source_unavailable)
  ON assessment_support.k67_score_projection TO k67_support_worker;
GRANT SELECT ON assessment_support.k67_score_projection TO reading67_support_dashboard;

COMMIT;
