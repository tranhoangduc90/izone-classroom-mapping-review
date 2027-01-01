import { buildTeacherClassAccessPredicate } from './teacher-class-access-sql.js';

// Dữ liệu nhận vào: email đã xác thực và mã lớp trong câu SQL.
// Việc chính: dùng phân công lớp hoặc quyền quản trị chỉ của Progress Log.
// Kết quả: mọi thao tác Learning cùng kiểm một phạm vi quyền; ứng dụng khác không nhận quyền này.
// Khi lỗi: thiếu bảng/quyền đọc làm truy vấn dừng, không tự mở quyền rộng.
export function buildLearningClassAccessPredicate({ reviewerEmailSql, classIdSql }) {
  const teacherAccess = buildTeacherClassAccessPredicate({ reviewerEmailSql, classIdSql });
  return `(${teacherAccess} OR EXISTS (
    SELECT 1
    FROM learning.progress_log_admin AS progress_admin
    JOIN mapping.reviewer_account AS account
      ON account.email = progress_admin.reviewer_email AND account.status = 'active'
    WHERE progress_admin.reviewer_email = ${reviewerEmailSql}
      AND progress_admin.status = 'active'
  ))`;
}

// Mọi truy vấn dùng placeholder PostgreSQL; không ghép input học viên/giảng viên vào chuỗi SQL.

// Hai câu cố định dùng chung lọc trạng thái, danh sách và phần mở. Bản có lịch chỉ dùng
// để hiển thị. Khi ghi vẫn khóa phiếu và đọc hạn nộp trong giao dịch của lần ghi.
const publicWindowFields = `
  assignment.extension_closes_at, assignment.management_revision,
  assignment.auto_submission_threshold_at, assignment.auto_submission_closes_at,
  clock_timestamp() AS server_now,
  (SELECT count(DISTINCT submission.student_ref) FROM learning.submission AS submission
    WHERE submission.assignment_id = assignment.id AND submission.completeness = 'complete') AS complete_students,
  target.portal_session_id::text AS pinned_id, binding.target_session_id::text AS binding_id,
  binding.review_required,
  CASE WHEN target.portal_session_id IS NULL AND binding.target_session_id IS NULL
    THEN plan.session_dates END AS session_dates,`;
const publicWindowTables = `
LEFT JOIN learning.form_assignment_portal_target AS target ON target.assignment_id = assignment.id
LEFT JOIN learning.portal_attendance_binding AS binding ON binding.assignment_id = assignment.id
LEFT JOIN learning.class_journey_plan AS plan ON plan.erp_course_class_id = assignment.erp_course_class_id
  AND target.portal_session_id IS NULL AND binding.target_session_id IS NULL`;

function publicAssignmentQuery(includeWindow) {
  return `SELECT
  assignment.id::text AS assignment_id,
  assignment.public_token::text AS public_token,
  assignment.organization_key,
  assignment.course_code,
  assignment.erp_course_class_id::text AS class_id,
  assignment.class_name_snapshot AS class_name,
  assignment.session_number,
  assignment.title,
  assignment.opens_at,
  assignment.closes_at,
  assignment.status,${includeWindow ? publicWindowFields : ''}
  version.id::text AS form_version_id,
  version.definition_hash,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'blockId', release.block_id::text,
      'checkpoint', release.checkpoint,
      'status', release.status,
      'releaseVersion', release.release_version,
      'partScores', learning.part_scores_enabled(assignment.course_code,assignment.id), 'answersReleased', release.answers_released_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM learning.form_version av WHERE av.id=assignment.form_version_id
          AND (av.public_definition->>'answerPolicyVersion') IS NULL AND (assignment.answer_release_override='immediate' OR av.public_definition->>'answerReleasePolicy'='immediate')),
      'releasedAt', release.released_at
    ) ORDER BY release.checkpoint)
    FROM learning.assignment_block_release AS release
    WHERE release.assignment_id = assignment.id
  ), '[]'::jsonb) AS block_releases,
  COALESCE((
    SELECT jsonb_agg(
      jsonb_build_object(
        'studentRef', roster.student_ref::text,
        'name', roster.student_name_snapshot,
        'discriminator', roster.display_discriminator
      ) ORDER BY roster.student_name_snapshot, roster.student_ref
    )
    FROM learning.form_assignment_roster AS roster
    WHERE roster.assignment_id = assignment.id
  ), '[]'::jsonb) AS roster
FROM learning.form_assignment AS assignment
JOIN learning.form_version AS version ON version.id = assignment.form_version_id${includeWindow ? publicWindowTables : ''}
WHERE assignment.public_token = $1::uuid
  AND assignment.status = 'published'
  AND version.status = 'published'
  AND (assignment.opens_at IS NULL OR assignment.opens_at <= now())
  AND (assignment.closes_at IS NULL OR assignment.closes_at > now());`;
}

export const fetchPublicLearningAssignmentSql = publicAssignmentQuery(false);
export const fetchPublicLearningAssignmentSnapshotSql = publicAssignmentQuery(true);

export const fetchPublishedLearningDefinitionSql = `SELECT public_definition
FROM learning.form_version
WHERE id=$1::uuid AND definition_hash=$2 AND status='published';`;

export const fetchLearningJourneyContextSql = `SELECT
  assignment.id::text AS assignment_id,
  assignment.erp_course_class_id::text AS class_id,
  assignment.class_name_snapshot AS class_name,
  assignment.course_code,
  assignment.session_number,
  assignment.title,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'studentRef', roster.student_ref::text,
      'name', roster.student_name_snapshot,
      'discriminator', roster.display_discriminator
    ) ORDER BY roster.student_name_snapshot, roster.student_ref)
    FROM learning.form_assignment_roster AS roster
    WHERE roster.assignment_id = assignment.id
  ), '[]'::jsonb) AS roster
FROM learning.form_assignment AS assignment
WHERE assignment.public_token = $1::uuid
  AND assignment.status IN ('published', 'closed');`;

// Chỉ dịch vụ demo có khóa máy chủ mới được đọc đáp án riêng. Không truy vấn roster/bài làm.
export const fetchLearningDemoSourceSql = `SELECT
  assignment.id::text AS source_assignment_id,
  assignment.class_name_snapshot AS class_name,
  assignment.course_code,
  assignment.session_number,
  assignment.title,
  assignment.answer_release_override,
  version.definition_hash,
  version.public_definition,
  grading.private_definition,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('blockId', release.block_id::text,
    'checkpoint', release.checkpoint, 'status', release.status, 'answersReleased', release.answers_released_at IS NOT NULL) ORDER BY release.checkpoint)
    FROM learning.assignment_block_release AS release
    WHERE release.assignment_id = assignment.id), '[]'::jsonb) AS block_releases
FROM learning.form_assignment AS assignment
JOIN learning.form_version AS version ON version.id = assignment.form_version_id
JOIN learning.form_grading_key AS grading ON grading.form_version_id = version.id
WHERE assignment.public_token = $1::uuid
  AND assignment.status IN ('published', 'closed')
  AND version.status = 'published';`;

// Chỉ cấp link xem thử khi giảng viên có quyền với lớp của đúng phiếu đã phát hành.
export const fetchTeacherLearningDemoGrantSql = `SELECT
  assignment.id::text AS assignment_id,
  assignment.public_token::text AS public_token,
  version.definition_hash
FROM learning.form_assignment AS assignment
JOIN learning.form_version AS version ON version.id = assignment.form_version_id
WHERE assignment.id = $1::uuid
  AND assignment.status IN ('published', 'closed')
  AND version.status = 'published'
  AND assignment.course_code IS DISTINCT FROM 'DEMO-56'
  AND assignment.course_code IS DISTINCT FROM 'DEMO-67'
  AND ($3::boolean OR ${buildLearningClassAccessPredicate({
    reviewerEmailSql: '$2', classIdSql: 'assignment.erp_course_class_id'
  })});`;

export const fetchAssignmentStudentSql = `SELECT
  assignment.id::text AS assignment_id,
  assignment.form_version_id::text AS form_version_id,
  version.definition_hash,
  version.public_definition,
  roster.student_ref::text AS student_ref,
  roster.student_name_snapshot AS student_name,
  roster.display_discriminator,
  assignment.erp_course_class_id::text AS class_id,
  assignment.class_name_snapshot AS class_name,
  assignment.session_number,
  assignment.organization_key,
  assignment.course_code,
  learning.part_scores_enabled(assignment.course_code,assignment.id) AS part_scores,
  ARRAY(SELECT r.block_id::text FROM learning.assignment_block_release r
    WHERE r.assignment_id=assignment.id AND r.answers_released_at IS NOT NULL) AS opened_answers,
  assignment.answer_release_override
FROM learning.form_assignment AS assignment
JOIN learning.form_version AS version ON version.id = assignment.form_version_id
JOIN learning.form_assignment_roster AS roster
  ON roster.assignment_id = assignment.id
  AND roster.student_ref = $2::uuid
WHERE assignment.public_token = $1::uuid
  AND assignment.status = 'published'
  AND version.status = 'published'
  AND (assignment.opens_at IS NULL OR assignment.opens_at <= now())
  AND (assignment.closes_at IS NULL OR assignment.closes_at > now());`;

export const findActiveLearningAttemptSql = `SELECT
  id::text AS attempt_id,
  attempt_token::text AS attempt_token,
  assignment_id::text AS assignment_id,
  form_version_id::text AS form_version_id,
  definition_hash,
  student_ref::text AS student_ref,
  draft,
  draft_revision,
  status
FROM learning.attempt
WHERE assignment_id = $1::uuid
  AND student_ref = $2::uuid
  AND status = 'active'
ORDER BY created_at DESC
LIMIT 1
FOR UPDATE;`;

export const fetchLearningAttemptCheckpointsSql = `SELECT DISTINCT ON (block_id)
  id::text AS checkpoint_submission_id,
  block_id::text AS block_id,
  checkpoint,
  completeness,
  missing_item_version_ids,
  response_payload,
  submitted_at
FROM learning.checkpoint_submission
WHERE attempt_id = $1::uuid
ORDER BY block_id, checkpoint_revision DESC, submitted_at DESC;`;

export const fetchLearningFormGradingKeySql = `SELECT private_definition
FROM learning.form_grading_key
WHERE form_version_id = $1::uuid;`;

