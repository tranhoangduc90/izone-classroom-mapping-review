import {
  assignmentPortalSchedule, portalAssignmentStorageNumber, reservedPortalStorageNumbersSql
} from './learning-portal-assignment-schedule.js';

const portalCommentBindingsSql = `SELECT session_number, portal_session_id::text, false AS fixed
  FROM learning.comment_portal_session WHERE erp_course_class_id=$1::bigint`;

export async function readPortalCommentBindings(database, classId) {
  const schema = await database.query("SELECT to_regclass('learning.comment_portal_session')::text AS binding_table");
  return schema.rows[0]?.binding_table ? (await database.query(portalCommentBindingsSql, [classId])).rows : [];
}

export function previewUnassignedCommentSessions(schedule, reservations, bindings) {
  if (schedule.scheduleStale) return [];
  const assignedIds = new Set([
    ...reservations.filter(row => row.fixed && row.assignment_status !== 'retired').map(row => row.portal_session_id),
    ...bindings.map(row => row.portal_session_id)
  ]);
  const preview = [];
  for (const slot of schedule.sessions) {
    if (!slot.proposalEligible || assignedIds.has(slot.erpSessionId)) continue;
    const archived = reservations.filter(row => row.assignment_status === 'retired'
      && row.portal_session_id === slot.erpSessionId);
    const archivedNumbers = new Set(archived.map(row => Number(row.session_number)));
    if (archivedNumbers.size > 1) continue;
    const [archivedNumber] = archivedNumbers;
    if (archivedNumber && [...reservations, ...bindings].some(row =>
      Number(row.session_number) === archivedNumber && ((row.assignment_status && row.assignment_status !== 'retired')
        || (row.portal_session_id && row.portal_session_id !== slot.erpSessionId)))) continue;
    const storage = archivedNumber ?? portalAssignmentStorageNumber(slot, [...reservations, ...bindings, ...preview]);
    if (storage === null || slot.erpSessionNumber > 100) continue;
    preview.push({ session_number: storage, portal_session_id: slot.erpSessionId, fixed: false });
  }
  return preview;
}

export function includeStoredCommentSessions(view, bindings) {
  const existing = new Set(view.sessions.map(session => session.sessionNumber));
  const extra = bindings
    .map(binding => Number(binding.session_number))
    .filter(number => !existing.has(number))
    .map(sessionNumber => ({
      sessionNumber, sessionKind: 'lesson', sessionDate: null, future: false,
      ...(view.students ? { assignments: [], conflict: false } : { assignmentId: null, status: 'no_assignment' })
    }));
  if (!extra.length) return view;
  const sessions = [...view.sessions, ...extra].sort((a, b) => a.sessionNumber - b.sessionNumber);
  if (!view.students) return { ...view, sessions };
  return { ...view, sessions, students: view.students.map(student => ({
    ...student, cells: [...student.cells, ...extra.map(session => ({
      sessionNumber: session.sessionNumber, assignmentId: null, status: 'no_assignment',
      submissionId: null, submittedAt: null, attendanceStatus: null, portalSync: null, testResult: null
    }))].sort((a, b) => a.sessionNumber - b.sessionNumber)
  })) };
}

async function lockStorageClass(database, classId) {
  // Same class row used by worksheet delivery and by the plan writer.
  await database.query('INSERT INTO learning.form_draft_class_lock VALUES ($1::bigint) ON CONFLICT DO NOTHING', [classId]);
  await database.query('SELECT erp_course_class_id FROM learning.form_draft_class_lock WHERE erp_course_class_id=$1::bigint FOR UPDATE', [classId]);
}

async function reserveSlotWithoutAssignment(database, input, schedule, slot, reserve, conflict) {
  // Do not let a response from the calendar override a delivery that has since
  // claimed this lesson or the proposed storage number.
  const assignments = await database.query(`
    SELECT assignment.session_number, assignment.status, target.portal_session_id::text
    FROM learning.form_assignment AS assignment
    LEFT JOIN learning.form_assignment_portal_target AS target ON target.assignment_id=assignment.id
    WHERE assignment.erp_course_class_id=$1::bigint
      AND (assignment.session_number=$2 OR target.portal_session_id=$3::bigint)`,
  [input.classId, input.sessionNumber, slot.erpSessionId]);
  if (assignments.rows.some(row => row.status !== 'retired'
    || row.portal_session_id !== slot.erpSessionId || Number(row.session_number) !== input.sessionNumber)) throw conflict();
  const existing = (await database.query(portalCommentBindingsSql, [input.classId])).rows;
  const binding = existing.find(row => row.portal_session_id === slot.erpSessionId);
  const reservations = binding ? [] : (await database.query(reservedPortalStorageNumbersSql, [input.classId])).rows;
  const candidate = binding ?? previewUnassignedCommentSessions(schedule, reservations, existing)
    .find(row => row.portal_session_id === slot.erpSessionId);
  const number = Number(candidate?.session_number);
  if (number !== input.sessionNumber) throw conflict();
  if (reserve && !binding) {
    await database.query(`INSERT INTO learning.comment_portal_session
      (erp_course_class_id, portal_session_id, session_number) VALUES ($1::bigint, $2::bigint, $3)`,
    [input.classId, slot.erpSessionId, number]);
  }
}

