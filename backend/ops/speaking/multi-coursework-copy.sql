BEGIN;
CREATE TABLE IF NOT EXISTS speaking_independent.multi_coursework_copy (
 document_id text NOT NULL,
 assignment_code text NOT NULL CHECK (assignment_code ~ '^67-speaking-[a-z0-9_-]+$'),
 tab_id text NOT NULL,
 course_id text NOT NULL,
 course_work_id text NOT NULL,
 submission_id text NOT NULL,
 google_user_id text NOT NULL,
 student_ref uuid NOT NULL,
 class_id integer NOT NULL,
 class_code text NOT NULL,
 template_digest text NOT NULL,
 entry_url text NOT NULL,
 verified_at timestamptz,
 PRIMARY KEY (document_id, assignment_code),
 UNIQUE (course_id, course_work_id, submission_id, assignment_code)
);
COMMIT;
