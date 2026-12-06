// Only confirmed ERP identities may belong to a mapped Classroom delivery.
export function createSpeakingClassroomErp({pool}) {
  async function classroomMapping(courseId,courseWorkId) {
    const {rows}=await pool.query(
      'SELECT status,erp_course_class_id,erp_class_name_snapshot FROM mapping.classroom_course_mapping '+
      'WHERE classroom_course_id=$1',[courseId]);
    if(courseWorkId) {
      const {rows: legacy}=await pool.query(
        'SELECT assignment_code FROM speaking_homework.assignment WHERE course_id=$1 AND course_work_id=$2 '+
        'UNION ALL SELECT assignment_code FROM speaking_independent.route_source WHERE course_id=$1 AND course_work_id=$2 LIMIT 1',
        [courseId,courseWorkId]);
      if(legacy.length)return {state:'existing',assignmentCode:legacy[0].assignment_code};
    }
    if(!rows.length)return {state:'unmapped'};
    if(rows.length!==1 || rows[0].status!=='approved' || !rows[0].erp_course_class_id ||
        !rows[0].erp_class_name_snapshot?.trim())return {state:'review'};
    return {state:'mapped',classId:String(rows[0].erp_course_class_id),classCode:rows[0].erp_class_name_snapshot};
  }

  async function classroomMember({courseId,classId,googleUserId,email}) {
    const {rows}=await pool.query(
      'SELECT m.public_id AS student_ref,c.erp_class_name_snapshot AS class_code '+
      'FROM mapping.classroom_course_mapping c JOIN mapping.student_mapping_review m '+
      'ON m.erp_course_class_id=c.erp_course_class_id AND m.classroom_course_id=c.classroom_course_id '+
      'JOIN mapping.student_identity_mapping i ON i.erp_student_contact_id=m.erp_student_contact_id '+
      'WHERE c.classroom_course_id=$1 AND c.erp_course_class_id=$2 AND c.status=$5 '+
      'AND m.status=$5 AND m.classroom_user_id=$3 AND i.status=$5 AND i.google_user_id=$3 '+
      'AND lower(trim(m.classroom_email_snapshot))=$4 AND lower(trim(i.google_email_snapshot))=$4 '+
      'AND EXISTS (SELECT 1 FROM mapping.erp_class_membership_snapshot e '+
      'WHERE e.erp_course_class_id=c.erp_course_class_id AND e.erp_student_contact_id=m.erp_student_contact_id '+
      "AND e.source_state='active' AND lower(trim(e.registration_status))='on_going') LIMIT 2",
      [courseId,classId,googleUserId,email.trim().toLowerCase(),'approved']);
    if(rows.length!==1 || !rows[0].class_code?.trim())return {state:'review'};
    return {state:'mapped',classId:String(classId),classCode:rows[0].class_code,studentRef:rows[0].student_ref};
  }

  return {classroomMapping,classroomMember};
}

export function erpIdentityMatches(copy,verified) {
  const identity=verified.erpIdentity;
  return (copy.erp_class_id==null?null:String(copy.erp_class_id))===(identity?.classId??null) &&
    (copy.erp_class_code??null)===(identity?.classCode??null) &&
    (copy.erp_student_ref??null)===(identity?.studentRef??null);
}