export const fetchLearningAssignmentCheckpointScoresSql = `SELECT DISTINCT ON (checkpoint.student_ref, checkpoint.block_id)
  checkpoint.student_ref::text AS student_ref,
  checkpoint.block_id::text AS block_id,
  checkpoint.response_payload,
  version.public_definition,
  grading.private_definition,
  assignment.answer_release_override
FROM learning.checkpoint_submission AS checkpoint
JOIN learning.form_assignment AS assignment ON assignment.id = checkpoint.assignment_id
JOIN learning.attempt AS attempt ON attempt.id = checkpoint.attempt_id
  AND attempt.status <> 'superseded'
JOIN learning.form_version AS version ON version.id = checkpoint.form_version_id
JOIN learning.form_grading_key AS grading ON grading.form_version_id = version.id
WHERE checkpoint.assignment_id = $1::uuid
ORDER BY checkpoint.student_ref, checkpoint.block_id,
  checkpoint.checkpoint_revision DESC, checkpoint.submitted_at DESC;`;

export const insertLearningAttemptSql = `INSERT INTO learning.attempt (
  assignment_id,
  form_version_id,
  definition_hash,
  student_ref,
  client_idempotency_key,
  identity_confirmation
) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, 'self_confirmed')
ON CONFLICT (assignment_id, student_ref) WHERE status = 'active' DO UPDATE SET
  updated_at = learning.attempt.updated_at
RETURNING
  id::text AS attempt_id,
  attempt_token::text AS attempt_token,
  assignment_id::text AS assignment_id,
  form_version_id::text AS form_version_id,
  definition_hash,
  student_ref::text AS student_ref,
  draft,
  draft_revision,
  status;`;

export const fetchLearningAttemptContextSql = `SELECT
  attempt.id::text AS attempt_id,
  attempt.attempt_token::text AS attempt_token,
  attempt.assignment_id::text AS assignment_id,
  attempt.form_version_id::text AS form_version_id,
  attempt.definition_hash,
  attempt.student_ref::text AS student_ref,
  attempt.status AS attempt_status,
  attempt.draft,
  attempt.draft_hash,
  attempt.draft_revision,
  assignment.organization_key,
  (to_jsonb(assignment)->>'makeup_reason') IS NOT NULL AS is_makeup,
  assignment.course_code,
  assignment.erp_course_class_id::text AS class_id,
  assignment.class_name_snapshot AS class_name,
  assignment.session_number,
  assignment.title AS assignment_title,
  assignment.status AS assignment_status,
  learning.part_scores_enabled(assignment.course_code,assignment.id) AS part_scores,
  ARRAY(SELECT r.block_id::text FROM learning.assignment_block_release r
    WHERE r.assignment_id=assignment.id AND r.answers_released_at IS NOT NULL) AS opened_answers,
  assignment.answer_release_override,
  assignment.closes_at,
  roster.student_name_snapshot AS student_name,
  roster.erp_student_contact_id::text AS student_id,
  attendance.status AS attendance_status,
  attendance.decided_by_email AS attendance_decided_by_email,
  version.public_definition,
  grading.grader_version,
  grading.private_definition
FROM learning.attempt AS attempt
JOIN learning.form_assignment AS assignment ON assignment.id = attempt.assignment_id
LEFT JOIN learning.attendance_record AS attendance
  ON attendance.assignment_id = attempt.assignment_id AND attendance.student_ref = attempt.student_ref
JOIN learning.form_assignment_roster AS roster
  ON roster.assignment_id = attempt.assignment_id
  AND roster.student_ref = attempt.student_ref
JOIN learning.form_version AS version
  ON version.id = attempt.form_version_id
  AND version.definition_hash = attempt.definition_hash
JOIN learning.form_grading_key AS grading ON grading.form_version_id = version.id
WHERE attempt.attempt_token = $1::uuid
  AND assignment.status IN ('published','closed')
FOR UPDATE OF attempt;`;

export const saveLearningDraftSql = `UPDATE learning.attempt
SET
  draft = $3::jsonb,
  draft_hash = $4,
  draft_revision = $2,
  draft_updated_at = now(),
  updated_at = now()
WHERE attempt_token = $1::uuid
  AND status = 'active'
  AND definition_hash = $5
  AND (
    draft_revision < $2
    OR (draft_revision = $2 AND draft_hash = $4)
  )
RETURNING draft_revision, draft_hash, draft_updated_at;`;

export const findLearningSubmissionSql = `SELECT
  submission.id::text AS submission_id,
  submission.assignment_id::text AS assignment_id,
  submission.attempt_id::text AS attempt_id,
  submission.student_ref::text AS student_ref,
  submission.response_hash,
  submission.completeness,
  submission.grading_status,
  submission.receipt,
  submission.submitted_at,
  run.id::text AS grading_run_id,
  run.result_json,
  version.public_definition,
  learning.part_scores_enabled(assignment.course_code,assignment.id) AS part_scores,
  ARRAY(SELECT r.block_id::text FROM learning.assignment_block_release r
    WHERE r.assignment_id=assignment.id AND r.answers_released_at IS NOT NULL) AS opened_answers,
  assignment.answer_release_override
FROM learning.submission AS submission
JOIN learning.attempt AS attempt ON attempt.id = submission.attempt_id
JOIN learning.form_assignment AS assignment ON assignment.id = attempt.assignment_id
JOIN learning.form_version AS version ON version.id = submission.form_version_id
LEFT JOIN learning.grading_run AS run ON run.submission_id = submission.id
WHERE attempt.attempt_token = $1::uuid AND assignment.status IN ('published','closed');`;

export const insertLearningSubmissionSql = `INSERT INTO learning.submission (
  id,
  attempt_id,
  assignment_id,
  form_version_id,
  student_ref,
  source_revision,
  response_payload,
  response_hash,
  completeness,
  grading_status,
  receipt,
  submitted_at
) VALUES (
  $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 1,
  $6::jsonb, $7, $8, $9, $10::jsonb, $11::timestamptz
)
RETURNING id::text AS submission_id, submitted_at;`;

export const insertLearningResponseItemSql = `INSERT INTO learning.response_item (
  submission_id,
  item_version_id,
  item_family_id,
  position,
  interaction_type,
  pedagogical_type_code,
  skill_codes,
  response_value,
  answer_state
) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7::jsonb, $8::jsonb, $9);`;

export const insertLearningGradingRunSql = `INSERT INTO learning.grading_run (
  submission_id,
  grader_version,
  operation_key,
  idempotency_key,
  status,
  result_json,
  completed_at
) VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb, CASE WHEN $5 = 'complete' THEN now() ELSE NULL END)
RETURNING id::text AS grading_run_id;`;

export const insertLearningGradingResultItemSql = `INSERT INTO learning.grading_result_item (
  grading_run_id,
  item_version_id,
  raw_answer,
  normalized_answer,
  expected_answer,
  answer_state,
  verdict,
  score_earned,
  max_score
) VALUES ($1::uuid, $2::uuid, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7, $8, $9);`;

export const fetchAttendanceForUpdateSql = `SELECT status, decided_by_email
FROM learning.attendance_record
WHERE assignment_id = $1::uuid
  AND student_ref = $2::uuid
FOR UPDATE;`;

export const upsertLearningAttendanceSql = `INSERT INTO learning.attendance_record (
  assignment_id,
  student_ref,
  status,
  source_submission_id,
  current_reason,
  decided_at,
  updated_at
) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, now(), now())
ON CONFLICT (assignment_id, student_ref) DO UPDATE SET
  status = EXCLUDED.status,
  source_submission_id = EXCLUDED.source_submission_id,
  current_reason = EXCLUDED.current_reason,
  decided_by_email = NULL,
  decided_at = now(),
  updated_at = now();`;

export const insertLearningAttendanceEventSql = `INSERT INTO learning.attendance_event (
  assignment_id,
  student_ref,
  previous_status,
  new_status,
  source_submission_id,
  reason,
  actor_type,
  operation_key
) VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, $6, 'system', $7);`;

export const insertLearningEvidenceSql = `INSERT INTO learning.evidence_event (
  id,
  source_system,
  source_record_id,
  source_revision,
  entity_key,
  unit_key,
  operation_key,
  idempotency_key,
  organization_key,
  course_code,
  erp_course_class_id,
  session_number,
  student_ref,
  form_version_id,
  assignment_id,
  submission_id,
  visibility,
  payload,
  content_hash,
  renderer_version,
  markdown,
  occurred_at,
  ingested_at
) VALUES (
  $1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::bigint, $12,
  $13::uuid, $14::uuid, $15::uuid, $16::uuid, $17, $18::jsonb, $19, $20, $21,
  $22::timestamptz, $23::timestamptz
);`;

export const insertLearningOutboxSql = `INSERT INTO learning.outbox_job (
  job_type,
  entity_key,
  unit_key,
  operation_key,
  idempotency_key,
  payload
) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
ON CONFLICT (idempotency_key) DO NOTHING;`;

export const completeLearningAttemptSql = `UPDATE learning.attempt
SET status = 'submitted', submitted_at = $2::timestamptz, updated_at = now()
WHERE id = $1::uuid
  AND status = 'active';`;

