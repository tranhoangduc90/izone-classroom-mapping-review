import { withTransaction } from './db.js';
import { SpeakingHomeworkError } from './speaking-homework.js';
import { erpIdentityMatches } from './speaking-classroom-erp.js';

const scopeFields = ['document_id','tab_id','course_id','course_work_id','assignment_code',
  'submission_id','google_user_id','template_digest'];
const fields=[...scopeFields,'erp_class_id','erp_class_code','erp_student_ref'];

export function createSpeakingClassroomCopyBoundary(pool) {
  async function requireLegacyDocument(documentId, db) {
    if (!documentId) return;
    if (db) await lockDocument(db, documentId);
    const { rows } = await (db || pool).query(
      'SELECT document_id FROM speaking_independent.classroom_copy WHERE document_id=$1', [documentId]);
    if (rows.length)
      throw new SpeakingHomeworkError('CLASSROOM_GOOGLE_REQUIRED', 'Hãy mở link từ Docs cá nhân và xác minh tài khoản Google Classroom.', 403);
  }

  function lockDocument(db, documentId) {
    return db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['speaking-classroom-copy:' + documentId]);
  }

  async function reserveVerifiedCopy(copy, version) {
    return withTransaction(pool, async db => {
      await lockDocument(db, copy.documentId);
      const { rows: previous } = await db.query(
        'SELECT 1 FROM speaking_independent.document_binding WHERE document_id=$1 ' +
        'UNION ALL SELECT 1 FROM speaking_independent.source_binding WHERE document_id=$1 ' +
        'UNION ALL SELECT 1 FROM speaking_independent.legacy_classroom_document WHERE document_id=$1 LIMIT 1',
        [copy.documentId]);
      if (previous.length)
        throw new SpeakingHomeworkError('CLASSROOM_COPY_LEGACY_REVIEW', 'Docs đã có bài làm hoặc đã được nối theo đường cũ. Cần đối soát trước khi gắn link.');
      const {rows:siblings}=await db.query('SELECT '+fields.join(',')+
        ' FROM speaking_independent.classroom_copy WHERE document_id=$1',[copy.documentId]);
      if(siblings.some(row=>row.course_id!==copy.courseId || row.course_work_id!==copy.courseWorkId ||
        row.submission_id!==copy.submissionId || row.google_user_id!==copy.googleUserId || !erpIdentityMatches(row,copy)))
        throw new SpeakingHomeworkError('CLASSROOM_COPY_SCOPE_CONFLICT','Một nút trên Docs đã thuộc bản nộp hoặc chủ khác.');
      const values = [copy.documentId,copy.tabId,copy.courseId,copy.courseWorkId,copy.assignmentCode,
        copy.submissionId,copy.googleUserId,version,
        copy.erpIdentity?.classId??null,copy.erpIdentity?.classCode??null,copy.erpIdentity?.studentRef??null];
      const { rows: inserted } = await db.query(
        'INSERT INTO speaking_independent.classroom_copy (' + fields.join(',') + ',verified_revision,classroom_student_name) ' +
        'SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13 FROM speaking_independent.classroom_assignment ' +
        'WHERE course_id=$3 AND course_work_id=$4 AND assignment_code=$5 AND template_digest=$8 ' +
        'ON CONFLICT DO NOTHING RETURNING document_id', [...values,copy.revisionId,copy.studentName?.slice(0,300)??null]);
      const { rows: [claimed] } = await db.query(
        'SELECT ' + fields.join(',') + ' FROM speaking_independent.classroom_copy WHERE document_id=$1 AND assignment_code=$2', [copy.documentId,copy.assignmentCode]);
      if (!claimed || scopeFields.some((field, index) => claimed[field] !== values[index]) || !erpIdentityMatches(claimed,copy))
        throw new SpeakingHomeworkError('CLASSROOM_COPY_SCOPE_CONFLICT', 'Docs hoặc bản nộp chưa khớp đúng bài và chủ đã xác minh.');
      if(!inserted.length&&copy.studentName)
        await db.query('UPDATE speaking_independent.classroom_copy SET classroom_student_name=$2 '+
          'WHERE document_id=$1 AND assignment_code=$3 AND classroom_student_name IS NULL',[copy.documentId,copy.studentName.slice(0,300),copy.assignmentCode]);
      return { created: inserted.length === 1 };
    });
  }

  return { requireLegacyDocument, reserveVerifiedCopy, lockDocument };
}
