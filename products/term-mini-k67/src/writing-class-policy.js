// The snapshot is immutable across re-enrolment, late marking and flag changes.
// PostgreSQL compares microseconds. Represent both instants in matching integer units.
export async function resolveClassExam(client, attempt) {
  if (!['term-test-1','term-test-2'].includes(attempt.test_slug)) return null;
  const { rows }=await client.query(`SELECT id::text, test_slug, class_id::text,
    (extract(epoch FROM assigned_at)*1000000)::bigint::text AS assigned,
    (extract(epoch FROM activation_snapshot)*1000000)::bigint::text AS enabled
    FROM assessment.writing_class_policy
    WHERE test_slug=$1 AND class_id=$2::bigint`,[attempt.test_slug,attempt.erp_course_class_id]);
  if (rows.length!==1 || rows[0].class_id!==String(attempt.erp_course_class_id)
      || rows[0].test_slug!==attempt.test_slug) throw new Error('WRITING_CLASS_UNVERIFIED');
  const row=rows[0];
  if(row.enabled===null) return null;
  return {id:Number(row.id),slug:row.test_slug,classId:attempt.erp_course_class_id,
    version:attempt.definition_version,createdMs:Number(row.assigned),activatedMs:Number(row.enabled)};
}
