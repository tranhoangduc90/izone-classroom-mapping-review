// Resolve revised learning links only from the verified Homework delivery.
// The exercise ID, recommendation history and learner Share stay with the original record.
async function readDelivery(pool, sql, params) {
  try {
    const {rows} = await pool.query(sql, params);
    return rows.length === 1 ? rows[0] : null;
  } catch (error) {
    // Compatibility during a rolling upgrade and on installations predating this registry.
    if (error.code === '42P01' && [
      'speaking_homework.doctor_prompt_delivery',
      'speaking_homework.doctor_legacy_assignment_version',
    ].some(relation => error.message.includes(relation))) return null;
    throw error;
  }
}

export function readLegacyDoctorPromptDelivery(pool, grant) {
  return readDelivery(pool, `
    SELECT d.prompt_version,d.urls
    FROM speaking_homework.doctor_legacy_assignment_version a
    JOIN speaking_homework.doctor_prompt_delivery d
      ON d.engine='legacy' AND d.legacy_assignment_id=a.id
      AND d.course_id=a.course_id AND d.course_work_id=a.course_work_id
      AND d.class_id=a.class_id AND d.assignment_code=a.assignment_code
      AND d.content_version=a.content_version
    WHERE a.id=$1 AND a.class_id=$2 AND a.course_id=$3 AND a.course_work_id=$4`,
  [grant.assignment_id,grant.class_id,grant.course_id,grant.course_work_id]);
}

export function readIndependentDoctorPromptDelivery(pool, unit) {
  // The direct entry can reuse a verified Docs unit, but a bare web unit lacks a
  // coursework identity. It can still open the original catalog safely.
  if (!unit.document_id || !unit.class_id || !unit.course_id) return null;
  return readDelivery(pool, `
    SELECT d.prompt_version,d.urls
    FROM speaking_independent.source_binding b
    JOIN speaking_independent.source_assignment a USING(course_id,course_work_id)
    LEFT JOIN speaking_homework.doctor_prompt_delivery d
      ON d.engine='independent' AND d.course_id=b.course_id AND d.course_work_id=b.course_work_id
      AND d.class_id=a.class_id AND d.assignment_code=b.assignment_code AND d.content_version=$6
      AND d.published_at<=$8 AND (d.activated_at IS NULL OR d.activated_at<=$8)
    WHERE b.work_unit_id=$1 AND b.document_id=$2 AND b.course_id=$3
      AND a.class_id=$4 AND a.assignment_code=$5 AND b.assignment_code=$5
      AND a.state='PUBLISHED' AND b.cta_verified_at IS NOT NULL AND b.status='linked'
      AND b.student_ref=$7`,
  [unit.id,unit.document_id,unit.course_id,unit.class_id,unit.assignment_code,unit.template_digest,unit.student_ref,unit.created_at]);
}

export function applyDoctorPromptDelivery(exercise, delivery) {
  const id = exercise.exercise_id ?? exercise.id;
  const url = delivery?.urls?.[id];
  // A configured target must be its own ChatGPT Share. Never expose an arbitrary URL.
  if (typeof url !== 'string' || !/^https:\/\/chatgpt\.com\/share\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(url)) return exercise;
  return {...exercise, exercise_url:url, prompt_version:delivery.prompt_version};
}
