import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createLearningRouter } from '../src/learning-routes.js';
import { createProgressLinkCipher } from '../src/learning-journey-comments.js';
import { createLearningService } from '../src/learning-service.js';
import { poolFrom, setupDatabase } from './journey-comment-fixture.js';

const classId = '2139';
const studentRef = '60000000-0000-4000-8000-000000000001';
const reviewer = { email: 'teacher@example.test', displayName: 'Giảng viên thử', canAccessAllClasses: false };
const lesson = { classId, studentRef, sessionNumber: 21, reviewer };
const withdrawnLesson = { ...lesson, sessionNumber: 22 };

async function seedPortalAssignments(database) {
  for (const name of ['202610070001_student_journey_comments', '202610220001_assignment_management',
    '202611020001_teacher_comment_drafts', '202611040001_form_assignment_portal_target']) {
    const migration = new URL('../ops/learning-migrations/' + name + '.sql', import.meta.url);
    await database.exec(await readFile(migration, 'utf8'));
  }
  await database.exec(`
    CREATE TABLE IF NOT EXISTS learning.form_draft_class_lock(erp_course_class_id bigint PRIMARY KEY);
    WITH template AS (
      INSERT INTO learning.form_template (title, kind, created_by_email)
      VALUES ('Lesson 21', 'mixed', 'teacher@example.test') RETURNING id
    )
    INSERT INTO learning.form_version (id, template_id, version, public_definition, definition_hash, status, created_by_email, approved_by_email, published_at)
    SELECT '50000000-0000-4000-8000-000000000001', id, 1, '{}', repeat('a', 64), 'published', 'teacher@example.test', 'teacher@example.test', now()
    FROM template;
    INSERT INTO learning.form_assignment (id, form_version_id, erp_course_class_id, class_name_snapshot, session_number, title, status, created_by_email)
    VALUES
      ('50000000-0000-4000-8000-000000000021', '50000000-0000-4000-8000-000000000001', 2139, 'IC2139', 21, 'Lesson 21', 'published', 'teacher@example.test'),
      ('50000000-0000-4000-8000-000000000022', '50000000-0000-4000-8000-000000000001', 2139, 'IC2139', 22, 'Lesson 21', 'retired', 'teacher@example.test');
    INSERT INTO learning.form_assignment_portal_target (assignment_id, portal_session_id, starts_at, attendance_fingerprint)
    VALUES
      ('50000000-0000-4000-8000-000000000021', 36252, '2026-12-02 19:00:00', 'fixture'),
      ('50000000-0000-4000-8000-000000000022', 36253, '2026-12-04 19:00:00', 'fixture');
  `);
}

const earlierLessons = Array.from({ length: 20 }, (_, index) => {
  const date = '2026-11-' + String(index + 1).padStart(2, '0');
  return { erpSessionId: String(36000 + index), date, startsAt: date + ' 19:00:00',
    endsAt: date + ' 21:30:00', statusCode: 1 };
});
const portalSchedule = {
  classId,
  sessions: [...earlierLessons,
    { erpSessionId: '36252', date: '2026-12-02', startsAt: '2026-12-02 19:00:00', endsAt: '2026-12-02 21:30:00', statusCode: 1 },
    { erpSessionId: '36253', date: '2026-12-04', startsAt: '2026-12-04 19:00:00', endsAt: '2026-12-04 21:30:00', statusCode: 0 }]
};