// Ghi toàn bộ critical path của một lần nộp trong một câu SQL. API truyền hai mảng
// JSON đã kiểm identity; PostgreSQL bung mảng theo lô thay vì nhận một INSERT cho mỗi câu.
export const finalizeLearningSubmissionSql = `WITH
previous_attendance AS (
  SELECT status
  FROM learning.attendance_record
  WHERE assignment_id = $3::uuid
    AND student_ref = $5::uuid
  FOR UPDATE
),
saved_submission AS (
  INSERT INTO learning.submission (
    id, attempt_id, assignment_id, form_version_id, student_ref, source_revision,
    response_payload, response_hash, completeness, grading_status, receipt, submitted_at
  ) VALUES (
    $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 1,
    $6::jsonb, $7, $8, $9, $10::jsonb, $11::timestamptz
  )
  RETURNING id
),
saved_response_items AS (
  INSERT INTO learning.response_item (
    submission_id, item_version_id, item_family_id, position, interaction_type,
    pedagogical_type_code, skill_codes, response_value, answer_state
  )
  SELECT
    saved_submission.id,
    item.item_version_id,
    item.item_family_id,
    item.position,
    item.interaction_type,
    item.pedagogical_type_code,
    item.skill_codes,
    item.response_value,
    item.answer_state
  FROM saved_submission
  CROSS JOIN jsonb_to_recordset($12::jsonb) AS item(
    item_version_id uuid,
    item_family_id uuid,
    position integer,
    interaction_type text,
    pedagogical_type_code text,
    skill_codes jsonb,
    response_value jsonb,
    answer_state text
  )
  RETURNING item_version_id
),
saved_grading_run AS (
  INSERT INTO learning.grading_run (
    submission_id, grader_version, operation_key, idempotency_key, status,
    result_json, completed_at
  )
  SELECT
    saved_submission.id, $13, $14, $15, $9, $16::jsonb,
    CASE WHEN $9 = 'complete' THEN now() ELSE NULL END
  FROM saved_submission
  RETURNING id
),
saved_grading_items AS (
  INSERT INTO learning.grading_result_item (
    grading_run_id, item_version_id, raw_answer, normalized_answer, expected_answer,
    answer_state, verdict, score_earned, max_score
  )
  SELECT
    saved_grading_run.id,
    item.item_version_id,
    item.raw_answer,
    item.normalized_answer,
    item.expected_answer,
    item.answer_state,
    item.verdict,
    item.score_earned,
    item.max_score
  FROM saved_grading_run
  CROSS JOIN jsonb_to_recordset($17::jsonb) AS item(
    item_version_id uuid,
    raw_answer jsonb,
    normalized_answer jsonb,
    expected_answer jsonb,
    answer_state text,
    verdict text,
    score_earned numeric,
    max_score numeric
  )
  RETURNING item_version_id
),
saved_attendance AS (
  INSERT INTO learning.attendance_record (
    assignment_id, student_ref, status, source_submission_id, current_reason,
    decided_at, updated_at
  )
  SELECT $3::uuid, $5::uuid, $18, saved_submission.id, $19, now(), now()
  FROM saved_submission
  WHERE $18 IS DISTINCT FROM 'makeup_exempt'
  ON CONFLICT (assignment_id, student_ref) DO UPDATE SET
    status = EXCLUDED.status,
    source_submission_id = EXCLUDED.source_submission_id,
    current_reason = EXCLUDED.current_reason,
    decided_by_email = NULL,
    decided_at = now(),
    updated_at = now()
  WHERE learning.attendance_record.status = 'pending_teacher'
    AND learning.attendance_record.decided_by_email IS NULL
  RETURNING assignment_id, student_ref
),
saved_attendance_event AS (
  INSERT INTO learning.attendance_event (
    assignment_id, student_ref, previous_status, new_status, source_submission_id,
    reason, actor_type, operation_key
  )
  SELECT
    saved_attendance.assignment_id,
    saved_attendance.student_ref,
    previous_attendance.status,
    $18,
    saved_submission.id,
    $19,
    'system',
    $20
  FROM saved_attendance
  CROSS JOIN saved_submission
  LEFT JOIN previous_attendance ON true
  RETURNING id
),
saved_evidence AS (
  INSERT INTO learning.evidence_event (
    id, source_system, source_record_id, source_revision, entity_key, unit_key,
    operation_key, idempotency_key, organization_key, course_code,
    erp_course_class_id, session_number, student_ref, form_version_id,
    assignment_id, submission_id, visibility, payload, content_hash,
    renderer_version, markdown, occurred_at, ingested_at
  )
  SELECT
    $21::uuid, $22, $23, $24, $25, $26, $27, $28, $29, $30,
    $31::bigint, $32, $5::uuid, $4::uuid, $3::uuid, saved_submission.id,
    $33, $34::jsonb, $35, $36, $37, $11::timestamptz, $11::timestamptz
  FROM saved_submission
  RETURNING id
),
saved_job AS (
  INSERT INTO learning.outbox_job (
    job_type, entity_key, unit_key, operation_key, idempotency_key, payload
  )
  SELECT 'analyze_submission', $25, $26, $38, $39, $40::jsonb
  FROM saved_evidence
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id
),
saved_attendance_job AS (
  INSERT INTO learning.outbox_job (
    job_type, entity_key, unit_key, operation_key, idempotency_key, payload
  )
  SELECT 'sync_portal_attendance', $25, $41, $42, $43, $44::jsonb
  FROM saved_evidence CROSS JOIN saved_attendance_event
  WHERE $18 = 'self_confirmed'
    AND NOT (COALESCE($30, '') IN ('DEMO-56', 'DEMO-67') AND $31::bigint = 990000567)
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id
),
completed_attempt AS (
  UPDATE learning.attempt
  SET status = 'submitted', submitted_at = $11::timestamptz, updated_at = now()
  WHERE id = $2::uuid
    AND status = 'active'
  RETURNING id
)
SELECT
  saved_submission.id::text AS submission_id,
  saved_grading_run.id::text AS grading_run_id,
  (SELECT count(*)::int FROM saved_response_items) AS response_item_count,
  (SELECT count(*)::int FROM saved_grading_items) AS grading_item_count,
  EXISTS (SELECT 1 FROM saved_attendance_event) AS attendance_event_saved,
  EXISTS (SELECT 1 FROM saved_evidence) AS evidence_saved,
  EXISTS (SELECT 1 FROM saved_job) AS outbox_saved,
  EXISTS (SELECT 1 FROM saved_attendance_job) AS attendance_outbox_saved,
  EXISTS (SELECT 1 FROM completed_attempt) AS attempt_completed
FROM saved_submission
CROSS JOIN saved_grading_run;`;

export const listLearningTeacherOptionsSql = `WITH allowed_classes AS (
  SELECT
    course.erp_course_class_id::text AS class_id,
    course.erp_class_name_snapshot AS class_name,
    CASE WHEN EXISTS(SELECT 1 FROM mapping.erp_class_membership_snapshot WHERE erp_course_class_id=course.erp_course_class_id)
      THEN (SELECT count(DISTINCT review.erp_student_contact_id)::integer FROM mapping.student_mapping_review AS review
        WHERE review.erp_course_class_id=course.erp_course_class_id AND review.status<>'superseded'
          AND EXISTS(SELECT 1 FROM mapping.erp_class_membership_snapshot AS membership
            WHERE membership.erp_course_class_id=review.erp_course_class_id AND membership.erp_student_contact_id=review.erp_student_contact_id
              AND COALESCE(to_jsonb(membership)->>'source_state','active')='active'
              AND lower(trim(COALESCE(to_jsonb(membership)->>'registration_status',''))) NOT IN ('dropped','on_hold')))
      ELSE NULL END AS student_count,
    grant_snapshot.value->>'class_status_snapshot' AS class_status,
    grant_snapshot.value->>'access_source' AS access_source,
    ($2::boolean OR ${buildLearningClassAccessPredicate({
      reviewerEmailSql:'$1',classIdSql:'course.erp_course_class_id'
    })}) AS can_manage
  FROM mapping.classroom_course_mapping AS course
  LEFT JOIN LATERAL (
    SELECT to_jsonb(access) AS value FROM mapping.reviewer_class_access AS access
    WHERE access.erp_course_class_id=course.erp_course_class_id AND ($2::boolean OR access.reviewer_email=$1)
    ORDER BY (access.reviewer_email=$1) DESC,(to_jsonb(access)->>'access_source'='portal') DESC,
      to_jsonb(access)->>'source_seen_at' DESC NULLS LAST LIMIT 1
  ) AS grant_snapshot ON true
  WHERE $2::boolean OR course.erp_course_class_id=ANY($3::bigint[])
    OR ${buildLearningClassAccessPredicate({
      reviewerEmailSql: '$1',
      classIdSql: 'course.erp_course_class_id'
    })}
),
assignments AS (
  SELECT
    assignment.id::text AS assignment_id,
    assignment.public_token::text AS public_token,
    assignment.erp_course_class_id::text AS class_id,
    assignment.class_name_snapshot AS class_name,
    assignment.session_number,
    assignment.title,
    assignment.status,
    assignment.created_at,
    allowed_classes.can_manage
  FROM learning.form_assignment AS assignment
  JOIN allowed_classes ON allowed_classes.class_id = assignment.erp_course_class_id::text
  WHERE assignment.status <> 'retired'
    AND assignment.course_code IS DISTINCT FROM 'DEMO-56'
    AND assignment.course_code IS DISTINCT FROM 'DEMO-67'
)
SELECT jsonb_build_object(
  'classes', COALESCE((SELECT jsonb_agg(to_jsonb(allowed_classes) ORDER BY class_name) FROM allowed_classes), '[]'::jsonb),
  'assignments', COALESCE((SELECT jsonb_agg(to_jsonb(assignments) ORDER BY created_at DESC) FROM assignments), '[]'::jsonb)
) AS response;`;

export const listLearningQuestionLibrarySql = `SELECT
  id::text AS id,
  code,
  title,
  prompt,
  interaction_type,
  pedagogical_type_code,
  layout_type,
  grader_type,
  default_config,
  sharing_scope,
  approved_by_email,
  COALESCE((
    SELECT jsonb_agg(skill.skill_code ORDER BY skill.skill_code)
    FROM learning.question_library_skill AS skill
    WHERE skill.question_library_id = learning.question_library.id
  ), '[]'::jsonb) AS skill_codes
FROM learning.question_library
WHERE status = 'active'
  AND sharing_scope = 'center'
  AND approved_by_email IS NOT NULL
ORDER BY code;`;

export const authorizeLearningClassSql = `SELECT
  course.erp_course_class_id::text AS class_id,
  course.erp_class_name_snapshot AS class_name
FROM mapping.classroom_course_mapping AS course
WHERE course.erp_course_class_id = $3::bigint
  AND (
    $2::boolean
    OR ${buildLearningClassAccessPredicate({
      reviewerEmailSql: '$1',
      classIdSql: 'course.erp_course_class_id'
    })}
  );`;

export const fetchLearningLibraryItemsSql = `WITH requested AS (
  SELECT item_id, ordinality
  FROM unnest($1::uuid[]) WITH ORDINALITY AS input(item_id, ordinality)
)
SELECT
  library.id::text AS id,
  library.code,
  library.title,
  library.prompt,
  library.interaction_type,
  library.pedagogical_type_code,
  library.layout_type,
  library.grader_type,
  library.default_config,
  library.sharing_scope,
  COALESCE((
    SELECT jsonb_agg(skill.skill_code ORDER BY skill.skill_code)
    FROM learning.question_library_skill AS skill
    WHERE skill.question_library_id = library.id
  ), '[]'::jsonb) AS skill_codes,
  requested.ordinality::int AS ordinality
FROM requested
JOIN learning.question_library AS library ON library.id = requested.item_id
WHERE library.status = 'active'
  AND library.sharing_scope = 'center'
  AND library.approved_by_email IS NOT NULL
ORDER BY requested.ordinality;`;

export const fetchLearningRosterForClassSql = `WITH active_students AS (
  SELECT DISTINCT ON (review.erp_student_contact_id)
    review.public_id AS student_ref,
    review.erp_student_contact_id,
    review.erp_student_name_snapshot AS student_name
  FROM mapping.student_mapping_review AS review
  WHERE review.erp_course_class_id = $1::bigint
    AND review.status <> 'superseded'
  ORDER BY review.erp_student_contact_id, review.updated_at DESC NULLS LAST, review.id DESC
),
numbered AS (
  SELECT
    active_students.*,
    count(*) OVER (PARTITION BY lower(trim(student_name))) AS same_name_count,
    row_number() OVER (PARTITION BY lower(trim(student_name)) ORDER BY student_ref) AS same_name_number
  FROM active_students
)
SELECT
  student_ref::text AS student_ref,
  erp_student_contact_id::text AS student_id,
  student_name,
  CASE
    WHEN same_name_count > 1 THEN 'Học viên ' || same_name_number::text
    ELSE ''
  END AS display_discriminator
FROM numbered
ORDER BY student_name, student_ref;`;

