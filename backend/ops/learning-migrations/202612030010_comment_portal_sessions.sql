-- Preserve the original storage number even when Portal renumbers a lesson.
CREATE TABLE learning.comment_portal_session (
  erp_course_class_id BIGINT NOT NULL CHECK (erp_course_class_id > 0),
  portal_session_id BIGINT NOT NULL CHECK (portal_session_id > 0),
  session_number INTEGER NOT NULL CHECK (session_number BETWEEN 1 AND 100),
  established_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (erp_course_class_id, portal_session_id),
  UNIQUE (erp_course_class_id, session_number)
);

-- Confirmed-plan limits still protect legacy comments and drafts. Verified
-- Portal bindings own their storage number independently of the plan's size.
CREATE OR REPLACE FUNCTION learning.guard_comment_session_plan() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM learning.student_session_comment AS comment
    WHERE comment.erp_course_class_id=NEW.erp_course_class_id
      AND comment.session_number>NEW.total_sessions
      AND NOT EXISTS (
        SELECT 1 FROM learning.comment_portal_session AS binding
        WHERE binding.erp_course_class_id=comment.erp_course_class_id
          AND binding.session_number=comment.session_number
      )
  ) OR EXISTS (
    SELECT 1 FROM learning.teacher_session_comment_draft AS draft
    WHERE draft.erp_course_class_id=NEW.erp_course_class_id
      AND draft.session_number>NEW.total_sessions
      AND draft.note_text IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM learning.comment_portal_session AS binding
        WHERE binding.erp_course_class_id=draft.erp_course_class_id
          AND binding.session_number=draft.session_number
      )
  ) THEN
    RAISE EXCEPTION 'Kế hoạch phải giữ các buổi đã có nhận xét hoặc nháp.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='learning_api') THEN
  GRANT SELECT,INSERT ON learning.comment_portal_session TO learning_api;
END IF; END $$;