test('Ca IC2310 giả lập: nhận xét không cần kế hoạch khi phiếu còn hiệu lực và đúng mã Portal', async t => {
  const { database } = await setupDatabase();
  t.after(() => database.close());
  await seedPortalAssignments(database);
  const pool = poolFrom(database);
  const service = createLearningService({
    pool, journeyCommentsEnabled: true, commentPortalSessionForClass: () => true,
    portalFirstForClass: () => true, portalAssignmentReader: async () => portalSchedule,
    progressLinkCipher: createProgressLinkCipher({ keys: { v1: Buffer.alloc(32, 17).toString('base64') } })
  });

  assert.equal((await database.query('SELECT * FROM learning.class_journey_plan')).rows.length, 0);
  const editor = await service.getSessionCommentEditor(lesson);
  assert.equal(editor.sessionNumber, 21);
  assert.equal(editor.comment, null);
  await assert.rejects(() => service.getSessionCommentEditor(withdrawnLesson), { httpStatus: 409 });

  const draft = await service.saveSessionCommentDraft({
    ...lesson, noteText: 'Nhận xét thử', expectedRevision: 0, expectedDraftRevision: 0, operationId: randomUUID()
  });
  const overview=await service.getCourseOverview({classId,reviewer});
  const own=overview.students.find(s=>s.studentRef===studentRef);
  assert.equal(own.cells.find(c=>c.sessionNumber===21).hasOwnDraft,true);
  assert.equal(JSON.stringify(overview).includes('Nhận xét thử'),false);
  const publish = {
    ...lesson, noteText: 'Nhận xét thử', expectedRevision: 0, expectedDraftRevision: draft.revision, operationId: randomUUID()
  };
  const sent = await service.sendSessionComment(publish);
  assert.equal(sent.revision, 1);
  assert.equal((await service.sendSessionComment(publish)).replayed, true);
  assert.equal((await service.getSessionCommentHistory(lesson)).length, 1);
  const link = await service.resolveStudentProgressLink({ ...lesson, operationId: randomUUID() });
  const journey = await service.getStudentCourseJourney({ accessToken: link.accessToken });
  const actual = journey.sessions.find(item => item.erpSessionId === '36252');
  assert.equal(JSON.stringify(journey).includes('hasOwnDraft'),false);
  assert.equal(actual?.sessionComment?.noteText, 'Nhận xét thử');
  const sentView=await service.getCourseOverview({classId,reviewer});
  assert.ok(!sentView.students.some(student=>student.cells.some(cell=>cell.hasOwnDraft)));
  assert.equal(journey.sessions.some(item => item.erpSessionId !== '36252' && item.sessionComment), false);

  const effects = await database.query(`SELECT
    (SELECT count(*) FROM learning.submission)::int AS submissions,
    (SELECT count(*) FROM learning.attendance_event)::int AS attendance,
    (SELECT count(*) FROM learning.outbox_job)::int AS outbox`);
  assert.deepEqual(effects.rows[0], { submissions: 0, attendance: 0, outbox: 0 });
});

test('API keeps the pinned target and rejects new writes if the schedule changes', async t => {
  const { database } = await setupDatabase();
  t.after(() => database.close());
  await seedPortalAssignments(database);
  const pool = poolFrom(database);
  const current = structuredClone(portalSchedule);
  let portalOffline = false;
  const events = [];
  const app = express();
  app.use(express.json());
  app.use('/api/learning', createLearningRouter({
    pool, journeyCommentsEnabled: true, commentPortalSessionClassIds: classId, portalFirstClasses: classId,
    logger: { info: value => events.push(JSON.parse(value)) },
    portalAssignmentScheduleReader: async () => {
      if (portalOffline) throw new Error('Portal temporarily unavailable');
      return current;
    },
    progressLinkKeys: { v1: Buffer.alloc(32, 17).toString('base64') },
    authenticate(req, _res, next) { req.reviewer = reviewer; next(); }
  }));
  const root = '/api/learning/teacher/session-comments';
  const target = { classId, studentRef, sessionNumber: 21,
    assignmentId: '50000000-0000-4000-8000-000000000021', portalSessionId: '36252' };
  const editor = await request(app).get(root + '/editor').query(target);
  assert.equal(editor.status, 200, JSON.stringify(editor.body));
  assert.equal(editor.headers['cache-control'], 'no-store');
  const wrong = await request(app).get(root + '/editor').query({ ...target, portalSessionId: '36253' });
  assert.equal(wrong.status, 409);
  const body = { ...target, noteText: 'Lượt gửi thử', expectedRevision: 0, expectedDraftRevision: 0, operationId: randomUUID() };
  assert.equal((await request(app).post(root + '/send').send(body)).status, 200);
  portalOffline = true;
  const replay = await request(app).post(root + '/send').send(body);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.comment.replayed, true);
  const history = await request(app).get(root + '/history').query(target);
  assert.equal(history.status, 200);
  assert.equal(history.body.history.length, 1);
  const rejected = await request(app).post(root + '/send').send({
    ...body, operationId: randomUUID(), expectedRevision: 1
  });
  assert.equal(rejected.status, 503);
  portalOffline = false;
  current.sessions.find(session => session.erpSessionId === '36252').statusCode = 2;
  const cancelled = await request(app).post(root + '/send').send({
    ...body, operationId: randomUUID(), expectedRevision: 1
  });
  assert.equal(cancelled.status, 409);
  const hidden = await request(app).post(root + '/delete').send({
    ...target, operationId: randomUUID(), expectedRevision: 1
  });
  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.comment.visibility, 'hidden');
  const { rows: saved } = await database.query('SELECT visibility, revision FROM learning.student_session_comment');
  assert.deepEqual(saved, [{ visibility: 'hidden', revision: 2 }]);
  const decisions = events.filter(event => event.type === 'progress_log_comment_session');
  assert.ok(decisions.some(event => event.operation === 'write' && event.status === 'verified' && event.scheduleCheckedAt));
  assert.ok(decisions.some(event => event.reason === 'COMMENT_SESSION_SCHEDULE_UNAVAILABLE'));
  assert.ok(decisions.some(event => event.reason === 'COMMENT_SESSION_TARGET_UNVERIFIED'));
  assert.ok(decisions.every(event => !JSON.stringify(event).includes(body.noteText)
    && !JSON.stringify(event).includes(studentRef)));
});