export const insertLearningFormTemplateSql = `INSERT INTO learning.form_template (
  title, kind, created_by_email
) VALUES ($1, 'reflection', $2)
RETURNING id::text AS template_id;`;

export const insertLearningQuizFormTemplateSql = `INSERT INTO learning.form_template (
  title, kind, created_by_email
) VALUES ($1, 'quiz', $2)
RETURNING id::text AS template_id;`;

export const insertLearningFormVersionSql = `INSERT INTO learning.form_version (
  id,
  template_id,
  version,
  schema_version,
  public_definition,
  definition_hash,
  status,
  created_by_email,
  approved_by_email,
  published_at
) VALUES ($1::uuid, $2::uuid, 1, 'FormDefinitionV1', $3::jsonb, $4, 'published', $5, $5, now());`;

export const insertLearningFormGradingKeySql = `INSERT INTO learning.form_grading_key (
  form_version_id,
  schema_version,
  grader_version,
  private_definition,
  content_hash
) VALUES ($1::uuid, 'FormGradingKeyV1', 1, $2::jsonb, $3);`;

export const insertLearningAssignmentSql = `INSERT INTO learning.form_assignment (
  form_version_id,
  course_code,
  erp_course_class_id,
  class_name_snapshot,
  session_number,
  title,
  status,
  opens_at,
  closes_at,
  created_by_email
) VALUES ($1::uuid, $2, $3::bigint, $4, $5, $6, 'published', $7::timestamptz, $8::timestamptz, $9)
RETURNING id::text AS assignment_id, public_token::text AS public_token;`;

export const insertLearningAssignmentRosterSql = `INSERT INTO learning.form_assignment_roster (
  assignment_id,
  student_ref,
  erp_student_contact_id,
  student_name_snapshot,
  display_discriminator
) VALUES ($1::uuid, $2::uuid, $3::bigint, $4, $5);`;

export const insertLearningAssignmentBlockReleaseSql = `INSERT INTO learning.assignment_block_release (
  assignment_id, block_id, checkpoint, status, release_version, updated_by_email, released_at
) VALUES ($1::uuid, $2::uuid, $3, $4, 1, $5, CASE WHEN $4 = 'open' THEN now() ELSE NULL END);`;

export const fetchLearningBlockReleaseSql = `SELECT
  assignment_id::text AS assignment_id,
  block_id::text AS block_id,
  checkpoint,
  status,
  release_version,
  released_at
FROM learning.assignment_block_release
WHERE assignment_id = $1::uuid AND block_id = $2::uuid;`;

export const findLearningCheckpointSubmissionSql = `SELECT
  checkpoint_submission.id::text AS checkpoint_submission_id,
  checkpoint_submission.attempt_id::text AS attempt_id,
  checkpoint_submission.assignment_id::text AS assignment_id,
  checkpoint_submission.student_ref::text AS student_ref,
  checkpoint_submission.block_id::text AS block_id,
  checkpoint_submission.checkpoint,
  checkpoint_submission.checkpoint_revision,
  checkpoint_submission.response_hash,
  checkpoint_submission.completeness,
  checkpoint_submission.missing_item_version_ids,
  checkpoint_submission.response_payload,
  checkpoint_submission.submitted_at
FROM learning.checkpoint_submission
JOIN learning.attempt ON attempt.id = checkpoint_submission.attempt_id
WHERE learning.attempt.attempt_token = $1::uuid
  AND checkpoint_submission.block_id = $2::uuid
  AND checkpoint_submission.idempotency_key = $3;`;

export const insertLearningCheckpointSubmissionSql = `INSERT INTO learning.checkpoint_submission (
  id, attempt_id, assignment_id, form_version_id, student_ref, block_id, checkpoint,
  checkpoint_revision, response_payload, response_hash, completeness, missing_item_version_ids,
  operation_key, idempotency_key, submitted_at
) VALUES (
  $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7,
  $8, $9::jsonb, $10, $11, $12::jsonb, $13, $14, $15::timestamptz
)
RETURNING id::text AS checkpoint_submission_id, submitted_at;`;

export const updateLearningBlockReleaseSql = `WITH target AS (
  SELECT assignment.id, release.block_id, release.checkpoint, release.status, release.release_version
  FROM learning.form_assignment AS assignment
  JOIN learning.assignment_block_release AS release ON release.assignment_id = assignment.id
  WHERE assignment.id = $1::uuid
    AND release.block_id = $2::uuid
    AND (
      $6::boolean
      OR ${buildLearningClassAccessPredicate({
        reviewerEmailSql: '$5',
        classIdSql: 'assignment.erp_course_class_id'
      })}
    )
  FOR UPDATE OF release
), replay AS (
  SELECT assignment_id, block_id, checkpoint, new_status AS status, release_version, created_at AS released_at
  FROM learning.assignment_block_release_event
  WHERE idempotency_key = $4
), updated AS (
  UPDATE learning.assignment_block_release AS release
  SET status = $3,
      release_version = target.release_version + 1,
      updated_by_email = $5,
      released_at = CASE WHEN $3 = 'open' THEN now() ELSE release.released_at END,
      updated_at = now()
  FROM target
  WHERE release.assignment_id = target.id
    AND release.block_id = target.block_id
    AND NOT EXISTS (SELECT 1 FROM replay)
  RETURNING release.assignment_id, release.block_id, release.checkpoint, target.status AS previous_status,
            release.status, release.release_version, release.released_at
), event AS (
  INSERT INTO learning.assignment_block_release_event (
    assignment_id, block_id, checkpoint, previous_status, new_status, release_version,
    actor_email, operation_key, idempotency_key
  )
  SELECT assignment_id, block_id, checkpoint, previous_status, status, release_version, $5, $7, $4
  FROM updated
  RETURNING assignment_id, block_id, checkpoint, new_status AS status, release_version, created_at AS released_at
)
SELECT assignment_id::text, block_id::text, checkpoint, status, release_version, released_at FROM event
UNION ALL
SELECT assignment_id::text, block_id::text, checkpoint, status, release_version, released_at FROM replay
LIMIT 1;`;

export const markLearningReportDeliveredSql = `WITH target AS (
  SELECT report.id, report.student_ref
  FROM learning.periodic_report AS report
  JOIN learning.teacher_human_note AS note ON note.report_id = report.id
  JOIN learning.form_assignment AS assignment
    ON assignment.erp_course_class_id = report.erp_course_class_id
    AND assignment.id = $2::uuid
  WHERE report.id = $1::uuid
    AND report.student_ref = $3::uuid
    AND report.status IN ('approved', 'published')
    AND (
      $7::boolean
      OR ${buildLearningClassAccessPredicate({
        reviewerEmailSql: '$6',
        classIdSql: 'assignment.erp_course_class_id'
      })}
    )
), published AS (
  UPDATE learning.periodic_report AS report
  SET status = 'published',
      published_at = COALESCE(report.published_at, now()),
      updated_at = now()
  FROM target
  WHERE report.id = target.id
  RETURNING report.id, report.student_ref
), inserted AS (
  INSERT INTO learning.report_delivery (
    report_id, student_ref, channel, status, operation_key, idempotency_key,
    sent_by_email, attempted_at, sent_at
  )
  SELECT id, student_ref, 'manual', 'sent', $5, $4, $6, now(), now() FROM published
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING report_id, student_ref, channel, status, sent_by_email, sent_at
)
SELECT report_id::text, student_ref::text, channel, status, sent_by_email, sent_at FROM inserted
UNION ALL
SELECT report_id::text, student_ref::text, channel, status, sent_by_email, sent_at
FROM learning.report_delivery WHERE idempotency_key = $4
LIMIT 1;`;

export const upsertLearningTeacherHumanNoteSql = `WITH target AS (
  SELECT report.id
  FROM learning.periodic_report AS report
  JOIN learning.form_assignment AS assignment
    ON assignment.erp_course_class_id = report.erp_course_class_id
    AND assignment.id = $2::uuid
  WHERE report.id = $1::uuid
    AND report.student_ref = $3::uuid
    AND report.status IN ('ready_for_review', 'approved', 'published')
    AND (
      $6::boolean
      OR ${buildLearningClassAccessPredicate({
        reviewerEmailSql: '$5',
        classIdSql: 'assignment.erp_course_class_id'
      })}
    )
), saved AS (
  INSERT INTO learning.teacher_human_note (report_id, teacher_email, note_text, updated_at)
  SELECT id, $5, $4, now() FROM target
  ON CONFLICT (report_id) DO UPDATE SET
    teacher_email = EXCLUDED.teacher_email,
    note_text = EXCLUDED.note_text,
    updated_at = now()
  RETURNING report_id, teacher_email, note_text, updated_at
), approved AS (
  UPDATE learning.periodic_report AS report
  SET status = CASE WHEN report.status = 'published' THEN 'published' ELSE 'approved' END,
      approved_by_email = $5,
      approved_at = now(),
      updated_at = now()
  FROM saved
  WHERE report.id = saved.report_id
  RETURNING report.id
)
SELECT saved.report_id::text, saved.teacher_email, saved.note_text, saved.updated_at
FROM saved JOIN approved ON approved.id = saved.report_id;`;

export const authorizeLearningProgressLinkTargetSql = `SELECT
  assignment.erp_course_class_id::text AS class_id,
  assignment.class_name_snapshot AS class_name,
  roster.student_ref::text AS student_ref,
  roster.student_name_snapshot AS student_name
FROM learning.form_assignment AS assignment
JOIN learning.form_assignment_roster AS roster
  ON roster.assignment_id = assignment.id
  AND roster.student_ref = $2::uuid
WHERE assignment.id = $1::uuid
  AND (
    $4::boolean
    OR ${buildLearningClassAccessPredicate({
      reviewerEmailSql: '$3',
      classIdSql: 'assignment.erp_course_class_id'
    })}
  );`;

export const findLearningProgressAccessByOperationSql = `SELECT
  id::text,
  erp_course_class_id::text AS class_id,
  student_ref::text,
  token_hash,
  status,
  expires_at,
  operation_key
FROM learning.student_progress_access
WHERE operation_key = $1;`;

export const revokeLearningProgressAccessSql = `UPDATE learning.student_progress_access
  SET status = 'revoked', revoked_at = now(), updated_at = now()
  WHERE erp_course_class_id = $1::bigint
    AND student_ref = $2::uuid
    AND status = 'active';`;

