import { SpeakingHomeworkError } from './speaking-homework.js';

const fail=(code,message,status)=>{throw new SpeakingHomeworkError(code,message,status);};
const targetOf=row=>({courseId:row.course_id,courseWorkId:row.course_work_id,assignmentCode:row.assignment_code});

export function createSpeakingClassroomTeacher({pool,registry,portal}) {
  async function binding(documentId,assignmentCode) {
    const {rows:[row]}=await pool.query(
      'SELECT c.course_id,c.course_work_id,c.assignment_code,c.document_id,c.cta_verified_at,c.erp_class_id,c.erp_student_ref,'+
      'CASE WHEN p.id IS NOT NULL THEN u.id END AS unit_id,p.identity_ref FROM speaking_independent.classroom_copy c '+
      'LEFT JOIN speaking_independent.work_unit u ON u.document_id=c.document_id AND u.tab_id=c.tab_id AND u.assignment_code=c.assignment_code '+
      "AND u.context_key='classroom-copy:'||c.document_id AND u.template_digest=c.template_digest AND u.revoked_at IS NULL "+
      'LEFT JOIN speaking_independent.profile p ON p.id=u.profile_id AND p.course_id=c.course_id ' +
      'AND p.class_id IS NOT DISTINCT FROM c.erp_class_id AND p.student_ref IS NOT DISTINCT FROM c.erp_student_ref WHERE c.document_id=$1 AND c.assignment_code=$2',
      [documentId,assignmentCode]);
    return row;
  }

  async function authorize(target,headers) {
    const identity=await portal.teacherIdentity(headers);
    if(!identity?.email)fail('TEACHER_ACCESS_DENIED','Cần đăng nhập tài khoản giảng viên đã được xác minh.',403);
    const scope=await registry.inspectTeachingScope(target);
    const allowed=scope.mapping.state==='mapped'
      ? await portal.teacher(scope.mapping.classId,headers)
      : identity.canAccessAllClasses===true || await registry.verifyClassroomTeacher(target.courseId,identity.email);
    if(!allowed)fail('TEACHER_ACCESS_DENIED','Tài khoản Google này chưa được cấp quyền xem lớp.',403);
    return scope;
  }

  function assertReady(row,scope) {
    if(!row.cta_verified_at || String(row.erp_class_id??'')!==String(scope.mapping.classId??''))
      fail('TEACHER_ENTRY_UNRESOLVED','Bản Homework cần đối soát với lớp hiện hành.',409);
  }

  async function entry(input,headers) {
    const row=await binding(input.documentId,input.assignmentCode);
    if(!row)return null;
    const target=targetOf(row);
    const scope=await authorize(target,headers);
    assertReady(row,scope);
    return {code:input.assignmentCode,classId:target.courseId,classCode:scope.className,
      studentRef:row.erp_student_ref||row.identity_ref,documentId:input.documentId,
      unitIds:row.unit_id?[row.unit_id]:[],classroom:target};
  }

  async function authorizeUnit(unit,headers) {
    const row=await binding(unit.document_id,unit.assignment_code);
    if(!row || row.unit_id!==unit.id)fail('TEACHER_WORK_NOT_FOUND','Không tìm thấy bài hoặc bạn chưa có quyền xem.',404);
    const scope=await authorize(targetOf(row),headers);
    assertReady(row,scope);
    return scope;
  }

  async function students(target,headers) {
    const scope=await authorize(target,headers);
    const {rows}=await pool.query(
      'SELECT c.document_id,c.classroom_student_name,c.erp_student_ref,p.identity_ref,p.student_name,'+
      'CASE WHEN p.id IS NOT NULL THEN u.id END AS id,u.status,u.submitted_at,'+
      'r.id AS receipt_id,progress.link_count,progress.accepted_count,progress.saved_at '+
      'FROM speaking_independent.classroom_copy c LEFT JOIN speaking_independent.work_unit u '+
      'ON u.document_id=c.document_id AND u.tab_id=c.tab_id AND u.assignment_code=c.assignment_code '+
      "AND u.context_key='classroom-copy:'||c.document_id AND u.template_digest=c.template_digest AND u.revoked_at IS NULL "+
      'LEFT JOIN speaking_independent.profile p ON p.id=u.profile_id AND p.course_id=c.course_id '+
      'AND p.class_id IS NOT DISTINCT FROM c.erp_class_id AND p.student_ref IS NOT DISTINCT FROM c.erp_student_ref '+
      'LEFT JOIN speaking_independent.receipt r ON r.work_unit_id=u.id '+
      "LEFT JOIN LATERAL (SELECT count(*)::int AS link_count,count(*) FILTER(WHERE latest.status='accepted')::int AS accepted_count,"+
      'max(latest.created_at) AS saved_at FROM (SELECT DISTINCT ON (kind,part) status,created_at '+
      'FROM speaking_independent.link WHERE work_unit_id=u.id ORDER BY kind,part,revision DESC) latest) progress ON true '+
      'WHERE c.course_id=$1 AND c.course_work_id=$2 AND c.assignment_code=$3 AND c.cta_verified_at IS NOT NULL '+
      'AND c.erp_class_id IS NOT DISTINCT FROM $4',
      [target.courseId,target.courseWorkId,target.assignmentCode,scope.mapping.classId??null]);
    const students=rows.map(row=>({
      studentRef:row.erp_student_ref||row.identity_ref||row.document_id,name:row.student_name||row.classroom_student_name||'Học viên',
      active:true,units:row.id?[{id:row.id,status:row.status,documentId:row.document_id,submittedAt:row.submitted_at,
        receiptId:row.receipt_id,savedAt:row.saved_at,sentLinks:Number(row.link_count),acceptedLinks:Number(row.accepted_count)}]:[],
    })).sort((a,b)=>a.name.localeCompare(b.name,'vi'));
    return {assignment:{code:target.assignmentCode,title:scope.title,parts:scope.template.parts,
      requiredPracticeCount:scope.template.requiredPracticeCount},
      class:{classId:target.courseId,classCode:scope.className},students};
  }
  return {entry,students,authorizeUnit};
}
