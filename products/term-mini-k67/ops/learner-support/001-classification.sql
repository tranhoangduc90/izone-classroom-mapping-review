BEGIN;
CREATE SCHEMA IF NOT EXISTS assessment_support;
CREATE TABLE IF NOT EXISTS assessment_support.k67_classification (
  policy_version text NOT NULL,
  erp_course_class_id bigint NOT NULL CHECK (erp_course_class_id > 0),
  erp_student_contact_id bigint NOT NULL CHECK (erp_student_contact_id > 0),
  decision text NOT NULL CHECK (decision IN ('standard', 'needs_support')),
  source_test text CHECK (source_test IN ('term-test-2', 'term-test-1', 'mini-test-lesson-5')),
  evidence_version text NOT NULL CHECK (evidence_version ~ '^[[:xdigit:]]{64}$'),
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (policy_version, erp_course_class_id, erp_student_contact_id)
);
REVOKE ALL ON assessment_support.k67_classification FROM PUBLIC;
COMMIT;
