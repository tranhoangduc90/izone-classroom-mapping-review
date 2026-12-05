-- Phiên bản đề và thời điểm phát được ghim theo đúng bài giao Classroom.
BEGIN;
CREATE TABLE IF NOT EXISTS listening_practice.classroom_delivery (
  course_id text NOT NULL,
  coursework_id text NOT NULL,
  code text NOT NULL,
  content_id uuid NOT NULL REFERENCES listening_practice.content(id),
  class_name text NOT NULL,
  template_document_id text NOT NULL,
  source_version text NOT NULL,
  classroom_release_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(course_id,coursework_id,code)
);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='listening_practice_app') THEN
  GRANT SELECT,INSERT ON listening_practice.classroom_delivery TO listening_practice_app;
 END IF;
END $$;
COMMIT;
