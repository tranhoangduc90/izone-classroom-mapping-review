import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { withTransaction } from './db.js';
import { SpeakingHomeworkError } from './speaking-homework.js';
import { erpIdentityMatches } from './speaking-classroom-erp.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const randomToken = () => randomBytes(32).toString('base64url');
const noncePattern = /^[A-Za-z0-9_-]{43}$/;
const bindingKey = id => 'classroom-copy:' + id;
const identityRejected = () => new SpeakingHomeworkError(
  'GOOGLE_IDENTITY_INVALID', 'Hãy xác minh đúng tài khoản Google đã được giao bài này.', 401);
const bindingMissing = () => new SpeakingHomeworkError(
  'CLASSROOM_COPY_NOT_READY', 'Chưa tìm được bài Speaking Classroom đã xác minh. Hãy mở lại từ Docs cá nhân.', 404);
const scopeChanged = () => new SpeakingHomeworkError(
  'CLASSROOM_COPY_SCOPE_CONFLICT', 'Docs hoặc bản nộp không còn khớp đúng bài đã xác minh.', 403);

export function createSpeakingClassroomEntry({pool, registry, catalogue, copyBoundary,
  googleClientId, verifyGoogle, clock=Date.now, log=()=>{}}) {
  async function readBinding(documentId, assignmentCode, db=pool) {
    const { rows: [row] } = await db.query(
      'SELECT c.*, a.template, a.template_document_id, a.class_name ' +
      'FROM speaking_independent.classroom_copy c JOIN speaking_independent.classroom_assignment a USING ' +
      '(course_id,course_work_id,assignment_code,template_digest) WHERE c.document_id=$1 AND c.assignment_code=$2 AND c.cta_verified_at IS NOT NULL',
      [documentId,assignmentCode]);
    return row;
  }

  async function forEntry(input, db=pool) {
    const row = await readBinding(input.documentId,input.assignmentCode,db);
    if (!row || row.assignment_code !== input.assignmentCode || row.template_digest !== input.version)
      throw bindingMissing();
    return row;
  }

  async function challenge(input) {
    const row = await forEntry(input);
    const value = randomToken(), now = clock();
    await withTransaction(pool, async db => {
      await db.query('DELETE FROM speaking_independent.classroom_challenge WHERE expires_at<=$1', [new Date(now)]);
      await db.query('INSERT INTO speaking_independent.classroom_challenge (document_id,nonce_hash,expires_at,assignment_code) VALUES($1,$2,$3,$4)',
        [row.document_id, hash(value), new Date(now+300000),row.assignment_code]);
    });
    return { nonce:value, googleClientId };
  }

  async function checkSource(row, account) {
    const verified = await registry.verifyRegisteredCopy({
      documentId:row.document_id, googleUserId:row.google_user_id, courseId:row.course_id,
      courseWorkId:row.course_work_id, submissionId:row.submission_id,
      assignmentCode:row.assignment_code, version:row.template_digest,
    },{issuedCopy:{ctaUrl:row.cta_url,tabId:row.tab_id}});
    if (verified.tabId !== row.tab_id || verified.ctaUrl !== row.cta_url || !erpIdentityMatches(row,verified)) throw scopeChanged();
    if (account && (typeof account.email!=='string' || account.email.toLowerCase()!==verified.studentEmail.toLowerCase())) throw identityRejected();
    return verified;
  }

  async function login({credential,...input}) {
    const row = await forEntry(input);
    let account;
    try { account = await verifyGoogle(credential); }
    catch { throw identityRejected(); }
    if (!account || account.sub !== row.google_user_id || account.email_verified !== true || !noncePattern.test(account.nonce || ''))
      throw identityRejected();
    const challengeKey = [row.document_id,hash(account.nonce),row.assignment_code];
    const challengeScope='document_id=$1 AND nonce_hash=$2 AND (assignment_code=$3 OR (assignment_code IS NULL AND '+
      '(SELECT count(*) FROM speaking_independent.classroom_copy WHERE document_id=$1)=1)) AND expires_at>$4';
    const {rows: pending} = await pool.query(
      'SELECT 1 FROM speaking_independent.classroom_challenge WHERE '+challengeScope,
      [...challengeKey,new Date(clock())]);
    if (!pending.length) throw identityRejected();
    const verified = await checkSource(row, account);
    const accessToken = randomToken();
    const session = await withTransaction(pool, async db => {
      await copyBoundary.lockDocument(db,row.document_id);
      const current = await forEntry(input,db);
      if (current.cta_url!==row.cta_url || current.tab_id!==row.tab_id || current.google_user_id!==row.google_user_id ||
          current.course_id!==row.course_id || current.course_work_id!==row.course_work_id || current.submission_id!==row.submission_id)
        throw scopeChanged();
      const now = clock();
      const { rows: claimed } = await db.query(
        'DELETE FROM speaking_independent.classroom_challenge WHERE '+challengeScope+' RETURNING document_id', [...challengeKey,new Date(now)]);
      if (claimed.length!==1) throw identityRejected();
      const key = bindingKey(row.document_id);
      const { rows:[person] } = await db.query('INSERT INTO speaking_independent.profile ' +
        '(identity_ref,profile_key,kind,student_name,course_id,class_id,class_code,student_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ' +
        'ON CONFLICT(profile_key) DO UPDATE SET student_name=EXCLUDED.student_name RETURNING id,identity_ref,class_id,class_code,student_ref',
        [randomUUID(),key,'document',verified.studentName.slice(0,300),row.course_id,row.erp_class_id,row.erp_class_code,row.erp_student_ref]);
      if(String(person.class_id)!==String(row.erp_class_id) || person.class_code!==row.erp_class_code || person.student_ref!==row.erp_student_ref)
        throw scopeChanged();
      const storedUnit = await db.query('SELECT * FROM speaking_independent.work_unit ' +
        'WHERE profile_id=$1 AND assignment_code=$2 AND context_key=$3',[person.id,row.assignment_code,key]);
      const unit = storedUnit.rows[0] || (await db.query(
        'INSERT INTO speaking_independent.work_unit (profile_id,assignment_code,context_key,template,template_digest,' +
        'document_id,tab_id,document_revision,origin,token_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *',
        [person.id,row.assignment_code,key,JSON.stringify(row.template),row.template_digest,row.document_id,
          row.tab_id,verified.revisionId,'document',hash(randomToken())])).rows[0];
      if (unit.revoked_at || unit.document_id!==row.document_id || unit.tab_id!==row.tab_id ||
          unit.template_digest!==row.template_digest) throw scopeChanged();
      await db.query('DELETE FROM speaking_independent.classroom_session WHERE expires_at<=$1', [new Date(now)]);
      await db.query('INSERT INTO speaking_independent.classroom_session (token_hash,document_id,work_unit_id,expires_at,assignment_code) VALUES($1,$2,$3,$4,$5)',
        [hash(accessToken),row.document_id,unit.id,new Date(now+3600000),row.assignment_code]);
      return {accessToken,studentRef:person.identity_ref,workUnitId:unit.id,documentId:unit.document_id,
        studentName:verified.studentName,classCode:row.erp_class_code||'DOCS',className:verified.className,courseId:row.course_id,tabId:row.tab_id,assignment:unit.template};
    });
    log({event:'speaking_classroom_student_verified',courseId:row.course_id,courseWorkId:row.course_work_id,
      assignmentCode:row.assignment_code,version:row.template_digest,workUnitId:session.workUnitId});
    return session;
  }

  async function sessionUnit(identity,db=pool,lock=false) {
    const {rows:[unit]} = await db.query(
      'SELECT u.*,p.identity_ref,p.kind AS profile_kind,p.class_id,p.class_code,p.student_ref,p.student_name,p.course_id ' +
      'FROM speaking_independent.classroom_session s JOIN speaking_independent.work_unit u ON u.id=s.work_unit_id ' +
      'JOIN speaking_independent.profile p ON p.id=u.profile_id ' +
      'JOIN speaking_independent.classroom_copy c ON c.document_id=s.document_id AND c.document_id=u.document_id ' +
      'AND c.tab_id=u.tab_id AND c.assignment_code=u.assignment_code AND c.template_digest=u.template_digest ' +
      'AND (s.assignment_code IS NULL OR c.assignment_code=s.assignment_code) ' +
      'AND c.course_id=p.course_id AND p.class_id IS NOT DISTINCT FROM c.erp_class_id ' +
      'AND p.student_ref IS NOT DISTINCT FROM c.erp_student_ref WHERE s.token_hash=$1 AND p.identity_ref=$2 AND s.expires_at>$3 ' +
      'AND c.cta_verified_at IS NOT NULL AND u.revoked_at IS NULL' + (lock?' FOR UPDATE OF u':''),
      [hash(identity.accessToken),identity.studentRef,new Date(clock())]);
    return unit;
  }

  async function context(unit) {
    const row = await forEntry({documentId:unit.document_id,assignmentCode:unit.assignment_code,version:unit.template_digest});
    if (unit.tab_id!==row.tab_id || unit.course_id!==row.course_id || unit.context_key!==bindingKey(row.document_id))
      throw scopeChanged();
    await checkSource(row);
    const {exercises} = await catalogue.context({assignmentCode:unit.assignment_code});
    return {template:unit.template,exercises};
  }

  async function logout(identity) {
    await pool.query('DELETE FROM speaking_independent.classroom_session s USING speaking_independent.work_unit u, ' +
      'speaking_independent.profile p WHERE s.token_hash=$1 AND s.work_unit_id=u.id AND u.profile_id=p.id AND p.identity_ref=$2',
      [hash(identity.accessToken),identity.studentRef]);
  }

  return {challenge,login,sessionUnit,context,logout};
}
