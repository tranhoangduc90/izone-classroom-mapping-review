-- A publisher may register a prompt set only after verifying a new Homework release.
-- Older work keeps the URLs in doctor_exercise. The student API only reads this registry.
BEGIN;

CREATE TABLE speaking_homework.doctor_prompt_delivery (
  engine text NOT NULL CHECK (engine IN ('legacy', 'independent')),
  course_id text NOT NULL,
  course_work_id text NOT NULL,
  class_id bigint NOT NULL,
  assignment_code text NOT NULL,
  content_version text NOT NULL CHECK (content_version ~ '^[0-9a-f]{64}$'),
  legacy_assignment_id uuid REFERENCES speaking_homework.assignment(id),
  prompt_version text NOT NULL,
  published_at timestamptz NOT NULL,
  eligible_from timestamptz NOT NULL,
  publication_proof_sha256 text NOT NULL CHECK (publication_proof_sha256 ~ '^[0-9a-f]{64}$'),
  urls jsonb NOT NULL CHECK (jsonb_typeof(urls) = 'object' AND urls <> '{}'::jsonb),
  PRIMARY KEY (engine, course_id, course_work_id, class_id, assignment_code, content_version),
  CHECK ((engine = 'legacy') = (legacy_assignment_id IS NOT NULL)),
  CHECK (published_at >= eligible_from)
);

-- Use a digest of the lesson that a legacy grant actually opens, including its parts and rubric.
CREATE VIEW speaking_homework.doctor_legacy_assignment_version AS
SELECT a.id, a.class_id, a.course_id, a.course_work_id, a.assignment_code,
  encode(sha256(convert_to(jsonb_build_array(a.doctor_course_key, a.required_practice_count,
    (SELECT jsonb_agg(jsonb_build_array(p.part_key,p.display_title,p.practice_url,p.min_questions,p.position)
      ORDER BY p.position) FROM speaking_homework.assignment_part p WHERE p.assignment_id=a.id)
  )::text,'UTF8')),'hex') AS content_version
FROM speaking_homework.assignment a;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'speaking_homework_api') THEN
    GRANT SELECT ON speaking_homework.doctor_prompt_delivery,
      speaking_homework.doctor_legacy_assignment_version TO speaking_homework_api;
  END IF;
END $$;

COMMIT;