export const rotateLearningProgressAccessSql = `INSERT INTO learning.student_progress_access (
    id, erp_course_class_id, student_ref, token_hash, status, expires_at,
    created_by_email, operation_key, idempotency_key
  ) VALUES (
    $1::uuid, $2::bigint, $3::uuid, $4, 'active', $5::timestamptz,
    $6, $7, $8
  )
  RETURNING
  id::text,
  erp_course_class_id::text AS class_id,
  student_ref::text,
  status,
  expires_at,
  created_at;`;

export const authorizeLearningSessionFeedbackTargetSql = `SELECT
  assignment.id::text AS assignment_id,
  roster.student_ref::text AS student_ref
FROM learning.form_assignment AS assignment
JOIN learning.form_assignment_roster AS roster
  ON roster.assignment_id = assignment.id
  AND roster.student_ref = $2::uuid
WHERE assignment.id = $1::uuid
  AND (
    $4::boolean
    OR ${buildLearningClassAccessPredicate({
      reviewerEmailSql: '$3',
      classIdSql: 'assignment.erp_course_class_id'
    })}
  )
FOR UPDATE OF assignment;`;

export const findLearningSessionFeedbackByOperationSql = `SELECT
  id::text, assignment_id::text, student_ref::text, skill_code,
  revision, note_text, sent_by_email, sent_at, operation_id::text
FROM learning.teacher_session_feedback
WHERE operation_id = $1::uuid;`;

export const fetchLatestLearningSessionFeedbackSql = `SELECT
  id::text, assignment_id::text, student_ref::text, skill_code,
  revision, note_text, sent_by_email, sent_at, operation_id::text
FROM learning.teacher_session_feedback
WHERE assignment_id = $1::uuid AND student_ref = $2::uuid AND skill_code = 'speaking'
ORDER BY revision DESC LIMIT 1;`;

export const insertLearningSessionFeedbackSql = `INSERT INTO learning.teacher_session_feedback (
  id, assignment_id, student_ref, skill_code, revision, note_text, sent_by_email, operation_id
) VALUES ($1::uuid, $2::uuid, $3::uuid, 'speaking', $4, $5, $6, $7::uuid)
RETURNING id::text, assignment_id::text, student_ref::text, skill_code,
  revision, note_text, sent_by_email, sent_at, operation_id::text;`;

export const authorizeLearningJourneyPlanAssignmentSql = `SELECT
  assignment.erp_course_class_id::text AS class_id,
  assignment.class_name_snapshot AS class_name,
  (SELECT COALESCE(jsonb_agg(DISTINCT candidate.session_number), '[]'::jsonb)
    FROM learning.form_assignment AS candidate
    WHERE candidate.erp_course_class_id = assignment.erp_course_class_id
      AND candidate.status IN ('published', 'closed')) AS assignment_session_numbers,
  GREATEST(
    COALESCE((SELECT max(candidate.session_number) FROM learning.form_assignment AS candidate
      WHERE candidate.erp_course_class_id = assignment.erp_course_class_id
        AND candidate.status IN ('published', 'closed')), 0),
    COALESCE((SELECT max(event.session_number) FROM learning.evidence_event AS event
      WHERE event.erp_course_class_id = assignment.erp_course_class_id
        AND (event.visibility = 'student_visible'
          OR event.source_system IN ('term_test', 'mini_test'))), 0),
    COALESCE((SELECT max(report.to_session_number) FROM learning.periodic_report AS report
      WHERE report.erp_course_class_id = assignment.erp_course_class_id
        AND report.status = 'published'), 0)
  ) AS highest_known_session
FROM learning.form_assignment AS assignment
WHERE assignment.id = $1::uuid
  AND ($3::boolean OR ${buildLearningClassAccessPredicate({
    reviewerEmailSql: '$2',
    classIdSql: 'assignment.erp_course_class_id'
  })});`;

export const authorizeLearningJourneyPlanClassSql = `SELECT
  course.erp_course_class_id::text AS class_id, course.erp_class_name_snapshot AS class_name,
  (SELECT COALESCE(jsonb_agg(DISTINCT a.session_number), '[]'::jsonb)
    FROM learning.form_assignment AS a WHERE a.erp_course_class_id=course.erp_course_class_id
    AND a.status IN ('published','closed')) AS assignment_session_numbers,
  GREATEST(COALESCE((SELECT max(a.session_number) FROM learning.form_assignment AS a
    WHERE a.erp_course_class_id=course.erp_course_class_id AND a.status IN ('published','closed')),0),
    COALESCE((SELECT max(e.session_number) FROM learning.evidence_event AS e
    WHERE e.erp_course_class_id=course.erp_course_class_id AND (e.visibility='student_visible'
      OR e.source_system IN ('term_test','mini_test'))),0),
    COALESCE((SELECT max(p.to_session_number) FROM learning.periodic_report AS p
    WHERE p.erp_course_class_id=course.erp_course_class_id AND p.status='published'),0)) AS highest_known_session
FROM mapping.classroom_course_mapping AS course WHERE course.erp_course_class_id=$1::bigint
  AND ($3::boolean OR ${buildLearningClassAccessPredicate({reviewerEmailSql:'$2',classIdSql:'course.erp_course_class_id'})});`;

export const fetchLearningJourneyPlanSql = `SELECT
  erp_course_class_id::text AS class_id,
  total_sessions, test_session_numbers, test_sources, session_dates, revision, confirmed_by_email, confirmed_at
FROM learning.class_journey_plan
WHERE erp_course_class_id = $1::bigint;`;

export const saveLearningJourneyPlanSql = `INSERT INTO learning.class_journey_plan (
  erp_course_class_id, total_sessions, test_session_numbers, test_sources, session_dates, revision,
  confirmed_by_email, confirmed_at
) VALUES ($1::bigint, $2, $3::integer[], $7::jsonb, $6::jsonb, 1, $5, now())
ON CONFLICT (erp_course_class_id) DO UPDATE SET
  total_sessions = EXCLUDED.total_sessions,
  test_session_numbers = EXCLUDED.test_session_numbers,
  test_sources = EXCLUDED.test_sources,
  session_dates = EXCLUDED.session_dates,
  revision = learning.class_journey_plan.revision + 1,
  confirmed_by_email = EXCLUDED.confirmed_by_email,
  confirmed_at = now()
WHERE learning.class_journey_plan.revision = $4
RETURNING erp_course_class_id::text AS class_id, total_sessions,
  test_session_numbers, test_sources, session_dates, revision, confirmed_by_email, confirmed_at;`;

const studentJourneyAccessSql = `WITH access AS (
  SELECT erp_course_class_id, student_ref, expires_at
  FROM learning.student_progress_access
  WHERE token_hash = $1
    AND status = 'active'
    AND (expires_at IS NULL OR expires_at > now())
  UNION ALL
  SELECT assignment.erp_course_class_id, roster.student_ref, NULL::timestamptz AS expires_at
  FROM learning.form_assignment AS assignment
  JOIN learning.form_assignment_roster AS roster ON roster.assignment_id = assignment.id
  WHERE assignment.public_token = $2::uuid
    AND roster.student_ref = $3::uuid
    AND assignment.status IN ('published', 'closed')
)`;

// Resolve the same current worksheet and identity as the journey. No response payload or answer key.
export const fetchLearningSubmissionStatusSql=`${studentJourneyAccessSql}
SELECT chosen.id::text AS assignment_id, access.erp_course_class_id::text AS class_id,
  access.student_ref::text AS student_ref,chosen.session_number,
  (st.submission_id IS NOT NULL OR st.completeness IN ('complete','incomplete')) IS TRUE AS submitted,
  EXISTS(SELECT 1 FROM learning.attempt a WHERE a.assignment_id=chosen.id
    AND a.student_ref=access.student_ref AND a.status='active') AS active
FROM access
JOIN LATERAL (
  SELECT a.id,a.session_number,a.public_token FROM learning.form_assignment a
  JOIN learning.form_assignment_roster ro ON ro.assignment_id=a.id AND ro.student_ref=access.student_ref
  WHERE a.erp_course_class_id=access.erp_course_class_id AND a.session_number=$4
    AND a.status IN ('published','closed') ORDER BY a.created_at DESC,a.id DESC LIMIT 1
) chosen ON true
LEFT JOIN learning.assignment_student_status st ON st.assignment_id=chosen.id AND st.student_ref=access.student_ref
WHERE chosen.public_token=$2::uuid;`;

export const fetchStudentPortalCalendarClassSql = `${studentJourneyAccessSql}
SELECT access.erp_course_class_id::text AS class_id,access.student_ref::text AS student_ref FROM access
WHERE EXISTS (SELECT 1 FROM mapping.student_mapping_review person WHERE
  person.public_id=access.student_ref AND person.erp_course_class_id=access.erp_course_class_id)
OR EXISTS (SELECT 1 FROM learning.form_assignment assignment
  JOIN learning.form_assignment_roster roster ON roster.assignment_id=assignment.id
  WHERE assignment.erp_course_class_id=access.erp_course_class_id AND roster.student_ref=access.student_ref)`;