export function createPinnedCommentSessionValidator({ ErrorType, portalAssignmentReader, logger }) {
  const unavailable = () => new ErrorType(
    'COMMENT_SESSION_SCHEDULE_UNAVAILABLE', 'Tạm thời chưa xác minh được lịch buổi học trên Portal.', 503
  );
  const conflict = () => new ErrorType(
    'COMMENT_SESSION_TARGET_UNVERIFIED', 'Chưa xác định được buổi học hợp lệ để nhận xét. Hãy mở lại đúng buổi.', 409
  );

  async function readSchedule(input, fresh) {
    try {
      const raw = await portalAssignmentReader(input.classId, { allowEmpty: true, fresh });
      if (raw.scheduleStale || String(raw.classId) !== String(input.classId)) throw unavailable();
      return assignmentPortalSchedule(input.classId, raw, { portalFirst: true });
    } catch {
      throw unavailable();
    }
  }

  async function verify(database, input, { fresh = false, reserve = false, historical = false } = {}) {
    // Read Portal before locking. Writers then acquire the shared class lock
    // before worksheet rows, matching the order used by worksheet delivery.
    const freshSchedule = reserve ? await readSchedule(input, fresh) : null;
    if (reserve) await lockStorageClass(database, input.classId);
    const { rows } = await database.query(`
      SELECT assignment.id::text, assignment.status, target.portal_session_id::text,
        binding.target_session_id::text AS attendance_session_id, binding.review_required,
        ARRAY(SELECT DISTINCT date_row->>'erpSessionId' FROM jsonb_array_elements(plan.session_dates) AS date_row
          WHERE date_row->>'sessionNumber'=assignment.session_number::text AND date_row ? 'erpSessionId') AS plan_ids
      FROM learning.form_assignment AS assignment
      LEFT JOIN learning.form_assignment_portal_target AS target ON target.assignment_id=assignment.id
      LEFT JOIN learning.portal_attendance_binding AS binding ON binding.assignment_id=assignment.id
      LEFT JOIN learning.class_journey_plan AS plan ON plan.erp_course_class_id=assignment.erp_course_class_id
      WHERE assignment.erp_course_class_id=$1::bigint AND assignment.session_number=$2
      ${reserve ? 'FOR SHARE OF assignment' : ''}`, [input.classId, input.sessionNumber]);
    if (!input.assignmentId && input.portalSessionId && rows.every(row => row.status === 'retired')) {
      if (historical) {
        const bindings = await readPortalCommentBindings(database, input.classId);
        const binding = bindings.find(row => Number(row.session_number) === input.sessionNumber);
        if (binding?.portal_session_id === input.portalSessionId)
          return { portalSessionId: input.portalSessionId, source: 'stored_portal_session' };
      }
      const schedule = freshSchedule ?? await readSchedule(input, fresh);
      const slots = schedule.sessions.filter(slot => slot.erpSessionId === input.portalSessionId);
      if (slots.length !== 1 || !slots[0].proposalEligible) throw conflict();
      await reserveSlotWithoutAssignment(database, input, schedule, slots[0], reserve, conflict);
      return { portalSessionId: input.portalSessionId, source: 'portal_calendar',
        scheduleCheckedAt: schedule.scheduleCheckedAt };
    }
    const assignment = input.assignmentId ? rows.find(row => row.id === input.assignmentId) : rows[0];
    const ids = row => new Set([row.portal_session_id,row.attendance_session_id,...row.plan_ids].filter(Boolean));
    const evidence = assignment ? ids(assignment) : new Set();
    const [portalSessionId] = evidence;
    const conflictingStorage = assignment && rows.some(row =>
      row.id !== assignment.id && (ids(row).size !== 1 || !ids(row).has(portalSessionId)));
    if (!assignment || conflictingStorage || (!input.assignmentId && rows.length !== 1)
      || evidence.size !== 1 || (input.portalSessionId && input.portalSessionId !== portalSessionId)) throw conflict();
    if (historical) return { portalSessionId, source: 'saved_assignment' };
    if (!['published', 'closed'].includes(assignment.status) || assignment.review_required) throw conflict();

    const schedule = freshSchedule ?? await readSchedule(input, fresh);
    const matching = schedule.sessions.filter(slot => slot.erpSessionId === portalSessionId);
    if (matching.length !== 1 || !matching[0].proposalEligible) throw conflict();
    return { portalSessionId, source: 'saved_assignment', scheduleCheckedAt: schedule.scheduleCheckedAt };
  }

  function observe(input, operation, status, details) {
    try {
      logger?.info?.(JSON.stringify({
        type:'progress_log_comment_session', classId:input.classId, sessionNumber:input.sessionNumber,
        operation, status, ...details, serverOccurredAt:new Date().toISOString()
      }));
    } catch { /* Diagnostic logging must not decide whether a comment is saved. */ }
  }

  return async (database, input, options) => {
    const operation = options?.historical ? 'historical' : options?.reserve ? 'write' : 'editor';
    try { observe(input, operation, 'verified', await verify(database, input, options)); }
    catch (error) {
      observe(input, operation, 'rejected', { reason:error instanceof ErrorType ? error.code : 'INTERNAL_ERROR' });
      throw error;
    }
  };
}
