import { SpeakingHomeworkError } from './speaking-homework.js';

const columns = 'class_name,title,template_document_id,classroom_update_time,template_digest,template';
const forKey = 'FROM speaking_independent.classroom_assignment WHERE course_id=$1 AND course_work_id=$2 AND assignment_code=$3';

export function createSpeakingClassroomRegistry({ pool, source, catalogue }) {
  const key = ({ courseId, courseWorkId, assignmentCode }) => [courseId, courseWorkId, assignmentCode];

  async function read(input) {
    return (await pool.query('SELECT ' + columns + ' ' + forKey, key(input))).rows[0];
  }

  function published(input, row, created) {
    return {
      courseId: input.courseId, courseWorkId: input.courseWorkId, assignmentCode: input.assignmentCode,
      status: 'registered', created, className: row.class_name, title: row.title,
      templateDocumentId: row.template_document_id, sourceVersion: row.classroom_update_time,
      version: row.template_digest,
    };
  }

  function assertTemplate(row, documentId) {
    if (row.template_document_id !== documentId)
      throw new SpeakingHomeworkError('CLASSROOM_COPY_TEMPLATE_CHANGED', 'Mẫu Docs không khớp đăng ký đã ghim.');
  }

  async function register(input) {
    const verified = await source.inspect(input);
    const current = await read(input);
    if (current) {
      assertTemplate(current, verified.templateDocumentId);
      return published(input, current, false);
    }
    const { template } = await catalogue.context({ assignmentCode: input.assignmentCode });
    if (template?.assignmentCode !== input.assignmentCode || !/^[a-f0-9]{64}$/.test(template.digest || ''))
      throw new SpeakingHomeworkError('SPEAKING_VERSION_UNAVAILABLE', 'Chưa xác minh được phiên bản mẫu Speaking.');
    if (input.checkOnly) return { ...verified, version: template.digest, created: false, status: 'eligible' };
    const inserted = await pool.query(
      'INSERT INTO speaking_independent.classroom_assignment ' +
      '(course_id,course_work_id,assignment_code,class_name,title,template_document_id,classroom_update_time,template,template_digest) ' +
      'VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (course_id,course_work_id,assignment_code) DO NOTHING RETURNING course_id',
      [...key(input), verified.className, verified.title, verified.templateDocumentId, verified.sourceVersion,
        JSON.stringify(template), template.digest]);
    const row = await read(input);
    if (!row) throw new SpeakingHomeworkError('CLASSROOM_REGISTRATION_NOT_READ_BACK', 'Chưa đọc lại được đăng ký Speaking.', 503);
    assertTemplate(row, verified.templateDocumentId);
    return published(input, row, inserted.rows.length === 1);
  }

  async function verifyRegisteredCopy(input,options) {
    const row=await read(input);
    if(!row || row.template_digest!==input.version)
      throw new SpeakingHomeworkError('CLASSROOM_ASSIGNMENT_MISMATCH', 'Chưa đăng ký đúng phiên bản Speaking Classroom.');
    return {...await source.verifyCopy(input,published(input,row,false),options),lesson:row.template.lesson};
  }

  async function inspectCopy(input) {
    const row = await read(input);
    if (!row && !input.checkOnly)
      throw new SpeakingHomeworkError('CLASSROOM_ASSIGNMENT_MISMATCH', 'Chưa đăng ký đúng bài Speaking Classroom.');
    const assignment = row ? published(input, row, false) : await register({ ...input, checkOnly: true });
    if (input.version !== assignment.version)
      throw new SpeakingHomeworkError('SPEAKING_VERSION_CHANGED', 'Phiên bản của bản sao không khớp đăng ký Speaking.');
    const { documentId, tabId, revisionId } = await source.verifyCopy(input, assignment);
    return { documentId, tabId, revisionId, assignmentCode: assignment.assignmentCode, version: assignment.version, status: 'eligible' };
  }

  async function inspectTeachingScope(input) {
    const row=await read(input);
    if(!row)throw new SpeakingHomeworkError('TEACHER_ENTRY_NOT_FOUND','Chưa tìm được bài Speaking Classroom.',404);
    const scope=await source.inspectTeachingScope(input,published(input,row,false));
    return {...scope,template:row.template};
  }

  return { register, inspectCopy, verifyRegisteredCopy, inspectTeachingScope,
    verifyClassroomTeacher:source.verifyClassroomTeacher };
}