export const fetchStudentCourseJourneySql = `${studentJourneyAccessSql}, identity_snapshot AS (
  SELECT
    access.erp_course_class_id,
    access.student_ref,
    access.expires_at,
    COALESCE(roster.student_name_snapshot,person.erp_student_name_snapshot) AS student_name,
    COALESCE(assignment.class_name_snapshot,classroom.erp_class_name_snapshot) AS class_name
  FROM access
  LEFT JOIN LATERAL (
    SELECT candidate.*
    FROM learning.form_assignment AS candidate
    JOIN learning.form_assignment_roster AS candidate_roster
      ON candidate_roster.assignment_id = candidate.id
      AND candidate_roster.student_ref = access.student_ref
    WHERE candidate.erp_course_class_id = access.erp_course_class_id
    ORDER BY candidate.session_number DESC, candidate.created_at DESC
    LIMIT 1
  ) AS assignment ON true
  LEFT JOIN learning.form_assignment_roster AS roster
    ON roster.assignment_id = assignment.id
    AND roster.student_ref = access.student_ref
  LEFT JOIN mapping.student_mapping_review AS person ON person.public_id=access.student_ref
    AND person.erp_course_class_id=access.erp_course_class_id
  LEFT JOIN mapping.classroom_course_mapping AS classroom ON classroom.erp_course_class_id=access.erp_course_class_id
  WHERE roster.student_ref IS NOT NULL OR person.public_id IS NOT NULL
), session_numbers AS (
  SELECT generate_series(1, GREATEST(
    COALESCE((SELECT max(a.session_number) FROM learning.form_assignment AS a
      WHERE a.erp_course_class_id = access.erp_course_class_id
        AND a.status IN ('published', 'closed')), 0),
    COALESCE((SELECT max(e.session_number) FROM learning.evidence_event AS e
      WHERE e.erp_course_class_id = access.erp_course_class_id
        AND e.student_ref = access.student_ref
        AND (e.visibility = 'student_visible' OR e.source_system IN ('term_test', 'mini_test'))), 0),
    COALESCE((SELECT max(r.to_session_number) FROM learning.periodic_report AS r
      WHERE r.erp_course_class_id = access.erp_course_class_id
        AND r.student_ref = access.student_ref AND r.status = 'published'), 0),
    COALESCE(plan.total_sessions, 0)
  )) AS session_number
  FROM access
  LEFT JOIN learning.class_journey_plan AS plan
    ON plan.erp_course_class_id = access.erp_course_class_id
), session_rows AS (
  SELECT
    assignment.id,
    assignment.public_token,
    session_numbers.session_number,
    COALESCE(test_event.title,
      CASE WHEN session_numbers.session_number = ANY(plan.test_session_numbers)
        THEN 'Buổi Test' END,
      assignment.title, 'Buổi ' || session_numbers.session_number::text) AS title,
    CASE WHEN test_event.title IS NOT NULL
      OR session_numbers.session_number = ANY(plan.test_session_numbers)
      THEN 'test' ELSE 'lesson' END AS session_kind,
    assignment.status AS assignment_status,
    first_release.status AS first_block_status,
    CASE WHEN assignment.id IS NULL THEN NULL ELSE jsonb_build_object(
      'status',assignment.status,'opens_at',assignment.opens_at,'closes_at',assignment.closes_at,
      'extension_closes_at',assignment.extension_closes_at,'auto_submission_threshold_at',assignment.auto_submission_threshold_at,
      'auto_submission_closes_at',assignment.auto_submission_closes_at,'server_now',clock_timestamp(),
      'complete_students',(SELECT count(DISTINCT completed.student_ref) FROM learning.submission AS completed
        WHERE completed.assignment_id=assignment.id AND completed.completeness='complete')
    ) END AS submission_window_source,
    (SELECT date_item->>'date' FROM jsonb_array_elements(COALESCE(plan.session_dates, '[]'::jsonb)) AS date_item
      WHERE (date_item->>'sessionNumber')::integer = session_numbers.session_number
      LIMIT 1) AS session_date,
    CASE WHEN assignment.id IS NOT NULL THEN 'progress_log'
      WHEN test_event.title IS NOT NULL THEN 'test_evidence'
      WHEN plan.erp_course_class_id IS NOT NULL THEN 'confirmed_plan'
      ELSE 'inferred_gap' END AS data_origin,
    student_status.submission_id AS skill_submission_id,assigned_version.definition_hash AS skill_definition_hash,
    learning.part_scores_enabled(assignment.course_code,assignment.id) AND EXISTS (SELECT 1 FROM learning.checkpoint_submission c
      JOIN learning.attempt t ON t.id=c.attempt_id AND t.status='active'
      WHERE c.assignment_id=assignment.id AND c.student_ref=access.student_ref
        AND c.form_version_id=assignment.form_version_id AND t.student_ref=c.student_ref
        AND t.assignment_id=c.assignment_id AND t.form_version_id=c.form_version_id) AS has_parts,
    student_status.attempt_status,
    student_status.completeness,
    student_status.grading_status,
    (SELECT jsonb_build_object(
      'correct',count(*) FILTER(WHERE item.verdict='correct' AND item.max_score>0),
      'incorrect',count(*) FILTER(WHERE item.verdict='incorrect' AND item.max_score>0),
      'graded',count(*) FILTER(WHERE item.verdict IN ('correct','incorrect') AND item.max_score>0))
      FROM learning.grading_result_item AS item
      WHERE item.grading_run_id=(SELECT run.id FROM learning.grading_run AS run
        WHERE run.submission_id=student_status.submission_id AND run.status='complete'
        ORDER BY run.completed_at DESC NULLS LAST,run.created_at DESC,run.id DESC LIMIT 1)) AS quiz_summary,
    student_status.submitted_at,
    student_status.attendance_status,
    CASE WHEN portal_job.status IS NULL THEN NULL ELSE jsonb_build_object(
      'status', portal_job.status, 'updatedAt', portal_job.updated_at,
      'targetSessionId', portal_job.target_session_id::text,
      'portalStatus', portal_job.portal_status, 'readbackAt', portal_job.readback_at,
      'reviewReason', portal_job.review_reason
    ) END AS portal_sync,
    COALESCE(evidence.evidence_count, 0) AS evidence_count,
    COALESCE(evidence.source_systems, '[]'::jsonb) AS evidence_sources,
    CASE WHEN after_report.id IS NULL THEN NULL ELSE jsonb_build_object(
      'reportId', after_report.id::text,
      'fromSessionNumber', after_report.from_session_number,
      'toSessionNumber', after_report.to_session_number,
      'systemOutput', after_report.system_output,
      'systemMarkdown', after_report.system_markdown,
      'humanNote', after_report.note_text,
      'publishedAt', after_report.published_at
    ) END AS after_session_report,
    CASE WHEN speaking_feedback.id IS NULL THEN NULL ELSE jsonb_build_object(
      'revision', speaking_feedback.revision,
      'noteText', speaking_feedback.note_text,
      'sentAt', speaking_feedback.sent_at
    ) END AS teacher_session_feedback
  FROM access
  JOIN session_numbers ON true
  LEFT JOIN learning.class_journey_plan AS plan
    ON plan.erp_course_class_id = access.erp_course_class_id
  LEFT JOIN LATERAL (
    SELECT candidate.*
    FROM learning.form_assignment AS candidate
    JOIN learning.form_assignment_roster AS candidate_roster
      ON candidate_roster.assignment_id = candidate.id
      AND candidate_roster.student_ref = access.student_ref
    WHERE candidate.erp_course_class_id = access.erp_course_class_id
      AND candidate.session_number = session_numbers.session_number
      AND candidate.status IN ('published', 'closed')
    ORDER BY candidate.created_at DESC, candidate.id DESC
    LIMIT 1
  ) AS assignment ON true
  LEFT JOIN learning.form_version AS assigned_version ON assigned_version.id = assignment.form_version_id
  LEFT JOIN learning.assignment_block_release AS first_release
    ON first_release.assignment_id = assignment.id
    AND first_release.block_id = (assigned_version.public_definition #>> '{blocks,0,blockId}')::uuid
  LEFT JOIN LATERAL (
    SELECT CASE event.source_system WHEN 'mini_test' THEN 'Mini Test' ELSE 'Term Test' END AS title
    FROM learning.evidence_event AS event
    WHERE event.erp_course_class_id = access.erp_course_class_id
      AND event.student_ref = access.student_ref
      AND event.session_number = session_numbers.session_number
      AND event.source_system IN ('term_test', 'mini_test')
    ORDER BY event.occurred_at DESC, event.id DESC
    LIMIT 1
  ) AS test_event ON true
  LEFT JOIN learning.assignment_student_status AS student_status
    ON student_status.assignment_id = assignment.id
    AND student_status.student_ref = access.student_ref
  LEFT JOIN LATERAL (
    SELECT job.status, job.updated_at, operation.target_session_id,
      COALESCE(operation.status, job.result_json->>'portalStatus') AS portal_status,
      job.result_json->>'reviewReason' AS review_reason, operation.readback_at
    FROM learning.outbox_job AS job
    LEFT JOIN learning.portal_attendance_operation AS operation ON operation.operation_key = job.operation_key
    WHERE job.job_type = 'sync_portal_attendance'
      AND job.entity_key = 'student:' || access.student_ref::text
      AND job.unit_key = 'portal-attendance:' || assignment.id::text
        || ':session:' || session_numbers.session_number::text
    ORDER BY job.created_at DESC, job.id DESC
    LIMIT 1
  ) AS portal_job ON true
  LEFT JOIN LATERAL (
    SELECT
      count(*)::integer AS evidence_count,
      jsonb_agg(DISTINCT event.source_system) AS source_systems
    FROM learning.evidence_event AS event
    WHERE event.erp_course_class_id = access.erp_course_class_id
      AND event.student_ref = access.student_ref
      AND event.session_number = session_numbers.session_number
      AND (event.assignment_id IS NULL OR event.assignment_id = assignment.id)
      AND event.visibility = 'student_visible'
  ) AS evidence ON true
  LEFT JOIN LATERAL (
    SELECT report.*, note.note_text
    FROM learning.periodic_report AS report
    LEFT JOIN learning.teacher_human_note AS note ON note.report_id = report.id
    WHERE report.erp_course_class_id = access.erp_course_class_id
      AND report.student_ref = access.student_ref
      AND report.report_kind = 'after_session'
      AND report.assignment_id = assignment.id
      AND report.status = 'published'
    ORDER BY report.published_at DESC, report.id DESC
    LIMIT 1
  ) AS after_report ON true
  LEFT JOIN LATERAL (
    SELECT feedback.id, feedback.revision, feedback.note_text, feedback.sent_at
    FROM learning.teacher_session_feedback AS feedback
    WHERE feedback.assignment_id = assignment.id
      AND feedback.student_ref = access.student_ref
      AND feedback.skill_code = 'speaking'
    ORDER BY feedback.revision DESC LIMIT 1
  ) AS speaking_feedback ON true
), sessions AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'assignmentId', id::text,
    'publicToken', public_token::text,
    'sessionNumber', session_number,
    'sessionDate', session_date,
    'sessionKind', session_kind,
    'title', title,
    'assignmentStatus', assignment_status,
    'firstBlockStatus', first_block_status,
    'submissionWindowSource',submission_window_source,
    'dataOrigin', data_origin,
    'hasSubmittedParts',has_parts,
    'attemptStatus', attempt_status,
    'completeness', completeness,
    'gradingStatus', grading_status,
    'quizSummary', quiz_summary,
    'submittedAt', submitted_at,
    'attendanceStatus', attendance_status,
    'portalSync', portal_sync,
    'evidenceCount', evidence_count,
    'evidenceSources', evidence_sources,
    'afterSessionReport', after_session_report,
    'teacherSessionFeedback', teacher_session_feedback
  ) ORDER BY session_number, id), '[]'::jsonb) AS items,
    jsonb_agg(jsonb_build_array(session_number,id,skill_submission_id,skill_definition_hash) ORDER BY session_number,id)
      FILTER (WHERE skill_submission_id IS NOT NULL) AS skills_source
  FROM session_rows
), reports AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'reportId', report.id::text,
    'reportKind', report.report_kind,
    'fromSessionNumber', report.from_session_number,
    'toSessionNumber', report.to_session_number,
    'systemOutput', report.system_output,
    'systemMarkdown', report.system_markdown,
    'humanNote', note.note_text,
    'publishedAt', report.published_at
  ) ORDER BY report.to_session_number, report.published_at, report.id), '[]'::jsonb) AS items
  FROM access
  JOIN learning.periodic_report AS report
    ON report.erp_course_class_id = access.erp_course_class_id
    AND report.student_ref = access.student_ref
    AND report.report_kind = 'periodic'
    AND report.status = 'published'
  LEFT JOIN learning.teacher_human_note AS note ON note.report_id = report.id
)
SELECT
  identity_snapshot.student_ref::text AS student_ref,
  identity_snapshot.student_name,
  identity_snapshot.erp_course_class_id::text AS class_id,
  identity_snapshot.class_name,
  identity_snapshot.expires_at,
  plan.total_sessions AS planned_sessions,
  plan.test_sources AS test_sources,
  sessions.items AS sessions,sessions.skills_source,
  reports.items AS reports
FROM identity_snapshot
LEFT JOIN learning.class_journey_plan AS plan
  ON plan.erp_course_class_id = identity_snapshot.erp_course_class_id
CROSS JOIN sessions
CROSS JOIN reports;`;

