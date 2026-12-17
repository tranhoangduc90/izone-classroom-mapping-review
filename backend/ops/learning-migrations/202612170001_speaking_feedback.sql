-- Nullable, no backfill. Older readers continue using note_text. Keep the two
-- representations together even if an old writer is briefly back in service.
DO $migration$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['student_session_comment','student_session_comment_revision',
      'teacher_session_comment_draft','teacher_session_comment_draft_operation']
  LOOP
    EXECUTE format('ALTER TABLE learning.%I ADD COLUMN IF NOT EXISTS speaking_feedback jsonb',target);
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='speaking_text_consistent'
        AND conrelid=format('learning.%I',target)::regclass) THEN
      EXECUTE format($check$
        ALTER TABLE learning.%I ADD CONSTRAINT speaking_text_consistent CHECK (
          speaking_feedback IS NULL OR (
            note_text IS NOT NULL AND jsonb_typeof(speaking_feedback)='object'
            AND speaking_feedback ?& ARRAY['strengths','improvements']
            AND jsonb_typeof(speaking_feedback->'strengths')='string'
            AND jsonb_typeof(speaking_feedback->'improvements')='string'
            AND note_text=concat_ws(E'\n\n',
              E'Điểm mạnh\n'||nullif(speaking_feedback->>'strengths',''),
              E'Cần cải thiện\n'||nullif(speaking_feedback->>'improvements',''))
          )
        ) NOT VALID
      $check$,target);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='learning_api') THEN
    GRANT UPDATE(speaking_feedback) ON learning.teacher_session_comment_draft TO learning_api;
  END IF;
END
$migration$;
