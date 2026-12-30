ALTER TABLE learning.assignment_block_release
  ADD COLUMN IF NOT EXISTS answers_released_at timestamptz,
  ADD COLUMN IF NOT EXISTS answers_released_by text;

-- Scope comes from the actual assignment, including older snapshots without courseCode.
CREATE OR REPLACE FUNCTION learning.part_scores_enabled(course text, assignment_id uuid)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(course IN ('56','67','DEMO-56','DEMO-67'),false) AND assignment_id IS NOT NULL
$$;
