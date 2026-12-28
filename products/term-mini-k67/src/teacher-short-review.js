// Constants only. The enclosing teacher queries select the current authorized
// class, student and latest submission. No result JSON or score is returned.
const held = `run.status='complete' AND run.grading_version=1
  AND run.result_json#>>'{policy,version}'='term-final-half-v2'
  AND run.word_count > 0 AND run.word_count < CASE run.task_number WHEN 1 THEN 75 WHEN 2 THEN 125 END
  AND (run.task_score>=6 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(run.result_json->'criteria')='array'
      THEN run.result_json->'criteria' ELSE '[]'::jsonb END) c
    WHERE jsonb_typeof(c->'bandScore')='number' AND c->'bandScore'>='6'::jsonb))
  AND NOT EXISTS (SELECT 1 FROM assessment.term_test_writing_grading_final f
    WHERE f.attempt_id=run.attempt_id AND f.status='ready')
  AND EXISTS (SELECT 1 FROM assessment.term_test_attempt a WHERE a.id=run.attempt_id
    AND a.writing_submitted_at IS NOT NULL AND a.superseded_at IS NULL
    AND a.test_slug IN ('term-test-1','term-test-2','term-test-1-k56','term-test-2-k56')
    AND a.definition_version=(SELECT version FROM definition)
    AND run.essay_text=CASE run.task_number WHEN 1 THEN a.writing_task_1 ELSE a.writing_task_2 END
    AND btrim(run.essay_text)<>''
    AND CASE WHEN a.test_slug LIKE '%-k56' THEN
      run.result_json#>>'{policy,slug}'=a.test_slug AND run.result_json#>>'{policy,task}'=run.task_number::text
      ELSE run.result_json#>'{policy,required}' @> jsonb_build_array(run.task_number) END)`;

// A later proposal must not hide a hold on the initial grading run.
// Only internal, fixed aliases are substituted. No request value enters SQL.
export const heldRosterSql = `coalesce((
  SELECT jsonb_build_object('status','review_required') ||
    jsonb_object_agg('task'||run.task_number||'State','review_required'::text) ||
    jsonb_object_agg('task'||run.task_number||'ReviewReason','short_high'::text)
  FROM assessment.term_test_writing_grading_run run
  WHERE run.attempt_id=WRITING_SOURCE.id AND ${held}
), '{}'::jsonb)`;
export const heldWritingDetailSql = `UNION ALL
  SELECT attempt.student_name_snapshot,
    jsonb_build_object('taskNumber',run.task_number,'wordCount',run.word_count,
      'status','review_required','reviewReason','short_high',
      'essay',run.essay_text,'prompt',run.prompt_text,'promptImage',run.prompt_image_url)
  FROM latest_attempt attempt
  JOIN assessment.term_test_writing_grading_run run ON run.attempt_id=attempt.id
  WHERE run.task_number=$6::smallint AND ${held}`;
