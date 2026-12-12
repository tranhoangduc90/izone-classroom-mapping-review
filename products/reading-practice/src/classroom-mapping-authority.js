// Verify a unique approved Classroom class and the same active learner in both identity registries.
const unavailable = code => Object.assign(Error(code), {code});

export function createClassroomMappingAuthority({pool, errorCode = 'CTA_CLASSROOM_MAPPING_UNAVAILABLE'}) {
  const query = async (sql, params) => {
    try {
      const result = await pool.query(sql, params);
      if (!Array.isArray(result.rows)) throw Error('Mapping rows unavailable');
      return result.rows;
    } catch {
      throw unavailable(errorCode);
    }
  };

  async function course(courseId) {
    const classes = await query('SELECT c.status,c.erp_course_class_id,(SELECT count(*) FROM mapping.classroom_course_mapping other '+
      "WHERE other.erp_course_class_id=c.erp_course_class_id AND other.status='approved' "+
      'AND other.classroom_course_id IS NOT NULL) AS approved_references FROM mapping.classroom_course_mapping c '+
      'WHERE c.classroom_course_id=$1 LIMIT 2', [courseId]);
    if (!classes.length) return {state:'unmapped'};
    const selected = classes[0];
    if (classes.length!==1 || selected.status!=='approved' || !selected.erp_course_class_id ||
        Number(selected.approved_references)!==1) return {state:'review'};
    return {state:'mapped',classId:String(selected.erp_course_class_id)};
  }

  async function learner({courseId, googleUserId, email = null}) {
    const selected = await course(courseId);
    if (selected.state!=='mapped') return selected;

    // Uniqueness is checked again in this snapshot, before reading the approved learner.
    const rows = await query(
      'SELECT m.public_id AS student_ref,c.erp_class_name_snapshot AS class_code '+
      'FROM mapping.classroom_course_mapping c JOIN mapping.student_mapping_review m '+
      'ON m.erp_course_class_id=c.erp_course_class_id AND m.classroom_course_id=c.classroom_course_id '+
      'JOIN mapping.student_identity_mapping i ON i.erp_student_contact_id=m.erp_student_contact_id '+
      'WHERE c.classroom_course_id=$1 AND c.erp_course_class_id=$2 AND c.status=$5 '+
      'AND m.status=$5 AND m.classroom_user_id=$3 AND i.status=$5 AND i.google_user_id=$3 '+
      'AND lower(trim(m.classroom_email_snapshot))=lower(trim(i.google_email_snapshot)) '+
      "AND lower(trim(i.google_email_snapshot))<>'' "+
      'AND ($4::text IS NULL OR lower(trim(i.google_email_snapshot))=$4) '+
      'AND (SELECT count(*) FROM mapping.classroom_course_mapping s WHERE s.classroom_course_id=$1)=1 '+
      'AND (SELECT count(*) FROM mapping.classroom_course_mapping s WHERE s.erp_course_class_id=$2 '+
      'AND s.status=$5 AND s.classroom_course_id IS NOT NULL)=1 '+
      'AND EXISTS (SELECT 1 FROM mapping.erp_class_membership_snapshot e '+
      'WHERE e.erp_course_class_id=c.erp_course_class_id AND e.erp_student_contact_id=m.erp_student_contact_id '+
      "AND e.source_state='active' AND lower(trim(e.registration_status))='on_going') LIMIT 2",
      [courseId,selected.classId,googleUserId,email,'approved']);
    if (rows.length!==1 || !rows[0].student_ref || !rows[0].class_code?.trim()) return {state:'review'};
    return {state:'mapped',classId:selected.classId,classCode:rows[0].class_code,studentRef:rows[0].student_ref};
  }

  async function ready() {
    await query('SELECT 1 FROM mapping.classroom_course_mapping c CROSS JOIN mapping.student_mapping_review m '+
      'CROSS JOIN mapping.student_identity_mapping i CROSS JOIN mapping.erp_class_membership_snapshot e LIMIT 0');
  }

  return {course,learner,ready};
}
