// Never send the source attempt token, essay, or its score to the retake publisher.
// Read the linked finalized source in one database snapshot. Do not rank by score.
// Only the fixed teacher query below may refer to the authorized outer roster.
function inheritedQuery(forTeacher) {
  return `SELECT a.completed_at AS retake_at, s.writing_submitted_at AS source_at, p.assigned_at>p.activation_snapshot AS enabled,
      s.id IS NOT NULL AS linked, f.status, f.writing_score,
      CASE WHEN s.id IS NULL THEN false ELSE EXISTS (
        SELECT 1 FROM assessment.term_test_attempt x
        WHERE x.id<>s.id AND x.test_slug=s.test_slug AND x.definition_version=s.definition_version
        AND x.erp_course_class_id=s.erp_course_class_id AND x.erp_student_contact_id=s.erp_student_contact_id
        AND x.superseded_at IS NULL AND x.writing_scope='exam' AND x.writing_submitted_at>=s.writing_submitted_at
      ) END AS conflict
    FROM assessment.term_test_attempt a
    JOIN assessment.writing_class_policy p ON p.test_slug=a.test_slug AND p.class_id=a.erp_course_class_id
    LEFT JOIN assessment.term_test_attempt s
      ON s.id=a.writing_source_attempt_id AND s.test_slug=a.test_slug AND s.definition_version=a.definition_version
      AND s.erp_course_class_id=a.erp_course_class_id AND s.erp_student_contact_id=a.erp_student_contact_id
      AND s.writing_scope='exam' AND s.superseded_at IS NULL AND s.completed_at IS NOT NULL
      AND s.writing_submitted_at IS NOT NULL AND s.created_at<=a.created_at AND s.writing_submitted_at<=a.created_at
    LEFT JOIN assessment.term_test_writing_grading_final f ON f.attempt_id=s.id
      AND f.ready_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM assessment.term_test_writing_grading_run r
          WHERE r.id=f.task_2_run_id AND r.attempt_id=s.id AND r.task_number=2
          AND r.essay_text=s.writing_task_2
          AND ((r.word_count>0 AND length(btrim(r.essay_text))>0
                AND coalesce(r.result_json->>'gradingMethod','')<>'blank_rule')
            OR (r.word_count=0 AND r.result_json->>'gradingMethod'='blank_rule'
                AND r.task_score=0 AND r.result_json->'halfSum'='0'::jsonb))
          AND r.grading_version=f.grading_version AND r.status='complete'
          AND r.result_json->'policy'->>'version'='term-final-half-v2'
          AND r.result_json->'policy'->'required'=CASE WHEN a.test_slug='term-test-1' THEN '[2]'::jsonb ELSE '[1,2]'::jsonb END
          AND r.result_json->'policy'->'examId'=to_jsonb(p.id))
      AND ((a.test_slug='term-test-1' AND f.task_1_run_id IS NULL) OR
          (a.test_slug='term-test-2' AND EXISTS (SELECT 1 FROM assessment.term_test_writing_grading_run r
          WHERE r.id=f.task_1_run_id AND r.attempt_id=s.id AND r.task_number=1
          AND r.essay_text=s.writing_task_1
          AND ((r.word_count>0 AND length(btrim(r.essay_text))>0
                AND coalesce(r.result_json->>'gradingMethod','')<>'blank_rule')
            OR (r.word_count=0 AND r.result_json->>'gradingMethod'='blank_rule'
                AND r.task_score=0 AND r.result_json->'halfSum'='0'::jsonb))
          AND r.grading_version=f.grading_version AND r.status='complete'
          AND r.result_json->'policy'->>'version'='term-final-half-v2'
          AND r.result_json->'policy'->'required'=CASE WHEN a.test_slug='term-test-1' THEN '[2]'::jsonb ELSE '[1,2]'::jsonb END
          AND r.result_json->'policy'->'examId'=to_jsonb(p.id))))
    WHERE ${forTeacher ? `a.test_slug=definition.slug AND a.definition_version=definition.version
        AND a.erp_course_class_id=student.erp_course_class_id AND a.erp_student_contact_id=student.erp_student_contact_id` : 'a.id=$1::uuid'}
      AND a.writing_scope='lr_only' AND a.superseded_at IS NULL
      AND a.completed_at IS NOT NULL AND a.test_slug IN ('term-test-1','term-test-2')`;
}

export const teacherRetakeJoin = `LEFT JOIN LATERAL (
  SELECT jsonb_build_object('completedAt', r.retake_at, 'sourceAt', r.source_at,
    'writingScore', CASE WHEN valid.ok THEN r.writing_score ELSE NULL END,
    'verificationRequired', NOT valid.ok OR r.conflict) AS review
  FROM (
    SELECT match.*,count(*) OVER (PARTITION BY match.retake_at) AS same_time
    FROM (${inheritedQuery(true)}) AS match
    WHERE match.enabled IS TRUE
    ORDER BY match.retake_at DESC LIMIT 1
  ) r
  CROSS JOIN LATERAL (SELECT (r.same_time=1 AND r.linked AND r.status='ready'
    AND r.writing_score BETWEEN 0 AND 9 AND r.writing_score*2=trunc(r.writing_score*2)) IS TRUE AS ok) valid
) retake ON true`;

export async function inheritedWriting(pool,token) {
  const {rows}=await pool.query(inheritedQuery(false),[token]);
  if(rows.length!==1 || rows[0].enabled!==true)return null;
  const r=rows[0];
  const score=Number(r.writing_score);
  const ready=r.linked && r.status==='ready' && r.writing_score!=null &&
    String(r.writing_score).trim()!=='' && Number.isInteger(score*2) && score>=0 && score<=9;
  return {status:ready?'ready':'verifying',ready,writingScore:ready?score:null,
    inherited:true,verificationRequired:!ready || r.conflict,
    message:!ready?'Đang xác minh bài Writing đã nộp. Bạn không cần nộp lại.':'Điểm Writing từ kỳ thi gốc.',
    taskStates:{},tasks:[]};
}