// Read the board marker in the same snapshot as the roster, never from a later query.
export const fetchLearningTeacherDashboardSql = `SELECT
  assignment.id::text AS assignment_id,
  (SELECT live.revision::text FROM learning.assignment_live_revision AS live
    WHERE live.assignment_id=assignment.id) AS board_revision,
  assignment.title,
  assignment.session_number,
  assignment.class_name_snapshot AS class_name,
  assignment.public_token::text AS public_token,
  assignment.status,
  assignment.form_version_id::text AS form_version_id,
  (SELECT version.public_definition FROM learning.form_version AS version
    WHERE version.id = assignment.form_version_id) AS public_definition,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'blockId', release.block_id::text,
      'checkpoint', release.checkpoint,
      'status', release.status,
      'releaseVersion', release.release_version,
      'partScores', learning.part_scores_enabled(assignment.course_code,assignment.id), 'answersReleased', release.answers_released_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM learning.form_version av WHERE av.id=assignment.form_version_id
          AND (av.public_definition->>'answerPolicyVersion') IS NULL AND (assignment.answer_release_override='immediate' OR av.public_definition->>'answerReleasePolicy'='immediate')),
      'releasedAt', release.released_at
    ) ORDER BY release.checkpoint)
    FROM learning.assignment_block_release AS release
    WHERE release.assignment_id = assignment.id
  ), '[]'::jsonb) AS block_releases,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'insightId', insight.id::text,
      'category', insight.category,
      'skillCode', insight.skill_code,
      'title', insight.title,
      'summary', insight.summary,
      'affectedCount', jsonb_array_length(insight.affected_student_refs),
      'status', insight.status
    ) ORDER BY insight.category, insight.title)
    FROM learning.class_session_insight AS insight
    WHERE insight.assignment_id = assignment.id
      AND insight.status IN ('ready_for_review', 'approved')
  ), '[]'::jsonb) AS class_insights,
  COALESCE(jsonb_agg(
    jsonb_build_object(
      'studentRef', status.student_ref::text,
      'name', status.student_name_snapshot,
      'discriminator', status.display_discriminator,
      'attemptStatus', status.attempt_status,
      'submissionId', status.submission_id::text,
      'completeness', status.completeness,
      'gradingStatus', status.grading_status,
      'submittedAt', status.submitted_at,
      'attendanceStatus', status.attendance_status,
      'attendanceReason', status.attendance_reason,
      'decidedBy', status.decided_by_email,
      'portalSync', (
        SELECT jsonb_build_object(
          'status', job.status,
          'updatedAt', job.updated_at,
          'lastErrorCode', job.last_error_code,
          'targetSessionId', operation.target_session_id::text,
          'portalStatus', CASE WHEN job.result_json->>'reviewReason' LIKE 'teacher_decision%'
            THEN job.result_json->>'portalStatus' ELSE COALESCE(operation.status, job.result_json->>'portalStatus') END,
          'reviewReason', job.result_json->>'reviewReason',
          'readbackAt', operation.readback_at,
          'bindingRevision', operation.binding_revision,
          'reviewRequired', binding.review_required
        )
        FROM learning.outbox_job AS job
        LEFT JOIN learning.portal_attendance_operation AS operation ON operation.operation_key = job.operation_key
        LEFT JOIN learning.portal_attendance_binding AS binding ON binding.assignment_id = assignment.id
        WHERE job.job_type = 'sync_portal_attendance'
          AND job.entity_key = 'student:' || status.student_ref::text
          AND job.unit_key = 'portal-attendance:' || assignment.id::text || ':session:' || assignment.session_number::text
        ORDER BY job.created_at DESC, job.id DESC
        LIMIT 1
      ),
      'checkpoints', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'blockId', checkpoint.block_id::text,
          'checkpoint', checkpoint.checkpoint,
          'completeness', checkpoint.completeness,
          'submittedAt', checkpoint.submitted_at
        ) ORDER BY checkpoint.checkpoint)
        FROM learning.checkpoint_submission AS checkpoint
        WHERE checkpoint.attempt_id = status.attempt_id
      ), '[]'::jsonb),
      'evidenceCount', COALESCE(evidence.evidence_count, 0),
      'evidenceSources', COALESCE(evidence.source_systems, '[]'::jsonb),
      'teacherSessionFeedback', CASE WHEN speaking_feedback.id IS NULL THEN NULL ELSE jsonb_build_object(
        'revision', speaking_feedback.revision,
        'noteText', speaking_feedback.note_text,
        'sentAt', speaking_feedback.sent_at
      ) END,
      'latestReport', CASE WHEN report.id IS NULL THEN NULL ELSE jsonb_build_object(
        'reportId', report.id::text,
        'status', report.status,
        'fromSessionNumber', report.from_session_number,
        'toSessionNumber', report.to_session_number,
        'systemOutput', report.system_output,
        'systemMarkdown', report.system_markdown,
        'humanNote', report.note_text,
        'delivery', report.delivery
      ) END
    ) ORDER BY status.student_name_snapshot, status.student_ref
  ) FILTER (WHERE status.student_ref IS NOT NULL), '[]'::jsonb) AS students
FROM learning.form_assignment AS assignment
LEFT JOIN learning.assignment_student_status AS status ON status.assignment_id = assignment.id
LEFT JOIN LATERAL (
  SELECT
    count(*)::integer AS evidence_count,
    COALESCE(jsonb_agg(DISTINCT event.source_system), '[]'::jsonb) AS source_systems
  FROM learning.evidence_event AS event
  WHERE event.student_ref = status.student_ref
    AND event.erp_course_class_id = assignment.erp_course_class_id
    AND event.visibility IN ('analysis_allowed', 'student_visible')
) AS evidence ON true
LEFT JOIN LATERAL (
  SELECT periodic.*, note.note_text,
    (SELECT jsonb_build_object(
      'status', delivery.status,
      'channel', delivery.channel,
      'sentAt', delivery.sent_at,
      'sentBy', delivery.sent_by_email
    ) FROM learning.report_delivery AS delivery
      WHERE delivery.report_id = periodic.id
      ORDER BY delivery.updated_at DESC, delivery.id DESC
      LIMIT 1) AS delivery
  FROM learning.periodic_report AS periodic
  LEFT JOIN learning.teacher_human_note AS note ON note.report_id = periodic.id
  WHERE periodic.student_ref = status.student_ref
    AND periodic.erp_course_class_id = assignment.erp_course_class_id
    AND periodic.status IN ('ready_for_review', 'approved', 'published')
  ORDER BY periodic.updated_at DESC, periodic.id DESC
  LIMIT 1
) AS report ON true
LEFT JOIN LATERAL (
  SELECT feedback.id, feedback.revision, feedback.note_text, feedback.sent_at
  FROM learning.teacher_session_feedback AS feedback
  WHERE feedback.assignment_id = assignment.id
    AND feedback.student_ref = status.student_ref
    AND feedback.skill_code = 'speaking'
  ORDER BY feedback.revision DESC LIMIT 1
) AS speaking_feedback ON true
WHERE assignment.id = $1::uuid
  AND (
    $3::boolean
    OR ${buildLearningClassAccessPredicate({
      reviewerEmailSql: '$2',
      classIdSql: 'assignment.erp_course_class_id'
    })}
  )
GROUP BY assignment.id;`;

export const fetchLearningTeacherLiveDraftsSql = `WITH authorized_assignment AS (
  SELECT assignment.id, assignment.form_version_id
  FROM learning.form_assignment AS assignment
  WHERE assignment.id = $1::uuid
    AND (
      $3::boolean
      OR ${buildLearningClassAccessPredicate({
        reviewerEmailSql: '$2',
        classIdSql: 'assignment.erp_course_class_id'
      })}
    )
),
roster_state AS (
  SELECT
    roster.assignment_id,
    roster.student_ref,
    roster.student_name_snapshot,
    roster.display_discriminator,
    attempt.id AS attempt_id,
    attempt.status AS attempt_status,
    attempt.draft_revision,
    attempt.draft_updated_at,
    attempt.draft,
    submission.id AS submission_id,
    submission.response_payload AS final_responses,
    submission.submitted_at,
    grading.result_json AS grading_result
  FROM authorized_assignment AS assignment
  JOIN learning.form_assignment_roster AS roster ON roster.assignment_id = assignment.id
  LEFT JOIN LATERAL (
    SELECT candidate.*
    FROM learning.attempt AS candidate
    WHERE candidate.assignment_id = roster.assignment_id
      AND candidate.student_ref = roster.student_ref
      AND candidate.status <> 'superseded'
    ORDER BY candidate.created_at DESC, candidate.id DESC
    LIMIT 1
  ) AS attempt ON true
  LEFT JOIN learning.submission AS submission ON submission.attempt_id = attempt.id
  LEFT JOIN LATERAL (
    SELECT run.result_json
    FROM learning.grading_run AS run
    WHERE run.submission_id = submission.id
    ORDER BY run.created_at DESC, run.id DESC
    LIMIT 1
  ) AS grading ON true
)
SELECT
  $1::uuid::text AS assignment_id,
  now() AS generated_at,
  COALESCE(jsonb_agg(jsonb_build_object(
    'studentRef', roster_state.student_ref::text,
    'name', roster_state.student_name_snapshot,
    'discriminator', roster_state.display_discriminator,
    'attemptId', roster_state.attempt_id::text,
    'attemptStatus', roster_state.attempt_status,
    'draftRevision', COALESCE(roster_state.draft_revision, 0),
    'draftUpdatedAt', roster_state.draft_updated_at,
    'draftResponses', COALESCE(roster_state.draft, '{}'::jsonb),
    'submissionId', roster_state.submission_id::text,
    'submittedAt', roster_state.submitted_at,
    'finalResponses', COALESCE(roster_state.final_responses, '{}'::jsonb),
    'gradingResult', roster_state.grading_result
  ) ORDER BY roster_state.student_name_snapshot, roster_state.student_ref), '[]'::jsonb) AS students
FROM authorized_assignment
LEFT JOIN roster_state ON roster_state.assignment_id = authorized_assignment.id
GROUP BY authorized_assignment.id;`;

