import { SpeakingHomeworkError } from './speaking-homework.js';

// A Docs-only draft may have a selection made before the Classroom match.
// Never infer ownership from that selection or disclose either name to the caller.
const selectionConflict = `EXISTS (
  SELECT 1 FROM speaking_independent.work_unit u
  JOIN speaking_independent.profile p ON p.id=u.profile_id
  WHERE u.document_id=b.document_id AND u.assignment_code=b.assignment_code
    AND u.revoked_at IS NULL AND p.student_ref IS NOT NULL
    AND (p.student_ref<>b.student_ref OR p.class_id::text IS DISTINCT FROM a.class_id::text)
)`;

export async function requireSpeakingOwner(db,documentId,assignmentCode,requestedRef=null) {
  if (!documentId || !assignmentCode) return;
  // A new selection must be checked even when no selection existed at the time of sync.
  const {rows}=await db.query(`SELECT b.student_ref,${selectionConflict} AS conflict
    FROM speaking_independent.source_binding b
    JOIN speaking_independent.source_assignment a USING(course_id,course_work_id,assignment_code)
    WHERE b.document_id=$1 AND b.assignment_code=$2 ${requestedRef?'FOR SHARE OF b':''}`,
  [documentId,assignmentCode]);
  if (rows.some(row=>row.student_ref && (row.conflict || (requestedRef && row.student_ref!==requestedRef))))
    throw new SpeakingHomeworkError('SPEAKING_SELECTED_IDENTITY_CONFLICT',
      'Hồ sơ đã chọn chưa khớp với chủ bài trên Classroom. Bạn hãy nhờ giảng viên kiểm tra trước khi tiếp tục.',409);
}

// Keep the source in the review queue. Do not re-link, reassign work or change an existing verification.
export async function flagSpeakingOwnerConflict(db,courseId,courseWorkId,submission,studentRef,assignmentCode) {
  await db.query(`UPDATE speaking_independent.source_binding b SET status='review'
    FROM speaking_independent.source_assignment a
    WHERE b.course_id=$1 AND b.course_work_id=$2 AND b.submission_id=$3
      AND b.google_user_id=$4 AND b.document_id=$5 AND b.student_ref=$6 AND b.assignment_code=$7
      AND a.course_id=b.course_id AND a.course_work_id=b.course_work_id AND a.assignment_code=b.assignment_code
      AND b.cta_verified_at IS NULL AND b.work_unit_id IS NULL AND b.status='pending' AND ${selectionConflict}`,
  [courseId,courseWorkId,submission.id,submission.userId,submission.documentId,studentRef,assignmentCode]);
}