test('A note sent before worksheet delivery keeps its storage number through Portal renumbering', async t => {
  const { database } = await setupDatabase();
  t.after(() => database.close());
  await seedPortalAssignments(database);
  for (const name of ['202610010001_progress_log_form_drafts', '202612030010_comment_portal_sessions']) {
    const migration = new URL('../ops/learning-migrations/' + name + '.sql', import.meta.url);
    await database.exec(await readFile(migration, 'utf8'));
  }
  const pool = poolFrom(database);
  const schedule = structuredClone(portalSchedule);
  const slot = { erpSessionId: '36254', date: '2026-12-05', startsAt: '2026-12-05 19:00:00',
    endsAt: '2026-12-05 21:30:00', statusCode: 1 };
  schedule.sessions.push(slot);
  const service = createLearningService({
    pool, journeyCommentsEnabled: true, commentPortalSessionForClass: () => true,
    portalFirstForClass: () => true, portalAssignmentReader: async () => schedule,
    progressLinkCipher: createProgressLinkCipher({ keys: { v1: Buffer.alloc(32, 17).toString('base64') } })
  });
  const target = { classId, studentRef, reviewer, sessionNumber: 23, portalSessionId: slot.erpSessionId };
  assert.equal((await service.getSessionCommentEditor(target)).comment, null);
  // The retired worksheet is blocked, but the real Portal lesson is still valid.
  const archived = { ...withdrawnLesson, portalSessionId: '36253' };
  assert.equal((await service.getSessionCommentEditor(archived)).comment, null);
  await assert.rejects(() => service.getSessionCommentEditor({
    ...archived, assignmentId: '50000000-0000-4000-8000-000000000022'
  }), { httpStatus: 409 });
  assert.equal((await database.query('SELECT * FROM learning.comment_portal_session')).rows.length, 0);
  const sent = await service.sendSessionComment({
    ...target, noteText: 'Buổi chưa có phiếu', expectedRevision: 0, expectedDraftRevision: 0, operationId: randomUUID()
  });
  assert.equal(sent.revision, 1);
  const { rows } = await database.query('SELECT portal_session_id::text, session_number FROM learning.comment_portal_session');
  assert.deepEqual(rows, [{ portal_session_id: slot.erpSessionId, session_number: 23 }]);

  schedule.sessions.push({ erpSessionId: '36255', date: '2026-12-05', startsAt: '2026-12-05 15:00:00',
    endsAt: '2026-12-05 17:30:00', statusCode: 1 });
  assert.equal((await service.getSessionCommentEditor(target)).comment.noteText, sent.noteText);
  await assert.rejects(() => service.getSessionCommentEditor({ ...target, portalSessionId: '36255' }), { httpStatus: 409 });
  await database.query(`INSERT INTO learning.class_journey_plan
    (erp_course_class_id,total_sessions,revision,confirmed_by_email)
    VALUES (2139,22,1,'teacher@example.test')`);
  assert.equal((await service.getSessionCommentHistory(target)).length, 1);
  const link = await service.resolveStudentProgressLink({ ...target, operationId: randomUUID() });
  const journey = await service.getStudentCourseJourney({ accessToken: link.accessToken });
  const actual = journey.sessions.find(item => item.erpSessionId === slot.erpSessionId);
  assert.equal(actual?.sessionNumber, 23);
  assert.equal(actual?.portalSessionNumber, 24);
  assert.equal(actual?.sessionComment?.noteText, sent.noteText);

  const rolledBack = createLearningService({ pool, journeyCommentsEnabled: true,
    portalFirstForClass: () => true, portalAssignmentReader: async () => schedule });
  assert.equal((await rolledBack.getSessionCommentEditor(target)).comment.noteText, sent.noteText);
  await assert.rejects(() => rolledBack.sendSessionComment({ ...target, expectedRevision:1, expectedDraftRevision:0,
    noteText:'Tab chưa tải lại', operationId:randomUUID() }), { code:'COMMENT_PORTAL_SESSION_DISABLED' });
  assert.equal((await rolledBack.getSessionCommentHistory(target)).length, 1);
});