// Cùng hợp đồng và guard của bản đầy đủ; lọc ngay từ roster để chỉ đọc người vừa đổi.
export const fetchLearningTeacherLiveDraftDeltaSql = fetchLearningTeacherLiveDraftsSql.replace(
  'JOIN learning.form_assignment_roster AS roster ON roster.assignment_id = assignment.id',
  'JOIN learning.form_assignment_roster AS roster ON roster.assignment_id = assignment.id AND roster.student_ref=ANY($4::uuid[])'
);

// Kiểm đúng cùng quyền lớp; không tính lại lịch sử/hành trình chỉ để xác minh một lượt đọc trực tiếp.
export const authorizeLearningLiveAssignmentSql = `SELECT assignment.id,assignment.erp_course_class_id::text AS class_id
FROM learning.form_assignment AS assignment WHERE assignment.id=$1::uuid
AND ($3::boolean OR ${buildLearningClassAccessPredicate({reviewerEmailSql:'$2',classIdSql:'assignment.erp_course_class_id'})});`;

export const overrideLearningAttendanceSql = `WITH target AS (
  SELECT assignment.id, assignment.erp_course_class_id, assignment.session_number,
    roster.student_ref, roster.erp_student_contact_id
  FROM learning.form_assignment AS assignment
  JOIN learning.form_assignment_roster AS roster
    ON roster.assignment_id = assignment.id
    AND roster.student_ref = $2::uuid
  WHERE assignment.id = $1::uuid
    AND (to_jsonb(assignment)->>'makeup_reason') IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM learning.attendance_event
      WHERE operation_key = $7
    )
    AND (
      $6::boolean
      OR ${buildLearningClassAccessPredicate({
        reviewerEmailSql: '$5',
        classIdSql: 'assignment.erp_course_class_id'
      })}
    )
),
previous AS (
  SELECT status
  FROM learning.attendance_record
  WHERE assignment_id = $1::uuid AND student_ref = $2::uuid
),
updated AS (
  INSERT INTO learning.attendance_record (
    assignment_id, student_ref, status, current_reason, decided_by_email, decided_at, updated_at
  )
  SELECT id, student_ref, $3, $4, $5, now(), now()
  FROM target
  ON CONFLICT (assignment_id, student_ref) DO UPDATE SET
    status = EXCLUDED.status,
    current_reason = EXCLUDED.current_reason,
    decided_by_email = EXCLUDED.decided_by_email,
    decided_at = now(),
    updated_at = now()
  RETURNING assignment_id, student_ref, status, current_reason, decided_by_email, decided_at
),
event AS (
  INSERT INTO learning.attendance_event (
    assignment_id, student_ref, previous_status, new_status, reason,
    actor_type, actor_email, operation_key
  )
  SELECT
    updated.assignment_id,
    updated.student_ref,
    (SELECT status FROM previous LIMIT 1),
    updated.status,
    updated.current_reason,
    'teacher',
    updated.decided_by_email,
    $7
  FROM updated
  ON CONFLICT (operation_key) DO NOTHING
  RETURNING id, assignment_id, student_ref
),
cancelled_jobs AS (
  -- Quyết định mới vô hiệu hóa cả yêu cầu đang chờ và lease đang xử lý; không tự hoàn nguyên Portal.
  UPDATE learning.outbox_job AS job
  SET status='review_required', worker_id=NULL, lease_until=NULL,
    last_error_code='TEACHER_ATTENDANCE_CHANGED', updated_at=now(),
    result_json=jsonb_build_object(
      'portalStatus',CASE WHEN job.status='processing' THEN 'write_outcome_unknown' ELSE 'cancelled_by_teacher' END,
      'reviewReason',CASE WHEN job.status='processing' THEN 'teacher_decision_during_processing' ELSE 'teacher_decision' END)
  FROM updated JOIN target ON target.id=updated.assignment_id AND target.student_ref=updated.student_ref
  WHERE updated.status NOT IN ('self_confirmed','teacher_confirmed')
    AND job.job_type='sync_portal_attendance'
    AND job.entity_key='student:' || updated.student_ref::text
    AND job.unit_key='portal-attendance:' || updated.assignment_id::text || ':session:' || target.session_number::text
    AND job.status IN ('queued','retry_wait','processing')
  RETURNING job.id
),
portal_job AS (
  INSERT INTO learning.outbox_job (
    job_type, entity_key, unit_key, operation_key, idempotency_key, payload
  )
  SELECT
    'sync_portal_attendance',
    'student:' || event.student_ref::text,
    'portal-attendance:' || event.assignment_id::text || ':session:' || target.session_number::text,
    'portal-attendance-override:' || event.id::text || ':v1',
    'portal-attendance-override:' || event.id::text || ':enqueue:v1',
    jsonb_build_object(
      'schemaVersion', 'LearningPortalAttendanceOverrideJobV1',
      'attendanceEventId', event.id::text,
      'assignmentId', event.assignment_id::text,
      'classId', target.erp_course_class_id::text,
      'studentId', target.erp_student_contact_id::text,
      'studentRef', event.student_ref::text,
      'sessionNumber', target.session_number,
      'attendanceStatus', 'PRESENT'
    )
  FROM event
  JOIN target ON target.id = event.assignment_id AND target.student_ref = event.student_ref
  WHERE $3 = 'teacher_confirmed'
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id
),
replayed AS (
  SELECT record.assignment_id, record.student_ref, record.status,
    record.current_reason, record.decided_by_email, record.decided_at,
    old_event.id AS event_id
  FROM learning.attendance_event AS old_event
  JOIN learning.attendance_record AS record
    ON record.assignment_id = old_event.assignment_id
    AND record.student_ref = old_event.student_ref
  WHERE old_event.operation_key = $7
    AND old_event.assignment_id = $1::uuid
    AND old_event.student_ref = $2::uuid
    AND old_event.new_status = $3
    AND record.status = old_event.new_status
)
SELECT
  updated.assignment_id::text AS assignment_id,
  updated.student_ref::text AS student_ref,
  updated.status,
  updated.current_reason,
  updated.decided_by_email,
  updated.decided_at,
  EXISTS (SELECT 1 FROM portal_job) AS portal_sync_queued,
  false AS replayed
FROM updated
UNION ALL
SELECT replayed.assignment_id::text, replayed.student_ref::text,
  replayed.status, replayed.current_reason, replayed.decided_by_email,
  replayed.decided_at,
  EXISTS (
    SELECT 1 FROM learning.outbox_job AS job
    WHERE job.operation_key = 'portal-attendance-override:' || replayed.event_id::text || ':v1'
  ), true
FROM replayed
WHERE NOT EXISTS (SELECT 1 FROM updated);`;

// Opening feedback is independent of the open/closed submission window. Replays are read-only.
export const releasePartAnswersSql = `WITH allowed AS (
  SELECT r.assignment_id,r.block_id,r.answers_released_at FROM learning.assignment_block_release r
  JOIN learning.form_assignment a ON a.id=r.assignment_id
  JOIN learning.form_version fv ON fv.id=a.form_version_id
  WHERE learning.part_scores_enabled(a.course_code,a.id) AND a.id=$1::uuid AND r.block_id=$2::uuid
    AND ((fv.public_definition->>'answerPolicyVersion') IS NULL OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(fv.public_definition->'blocks') b,
        jsonb_array_elements(b->'items') i
      WHERE b->>'blockId'=r.block_id::text AND (i->>'maxScore')::numeric > 0
        AND i->>'graderType'<>'none'
        AND COALESCE(NULLIF(i->>'releasePolicy','inherit'),NULLIF(b->>'releasePolicy','inherit'),
                     fv.public_definition->>'answerReleasePolicy')='teacher_release'
    )) AND a.status IN ('published','closed')
    AND ($4::boolean OR ${buildLearningClassAccessPredicate({reviewerEmailSql:'$3',classIdSql:'a.erp_course_class_id'})})
  FOR UPDATE OF r
), changed AS (
  UPDATE learning.assignment_block_release r SET answers_released_at=now(),answers_released_by=$3,
    release_version=r.release_version+1,updated_at=now()
  FROM allowed WHERE r.assignment_id=allowed.assignment_id AND r.block_id=allowed.block_id
    AND allowed.answers_released_at IS NULL RETURNING r.assignment_id,r.block_id
) SELECT assignment_id,block_id FROM changed UNION ALL
  SELECT assignment_id,block_id FROM allowed WHERE answers_released_at IS NOT NULL;`;

export const submittedPartsForHistorySql = `SELECT DISTINCT ON (c.block_id)
  c.block_id::text, c.response_payload, c.attempt_id::text, a.answer_release_override,
  v.public_definition, k.private_definition, r.answers_released_at IS NOT NULL AS released
FROM learning.form_assignment a
JOIN learning.form_assignment_roster roster ON roster.assignment_id=a.id AND roster.student_ref=$3::uuid
JOIN learning.attempt t ON t.assignment_id=a.id AND t.student_ref=roster.student_ref
  AND t.status='active' AND t.form_version_id=a.form_version_id
JOIN learning.checkpoint_submission c ON c.attempt_id=t.id AND c.student_ref=t.student_ref
  AND c.assignment_id=a.id AND c.form_version_id=t.form_version_id
JOIN learning.form_version v ON v.id=c.form_version_id
LEFT JOIN learning.form_grading_key k ON k.form_version_id=v.id
LEFT JOIN learning.assignment_block_release r ON r.assignment_id=a.id AND r.block_id=c.block_id
WHERE a.id=$1::uuid AND a.erp_course_class_id=$2::bigint AND a.session_number=$4
  AND a.status IN ('published','closed') AND learning.part_scores_enabled(a.course_code,a.id)
  AND NOT EXISTS (SELECT 1 FROM learning.attempt other WHERE other.assignment_id=a.id
    AND other.student_ref=t.student_ref AND other.status='active' AND other.id<>t.id)
ORDER BY c.block_id,c.checkpoint_revision DESC,c.submitted_at DESC,c.id DESC;`;
