import {createHash} from 'node:crypto';
import {withTransaction} from './db.js';

const positiveId = /^[1-9][0-9]{0,17}$/u;
const memberHash = rows => createHash('sha256')
  .update(JSON.stringify(rows.map(row => row.student_id))).digest('hex');

const sourceMembers = `SELECT erp_student_contact_id::text AS student_id,
    sync_run_id::text AS source_run_id
  FROM mapping.erp_class_membership_snapshot
  WHERE erp_course_class_id=$1::bigint AND source_state='active'
    AND lower(trim(registration_status))='on_going'
  ORDER BY erp_student_contact_id`;

const knownRefs = `SELECT r.erp_student_contact_id::text AS student_id, r.student_ref::text AS student_ref
  FROM learning.class_student_public_ref AS r
  WHERE r.erp_course_class_id=$1::bigint AND r.erp_student_contact_id=ANY($2::bigint[])
  UNION
  SELECT review.erp_student_contact_id::text, review.public_id::text
  FROM mapping.student_mapping_review AS review
  WHERE review.erp_course_class_id=$1::bigint AND review.erp_student_contact_id=ANY($2::bigint[])
    AND review.status<>'superseded'
  UNION
  SELECT roster.erp_student_contact_id::text, roster.student_ref::text
  FROM learning.form_assignment_roster AS roster
  JOIN learning.form_assignment AS assignment ON assignment.id=roster.assignment_id
  WHERE assignment.erp_course_class_id=$1::bigint AND roster.erp_student_contact_id=ANY($2::bigint[])`;

export function lockPortalRosterClass(client,classId){
  return client.query("SELECT pg_advisory_xact_lock(hashtextextended('progress-log-roster:'||$1,0))",[classId]);
}

async function existingPortalRefs(client,classId,studentIds){
  const refs = new Map();
  const owners = new Map();
  for (const row of (await client.query(knownRefs,[classId,studentIds])).rows) {
    if (refs.has(row.student_id) && refs.get(row.student_id) !== row.student_ref ||
        owners.has(row.student_ref) && owners.get(row.student_ref) !== row.student_id) {
      throw new Error('PROGRESS_ROSTER_IDENTITY_CONFLICT');
    }
    refs.set(row.student_id,row.student_ref);
    owners.set(row.student_ref,row.student_id);
  }
  return refs;
}

async function persistPortalRefs(client,classId,studentIds,refs){
  const inserted = await client.query(`INSERT INTO learning.class_student_public_ref
    (erp_course_class_id, erp_student_contact_id, student_ref)
    SELECT $1::bigint, input.student_id, COALESCE(input.student_ref,gen_random_uuid())
    FROM unnest($2::bigint[], $3::uuid[]) AS input(student_id,student_ref)
    ON CONFLICT (erp_course_class_id,erp_student_contact_id) DO NOTHING`,
  [classId,studentIds,studentIds.map(id => refs.get(id) ?? null)]);
  const readback = await client.query(`SELECT erp_student_contact_id::text AS student_id,student_ref::text AS student_ref
    FROM learning.class_student_public_ref WHERE erp_course_class_id=$1::bigint AND erp_student_contact_id=ANY($2::bigint[])`,
  [classId,studentIds]);
  if(readback.rows.length!==studentIds.length||
    readback.rows.some(row=>refs.has(row.student_id)&&refs.get(row.student_id)!==row.student_ref)){
    throw new Error('PROGRESS_ROSTER_READBACK_MISMATCH');
  }
  return {inserted:inserted.rowCount,readback:readback.rows};
}

// Người gọi đã khóa lớp và xác minh nguồn đăng ký của đúng lớp.
export async function ensurePortalStudentRefs(client,classId,studentIds){
  const refs=await existingPortalRefs(client,classId,studentIds);
  const {readback}=await persistPortalRefs(client,classId,studentIds,refs);
  return new Map(readback.map(row=>[row.student_id,row.student_ref]));
}

// Cấp mã Progress Log cho từng đăng ký đã xác minh; khóa cả lớp trong giao dịch.
export function provisionPortalRosterRefs(pool, {classId, sourceRunId, expectedCount, expectedFingerprint, apply=false}) {
  if (!positiveId.test(classId) || !positiveId.test(sourceRunId)) throw new Error('PROGRESS_ROSTER_SCOPE_INVALID');
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 1) throw new Error('PROGRESS_ROSTER_COUNT_INVALID');
  if (apply && !/^[a-f0-9]{64}$/u.test(expectedFingerprint || '')) throw new Error('PROGRESS_ROSTER_PREVIEW_REQUIRED');
  return withTransaction(pool, async client => {
    // Advisory lock đặt trước khi đọc để lần chạy đồng thời thấy mã vừa commit.
    await lockPortalRosterClass(client,classId);
    const members = (await client.query(sourceMembers,[classId])).rows;
    const fingerprint = memberHash(members);
    if (members.length !== expectedCount || members.some(row => row.source_run_id !== sourceRunId)) {
      throw new Error('PROGRESS_ROSTER_SOURCE_CHANGED');
    }
    if (apply && fingerprint !== expectedFingerprint) throw new Error('PROGRESS_ROSTER_SOURCE_CHANGED');
    const studentIds = members.map(row => row.student_id);
    const refs=await existingPortalRefs(client,classId,studentIds);
    const existing = (await client.query(`SELECT erp_student_contact_id::text AS student_id
      FROM learning.class_student_public_ref WHERE erp_course_class_id=$1::bigint
        AND erp_student_contact_id=ANY($2::bigint[])`,[classId,studentIds])).rows.length;
    const report = {classId,sourceRunId,fingerprint,eligible:members.length,existing,planned:members.length-existing};
    if (!apply) return report;
    const {inserted,readback}=await persistPortalRefs(client,classId,studentIds,refs);
    const latest = (await client.query(sourceMembers,[classId])).rows;
    if (latest.some(row => row.source_run_id !== sourceRunId) || memberHash(latest) !== fingerprint) {
      throw new Error('PROGRESS_ROSTER_READBACK_MISMATCH');
    }
    return {...report,inserted,verified:readback.length};
  });
}
