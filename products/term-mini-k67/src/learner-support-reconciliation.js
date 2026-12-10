import {decideK67LearnerSupport, k67SupportPolicyVersion} from './learner-support-policy.js';

const erpId = /^[1-9]\d{0,18}$/u;
const isErpId = value => typeof value === 'string' && erpId.test(value);
const lockKey = 'learner-support:latest-complete-k67-v1';
const upsert = `
  INSERT INTO assessment_support.k67_classification AS stored
    (policy_version, erp_course_class_id, erp_student_contact_id, decision, source_test, evidence_version)
  VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT (policy_version, erp_course_class_id, erp_student_contact_id) DO UPDATE
  SET decision = EXCLUDED.decision, source_test = EXCLUDED.source_test,
    evidence_version = EXCLUDED.evidence_version, active = true, updated_at = now()
  WHERE (stored.decision, stored.source_test, stored.evidence_version, stored.active)
    IS DISTINCT FROM (EXCLUDED.decision, EXCLUDED.source_test, EXCLUDED.evidence_version, true)`;

const reactivate = `
  UPDATE assessment_support.k67_classification
  SET active = true, updated_at = now()
  WHERE policy_version = $1 AND erp_course_class_id = $2
    AND erp_student_contact_id = $3 AND NOT active`;

const deactivateDeparted = `
  UPDATE assessment_support.k67_classification
  SET active = false, updated_at = now()
  WHERE policy_version = $1 AND erp_course_class_id = $2 AND active
    AND NOT (erp_student_contact_id = ANY($3::bigint[]))`;

const deactivateClosed = `
  UPDATE assessment_support.k67_classification
  SET active = false, updated_at = now()
  WHERE policy_version = $1 AND active
    AND NOT (erp_course_class_id = ANY($2::bigint[]))`;

const legacyDecisions = `
  SELECT erp_student_contact_id::text AS contact_id, decision
  FROM assessment_support.learner_classification
  WHERE test_slug = 'mini-test-lesson-5' AND erp_course_class_id = $1`;

function verifyScope(scope, canaryClassIds) {
  if (scope?.complete !== true || !Array.isArray(scope.activeClassIds) ||
      !scope.activeClassIds.every(isErpId) ||
      new Set(scope.activeClassIds).size !== scope.activeClassIds.length ||
      typeof scope.revision !== 'string' || !scope.revision) {
    throw new Error('K67_SUPPORT_SCOPE_UNVERIFIED');
  }

  if (canaryClassIds === undefined) return scope.activeClassIds;
  if (!Array.isArray(canaryClassIds) || !canaryClassIds.length || !canaryClassIds.every(isErpId) ||
      new Set(canaryClassIds).size !== canaryClassIds.length ||
      !canaryClassIds.every(id => scope.activeClassIds.includes(id))) {
    throw new Error('K67_SUPPORT_CANARY_SCOPE_INVALID');
  }
  return canaryClassIds;
}

function verifyRoster(snapshot, classId, revision) {
  if (snapshot?.classId !== classId || snapshot.scopeRevision !== revision ||
      snapshot.complete !== true || !Array.isArray(snapshot.students)) return null;
  const ids = snapshot.students.map(student => student?.contactId);
  if (!ids.every(isErpId) || new Set(ids).size !== ids.length) return null;
  return ids;
}

async function reconcileClass(client, classId, snapshot, scopeRevision, counts) {
  const ids = verifyRoster(snapshot, classId, scopeRevision);
  if (!ids) {
    counts.unverifiedClasses++;
    return;
  }
  counts.classes++;
  const legacy = new Map((await client.query(legacyDecisions, [classId])).rows.map(row => [row.contact_id, row.decision]));
  counts.deactivated += (await client.query(deactivateDeparted, [k67SupportPolicyVersion, classId, ids])).rowCount;

  for (const student of snapshot.students) {
    counts.members++;
    for (const test of Object.values(student.tests ?? {})) {
      const stage = test.stage ?? test.status;
      if (typeof stage !== 'string') continue;
      counts.observations[stage] = (counts.observations[stage] ?? 0) + 1;
    }
    const result = decideK67LearnerSupport(student.tests);
    if (result.decision === null) {
      counts.unverifiedStudents++;
      // The independently verified roster still permits reading a label from the last
      // successful assessment snapshot after a member rejoins the same class.
      counts.updated += (await client.query(reactivate, [k67SupportPolicyVersion, classId, student.contactId])).rowCount;
      continue;
    }
    if (!result.sourceTest) counts.noCompleteAssessment++;
    counts.byTest[result.sourceTest ?? 'none'] = (counts.byTest[result.sourceTest ?? 'none'] ?? 0) + 1;
    const before = legacy.get(student.contactId) === 'needs_support';
    const after = result.decision === 'needs_support';
    if (before === after) counts.sameAsLegacy++;
    else if (after) counts.gainedSupport++;
    else counts.lostSupport++;
    counts.updated += (await client.query(upsert, [
      k67SupportPolicyVersion, classId, student.contactId, result.decision, result.sourceTest, result.evidenceVersion,
    ])).rowCount;
  }
}

/**
 * readScope obtains the full active K67 roster scope. readClass must bind each
 * response to this scope revision and return authoritative assessments for each
 * exact ERP learner. An unavailable class is represented by an incomplete
 * snapshot. Provider outages must never be translated to an empty verified roster.
 */
export async function reconcileK67Support({
  pool, readScope, readClass, canaryClassIds, expectedAt,
}) {
  const counts = {
    classes: 0, members: 0, noCompleteAssessment: 0, updated: 0, deactivated: 0,
    sameAsLegacy: 0, gainedSupport: 0, lostSupport: 0, unverifiedClasses: 0, unverifiedStudents: 0,
    byTest: {}, observations: Object.create(null),
  };
  const startedAt = new Date().toISOString();
  const client = await pool.connect();
  let committed = false;
  try {
    await client.query('BEGIN');
    const {rows} = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [lockKey]);
    if (!rows[0]?.locked) return {status: 'overlap', expectedAt, startedAt};
    const scope = await readScope();
    const classIds = verifyScope(scope, canaryClassIds);
    for (const classId of classIds) {
      let snapshot;
      try {
        snapshot = await readClass(classId, scope);
      } catch {
        counts.unverifiedClasses++;
        continue;
      }
      await reconcileClass(client, classId, snapshot, scope.revision, counts);
    }
    if (canaryClassIds === undefined) {
      counts.deactivated += (await client.query(deactivateClosed, [k67SupportPolicyVersion, classIds])).rowCount;
    }
    await client.query('COMMIT');
    committed = true;
    return {
      status: counts.unverifiedClasses || counts.unverifiedStudents ? 'partial' : 'ok',
      policy: k67SupportPolicyVersion, expectedAt, startedAt, finishedAt: new Date().toISOString(), ...counts,
    };
  } finally {
    try {
      if (!committed) await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }
}
