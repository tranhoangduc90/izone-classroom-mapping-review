BEGIN;

CREATE TABLE assessment_support.k67_teacher_decision (
  erp_course_class_id bigint NOT NULL CHECK (erp_course_class_id > 0),
  erp_student_contact_id bigint NOT NULL CHECK (erp_student_contact_id > 0),
  decision text CHECK (decision IN ('standard', 'needs_support')),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (erp_course_class_id, erp_student_contact_id)
);

CREATE TABLE assessment_support.k67_teacher_decision_event (
  operation_id uuid PRIMARY KEY,
  erp_course_class_id bigint NOT NULL,
  erp_student_contact_id bigint NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  actor_email text NOT NULL CHECK (length(actor_email) BETWEEN 1 AND 320),
  actor_subject text NOT NULL CHECK (length(actor_subject) BETWEEN 1 AND 255),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  previous_manual text CHECK (previous_manual IN ('standard', 'needs_support')),
  next_manual text CHECK (next_manual IN ('standard', 'needs_support')),
  previous_effective text NOT NULL CHECK (previous_effective IN ('standard', 'needs_support')),
  next_effective text NOT NULL CHECK (next_effective IN ('standard', 'needs_support')),
  note text NOT NULL CHECK (length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (erp_course_class_id, erp_student_contact_id, revision),
  FOREIGN KEY (erp_course_class_id, erp_student_contact_id)
    REFERENCES assessment_support.k67_teacher_decision (erp_course_class_id, erp_student_contact_id)
);

CREATE VIEW assessment_support.k67_effective_classification AS
WITH latest AS (
  SELECT erp_course_class_id, erp_student_contact_id, decision, source_test, updated_at
  FROM assessment_support.k67_classification
  WHERE policy_version = 'latest-complete-k67-v1' AND active
), automatic AS (
  SELECT *, 'latest'::text AS basis FROM latest
  UNION ALL
  SELECT legacy.erp_course_class_id, legacy.erp_student_contact_id, legacy.decision,
         CASE WHEN legacy.decision IN ('standard', 'needs_support') THEN 'mini-test-lesson-5' END,
         NULL::timestamptz, 'legacy'::text
  FROM assessment_support.learner_classification AS legacy
  WHERE legacy.test_slug = 'mini-test-lesson-5'
    AND NOT EXISTS (
      SELECT FROM latest
      WHERE latest.erp_course_class_id = legacy.erp_course_class_id
        AND latest.erp_student_contact_id = legacy.erp_student_contact_id
    )
)
SELECT erp_course_class_id, erp_student_contact_id,
       COALESCE(manual.decision, automatic.decision, 'pending') AS decision,
       manual.decision AS manual_decision,
       COALESCE(manual.revision, 0) AS manual_revision,
       automatic.decision AS automatic_decision,
       automatic.source_test, automatic.updated_at AS automatic_updated_at,
       automatic.basis AS automatic_basis
FROM automatic
FULL JOIN assessment_support.k67_teacher_decision AS manual
USING (erp_course_class_id, erp_student_contact_id);

REVOKE ALL ON assessment_support.k67_teacher_decision,
  assessment_support.k67_teacher_decision_event,
  assessment_support.k67_effective_classification FROM PUBLIC;

GRANT SELECT (erp_course_class_id, erp_student_contact_id, decision)
  ON assessment_support.k67_effective_classification TO reading67_materials_support_ro;

-- Provision this login separately in the dashboard deployment with a scoped credential.
GRANT USAGE ON SCHEMA assessment_support TO reading67_support_dashboard;
GRANT SELECT ON assessment_support.k67_effective_classification,
  assessment_support.k67_teacher_decision, assessment_support.k67_teacher_decision_event
  TO reading67_support_dashboard;
GRANT INSERT, UPDATE (decision, revision)
  ON assessment_support.k67_teacher_decision TO reading67_support_dashboard;
GRANT INSERT ON assessment_support.k67_teacher_decision_event TO reading67_support_dashboard;

COMMIT;
