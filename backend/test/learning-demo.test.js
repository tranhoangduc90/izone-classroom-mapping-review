import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { parseFormDefinition, parseFormGradingKey } from '../src/learning-contracts.js';
import { sha256, stableStringify } from '../src/learning-domain.js';
import { createLearningDemoApp, createPGlitePool, initializeLearningDemoDatabase } from '../src/learning-demo.js';
import { createLearningFormLibrary } from '../src/learning-form-library.js';
import { createLearningDemoGrant, createLearningLibraryDemoGrant, verifyLearningDemoGrant } from '../src/learning-demo-grant.js';
import { createLearningRouter } from '../src/learning-routes.js';
import { fetchLearningDemoSourceSql, insertLearningAssignmentSql,
  listLearningTeacherOptionsSql } from '../src/learning-sql.js';
import express from 'express';
import { buildIc2305Session4Definition, buildIc2305Session4GradingKey } from '../src/learning-templates/ic2305-session4-listening1-speaking2.js';
import { buildIc2305Writing1Definition } from '../src/learning-templates/ic2305-entrance-writing1.js';
import { buildIc2304Session2SpeakingDefinition,
  buildIc2304Session2SpeakingGradingKey } from '../src/learning-templates/ic2304-session2-speaking.js';

const origin = 'https://tranhoangduc90.github.io';
const sourceTokenA = '90000000-0000-4000-8000-000000000001';
const sourceTokenB = '90000000-0000-4000-8000-000000000002';
const sourceTokenC = '90000000-0000-4000-8000-000000000003';
const demoHeaders = { origin, 'x-progress-log-demo': '1' };
const grantSecret = 'preview-grant-secret-for-tests-0123456789';
function grantFor(token, source) {
  return createLearningDemoGrant({ assignmentId: source.sourceAssignmentId,
    publicToken: token, definitionHash: source.definitionHash, secret: grantSecret });
}

function sources() {
  const writing = buildIc2305Writing1Definition();
  const shortDefinition = parseFormDefinition({
    ...writing,
    kind: 'reflection',
    blocks: [{ ...writing.blocks[0], items: writing.blocks[0].items.slice(0, 2) }]
  });
  const shortKey = parseFormGradingKey({
    schemaVersion: 'FormGradingKeyV1', formVersionId: shortDefinition.formVersionId,
    graderVersion: 1, items: {}, groups: {}
  });
  const session4 = buildIc2305Session4Definition();
  const session2 = buildIc2304Session2SpeakingDefinition();
  return new Map([
    [sourceTokenA, {
      sourceAssignmentId: 'a0000000-0000-4000-8000-000000000001',
      title: shortDefinition.title, className: 'Lớp kiểm thử A', sessionNumber: 4,
      courseCode: 'ic23', definition: shortDefinition, gradingKey: shortKey,
      blockReleases: [{ blockId: shortDefinition.blocks[0].blockId, status: 'locked' }],
      answerReleaseOverride: 'immediate',
      definitionHash: sha256(stableStringify(shortDefinition))
    }],
    [sourceTokenB, {
      sourceAssignmentId: 'a0000000-0000-4000-8000-000000000002',
      title: session4.title, className: 'Lớp kiểm thử B', sessionNumber: 5,
      courseCode: 'ic23', definition: session4, gradingKey: buildIc2305Session4GradingKey(),
      definitionHash: sha256(stableStringify(session4))
    }],
    [sourceTokenC, {
      sourceAssignmentId: 'a0000000-0000-4000-8000-000000000003',
      title: session2.title, className: 'Lớp kiểm thử C', sessionNumber: 2,
      courseCode: 'ic23', definition: session2,
      gradingKey: buildIc2304Session2SpeakingGradingKey(['A', 'A', 'A', 'A', 'A']),
      definitionHash: sha256(stableStringify(session2))
    }]
  ]);
}

test('Kho chung: khoảng trắng trong phương án không làm hỏng bản thử hoặc đổi snapshot', async () => {
  const definition = parseFormDefinition({
    schemaVersion: 'FormDefinitionV1', formVersionId: crypto.randomUUID(), title: 'Phiếu kiểm thử',
    kind: 'mixed', courseCode: '56', answerReleasePolicy: 'hidden',
    blocks: [{
      blockId: crypto.randomUUID(), checkpoint: 1, title: 'Listening', items: [{
        itemFamilyId: crypto.randomUUID(), itemVersionId: crypto.randomUUID(),
        position: 1, kind: 'survey', prompt: 'Chọn một phương án', required: true,
        interactionType: 'single_choice', layoutType: 'choice_cards',
        pedagogicalTypeCode: 'multiple_choice', graderType: 'none', maxScore: 0,
        options: [{ id: 'A', label: 'Phương án A' }, { id: 'G', label: 'Phương án G' }],
        skillCodes: ['listening'], evidenceSource: 'student_self_report'
      }]
    }]
  });
  const item = definition.blocks[0].items[0];
  item.options[1].label = '  Phương án G  ';
  const gradingKey = parseFormGradingKey({
    schemaVersion: 'FormGradingKeyV1', formVersionId: definition.formVersionId, graderVersion: 1
  });
  const snapshotHash = sha256(stableStringify({ definition, gradingKey }));
  const row = { id: crypto.randomUUID(), public_definition: definition, private_definition: gradingKey,
    content_hash: snapshotHash, source_revision: 21, course_code: '56' };
  const reviewer = { email: 'teacher@example.test' };
  const library = createLearningFormLibrary({ pool: { async query(sql) {
    if (sql.includes('mapping.reviewer_account')) return { rowCount: 1, rows: [reviewer] };
    assert.match(sql, /FROM learning\.form_library_entry/);
    return { rows: [row] };
  } } });
  const preview = await library.previewInfo({ id: row.id, reviewer });
  const grant = createLearningLibraryDemoGrant({ entry: preview, reviewer, secret: grantSecret });
  const fixture = process.env.PROGRESS_LOG_PREVIEW_FIXTURE_URL;
  const url = fixture ? new URL(fixture) : null;
  if (url) {
    assert.equal(url.protocol, 'postgresql:');
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.port, '16547');
    assert.equal(url.pathname, '/progress_log_preview_fixture');
  }
  const database = url ? new pg.Pool({ connectionString: url.toString() }) : new PGlite();
  try {
    await initializeLearningDemoDatabase(url ? { query: (...args) => database.query(...args), exec: sql => database.query(sql) } : database);
    const app = createLearningDemoApp({ pool: url ? database : createPGlitePool(database), allowedOrigin: origin,
      grantSecret, fetchSource: async ({ grant: signed }) => library.demoSource({
        grant: verifyLearningDemoGrant(signed, grantSecret)
      }) });
    const run = await request(app).post('/api/demo/runs').set(demoHeaders).send({ grant }).expect(201);
    const opened = await request(app).post('/api/learning/assignments/open').set(demoHeaders)
      .send({ publicToken: run.body.run.publicToken }).expect(200);
    assert.equal(opened.body.assignment.definition.blocks[0].items[0].options[1].label, 'Phương án G');
    assert.equal(preview.contentHash, snapshotHash);
    assert.equal(item.options[1].label, '  Phương án G  ');
    assert.equal(sha256(stableStringify({ definition, gradingKey })), snapshotHash);
  } finally {
    if (url) await database.end();
    else await database.close();
  }
});

test('bản thử tự tạo từ ba kiểu phiếu, cô lập giảng viên và đặt lại an toàn', async () => {
  const database = new PGlite();
  try {
    await initializeLearningDemoDatabase(database);
    const pool = createPGlitePool(database);
    const catalog = sources();
    const app = createLearningDemoApp({ pool, allowedOrigin: origin, grantSecret,
      fetchSource: async token => {
        if (!catalog.has(token)) throw new Error('Không có phiếu nguồn.');
        return catalog.get(token);
      }
    });
    await request(app).post('/api/demo/runs').set(demoHeaders)
      .send({ sourceToken: sourceTokenA }).expect(403);
    const mismatchedGrant = createLearningDemoGrant({ assignmentId: crypto.randomUUID(),
      publicToken: sourceTokenA, definitionHash: catalog.get(sourceTokenA).definitionHash,
      secret: grantSecret });
    await request(app).post('/api/demo/runs').set(demoHeaders)
      .send({ grant: mismatchedGrant }).expect(409);
    const noRun = await pool.query(`SELECT count(*)::int AS n FROM learning_demo.run`);
    assert.equal(noRun.rows[0].n, 0);
    const first = await request(app).post('/api/demo/runs').set(demoHeaders)
      .send({ grant: grantFor(sourceTokenA, catalog.get(sourceTokenA)) }).expect(201);
    const second = await request(app).post('/api/demo/runs').set(demoHeaders)
      .send({ grant: grantFor(sourceTokenB, catalog.get(sourceTokenB)) }).expect(201);
    const third = await request(app).post('/api/demo/runs').set(demoHeaders)
      .send({ grant: grantFor(sourceTokenC, catalog.get(sourceTokenC)) }).expect(201);
    assert.notEqual(first.body.run.publicToken, sourceTokenA);
    assert.notEqual(first.body.run.publicToken, second.body.run.publicToken);
    const thirdForm = await request(app).post('/api/learning/assignments/open').set(demoHeaders)
      .send({ publicToken: third.body.run.publicToken }).expect(200);
    assert.equal(thirdForm.body.assignment.definition.blocks.length, 3);
    assert.equal(thirdForm.body.assignment.roster.length, 3);

    const opened = await request(app).post('/api/learning/assignments/open').set(demoHeaders)
      .send({ publicToken: first.body.run.publicToken }).expect(200);
    assert.equal(opened.body.assignment.roster.length, 3);
    assert.ok(opened.body.assignment.roster.every(student => student.name.startsWith('Học viên mẫu')));
    assert.equal(opened.body.assignment.class.name, 'Lớp kiểm thử A · bản thử');
    assert.equal(opened.body.assignment.definition.blocks.length, 1);
    assert.equal(opened.body.assignment.blockReleases[0].status, 'locked');
    assert.equal(JSON.stringify(opened.body).includes('gradingKey'), false);
    const sourceReadback = await pool.query(fetchLearningDemoSourceSql, [first.body.run.publicToken]);
    assert.equal(sourceReadback.rows.length, 1);
    assert.equal(sourceReadback.rows[0].definition_hash, opened.body.assignment.definitionHash);
    assert.equal(JSON.stringify(sourceReadback.rows[0]).includes('Học viên mẫu'), false);

    const teacherA = { ...demoHeaders, 'x-demo-teacher-token': first.body.run.teacherToken };
    await request(app).post('/api/demo/runs/open-blocks').set(teacherA).send({}).expect(200);
    const afterOpen = await request(app).post('/api/learning/assignments/open').set(demoHeaders)
      .send({ publicToken: first.body.run.publicToken }).expect(200);
    assert.equal(afterOpen.body.assignment.blockReleases[0].status, 'open');
    const options = await request(app).get('/api/learning/teacher/options').set(teacherA).expect(200);
    assert.equal(options.body.assignments.length, 1);
    await request(app).get(`/api/learning/teacher/dashboard?assignment=${second.body.run.assignmentId}`)
      .set(teacherA).expect(404);

    const studentRef = opened.body.assignment.roster[0].studentRef;
    const started = await request(app).post('/api/learning/attempts/start').set(demoHeaders).send({
      publicToken: first.body.run.publicToken, studentRef,
      clientIdempotencyKey: crypto.randomUUID(), identityConfirmed: true
    }).expect(201);
    const responses = Object.fromEntries(opened.body.assignment.definition.blocks[0].items.map(item =>
      [item.itemVersionId, 'Câu trả lời thử']));
    await request(app).patch('/api/learning/attempts/draft').set(demoHeaders).send({
      attemptToken: started.body.attempt.attemptToken, revision: 1,
      definitionHash: opened.body.assignment.definitionHash, responses
    }).expect(200);
    const submitted = await request(app).post('/api/learning/attempts/submit').set(demoHeaders).send({
      attemptToken: started.body.attempt.attemptToken,
      submissionId: crypto.randomUUID(), definitionHash: opened.body.assignment.definitionHash,
      draftRevision: 1, responses
    }).expect(200);
    assert.equal(submitted.body.receipt.completeness, 'complete');
    const feedback = await request(app).put('/api/learning/teacher/session-feedback').set(teacherA).send({
      assignmentId: first.body.run.assignmentId, studentRef,
      noteText: 'Speaking: em đã nói rõ ý chính.', expectedRevision: 0,
      operationId: crypto.randomUUID()
    }).expect(200);
    assert.equal(feedback.body.feedback.revision, 1);
    const accessToken = crypto.randomBytes(32).toString('base64url');
    // Link legacy đã phát trước khi nâng cấp: kiểm reset vô hiệu hóa đúng link đó.
    await pool.query(`INSERT INTO learning.student_progress_access
      (id,erp_course_class_id,student_ref,token_hash,status,expires_at,created_by_email,operation_key,idempotency_key)
      SELECT gen_random_uuid(),erp_course_class_id,$2::uuid,$3,'active',now()+interval '1 day',$4,
        gen_random_uuid()::text,gen_random_uuid()::text
      FROM learning.form_assignment WHERE id=$1::uuid`,[
      first.body.run.assignmentId,studentRef,crypto.createHash('sha256').update(accessToken).digest('hex'),
      'teacher-a@example.test']);
    const journey = await request(app).post('/api/learning/student/course-journey').set(demoHeaders)
      .send({ accessToken }).expect(200);
    assert.equal(journey.body.journey.sessions.find(session => session.sessionNumber === 4)
      .teacherSessionFeedback.noteText,
      'Speaking: em đã nói rõ ý chính.');

    const reset = await request(app).post('/api/demo/runs/reset').set(teacherA).send({}).expect(201);
    assert.notEqual(reset.body.run.publicToken, first.body.run.publicToken);
    await request(app).get('/api/learning/teacher/options').set(teacherA).expect(401);
    await request(app).post('/api/learning/assignments/open').set(demoHeaders)
      .send({ publicToken: first.body.run.publicToken }).expect(404);
    const expired = await request(app).post('/api/demo/runs').set(demoHeaders)
      .send({ runToken: first.body.run.publicToken }).expect(410);
    assert.equal(expired.body.error, 'DEMO_RUN_EXPIRED');
    await request(app).post('/api/learning/student/course-journey').set(demoHeaders)
      .send({ accessToken }).expect(404);
    await request(app).post('/api/learning/student/course-journey').set(demoHeaders)
      .send({ publicToken: first.body.run.publicToken, studentRef, identityConfirmed: true,
        includeSkills: true }).expect(404);

    await request(app).post('/api/demo/runs/draft').set(demoHeaders)
      .send({ source: catalog.get(sourceTokenA) }).expect(404);
  } finally { await database.close(); }
});

test('cổng nguồn chỉ trả nội dung cho khóa máy chủ, không trả roster', async () => {
  const source = sources().get(sourceTokenA);
  const app = express();
  app.use(express.json());
  app.use('/api/learning', createLearningRouter({
    pool: { query: async () => ({ rowCount: 1, rows: [{
      source_assignment_id: crypto.randomUUID(), class_name: source.className,
      course_code: source.courseCode, session_number: source.sessionNumber,
      title: source.title, definition_hash: source.definitionHash,
      public_definition: source.definition, private_definition: source.gradingKey,
      roster: [{ name: 'Không được xuất' }]
    }] }) },
    authenticate: (_req, _res, next) => next(),
    demoSourceSecret: 'a'.repeat(40)
  }));
  await request(app).post('/api/learning/assignments/demo-source')
    .set('x-learning-demo-source', 'wrong').send({ publicToken: sourceTokenA }).expect(404);
  const output = await request(app).post('/api/learning/assignments/demo-source')
    .set('x-learning-demo-source', 'a'.repeat(40))
    .send({ publicToken: sourceTokenA }).expect(200);
  assert.equal(JSON.stringify(output.body).includes('Không được xuất'), false);
  assert.equal(output.body.source.definitionHash, source.definitionHash);
  assert.ok(output.body.source.gradingKey);
});

test('vé xem thử bị khóa vào đúng phiếu, đúng phiên bản và hết hạn sau năm phút', () => {
  const source = sources().get(sourceTokenA);
  const grant = grantFor(sourceTokenA, source);
  assert.equal(verifyLearningDemoGrant(grant, grantSecret).assignmentId, source.sourceAssignmentId);
  assert.equal(verifyLearningDemoGrant(`${grant}x`, grantSecret), null);
  assert.equal(verifyLearningDemoGrant(grant, `${grantSecret}wrong`), null);
  const old = createLearningDemoGrant({ assignmentId: source.sourceAssignmentId,
    publicToken: sourceTokenA, definitionHash: source.definitionHash,
    secret: grantSecret, now: Date.now() - 301_000 });
  assert.equal(verifyLearningDemoGrant(old, grantSecret), null);
});

test('dashboard chỉ cấp vé cho giảng viên có quyền lớp của phiếu đã phát hành', async () => {
  const database = new PGlite();
  try {
    await initializeLearningDemoDatabase(database);
    const pool = createPGlitePool(database);
    const source = sources().get(sourceTokenA);
    await pool.query(`INSERT INTO mapping.classroom_course_mapping
      (erp_course_class_id, erp_class_name_snapshot) VALUES (12345, 'Lớp kiểm thử')`);
    await pool.query(`INSERT INTO mapping.reviewer_class_access
      (reviewer_email, erp_course_class_id) VALUES ('allowed@example.invalid', 12345)`);
    const form = await pool.query(`INSERT INTO learning.form_template
      (title, kind, created_by_email) VALUES ($1, $2, $3) RETURNING id::text`,
    [source.title, source.definition.kind, 'allowed@example.invalid']);
    await pool.query(`INSERT INTO learning.form_version
      (id, template_id, version, schema_version, public_definition, definition_hash,
       status, created_by_email, approved_by_email, published_at)
      VALUES ($1::uuid, $2::uuid, 1, 'FormDefinitionV1', $3::jsonb, $4,
        'published', 'allowed@example.invalid', 'approver@example.invalid', now())`,
    [source.definition.formVersionId, form.rows[0].id, JSON.stringify(source.definition), source.definitionHash]);
    const assignment = await pool.query(insertLearningAssignmentSql,
      [source.definition.formVersionId, source.courseCode, '12345', 'Lớp kiểm thử',
        source.sessionNumber, source.title, null, null, 'allowed@example.invalid']);
    const legacyDemo = await pool.query(insertLearningAssignmentSql,
      [source.definition.formVersionId, 'DEMO-56', '12345', 'Lớp kiểm thử',
        source.sessionNumber, `${source.title} · Bản dùng thử cũ`, null, null, 'allowed@example.invalid']);
    const options = await pool.query(listLearningTeacherOptionsSql, ['allowed@example.invalid', false, []]);
    assert.deepEqual(options.rows[0].response.assignments.map(item => item.assignment_id),
      [assignment.rows[0].assignment_id]);
    let reviewer = { email: 'denied@example.invalid', canAccessAllClasses: false };
    const app = express();
    app.use(express.json());
    app.use('/api/learning', createLearningRouter({ pool,
      authenticate: (req, _res, next) => { req.reviewer = reviewer; next(); },
      demoSourceSecret: grantSecret }));
    const body = { assignmentId: assignment.rows[0].assignment_id };
    await request(app).post('/api/learning/teacher/demo-grants').send(body).expect(404);
    reviewer = { email: 'allowed@example.invalid', canAccessAllClasses: false };
    const allowed = await request(app).post('/api/learning/teacher/demo-grants').send(body).expect(200);
    const verified = verifyLearningDemoGrant(allowed.body.grant, grantSecret);
    assert.equal(verified.assignmentId, body.assignmentId);
    assert.equal(verified.publicToken, assignment.rows[0].public_token);
    await pool.query(`INSERT INTO mapping.reviewer_account (email, status)
      VALUES ('progress-admin@example.invalid', 'active')`);
    await pool.query(`INSERT INTO learning.progress_log_admin
      (reviewer_email, status, grant_reference)
      VALUES ('progress-admin@example.invalid', 'active', 'local-test-grant')`);
    reviewer = { email: 'progress-admin@example.invalid', canAccessAllClasses: false };
    await request(app).post('/api/learning/teacher/demo-grants').send(body).expect(200);
    await pool.query(`UPDATE learning.progress_log_admin SET status = 'revoked'
      WHERE reviewer_email = 'progress-admin@example.invalid'`);
    await request(app).post('/api/learning/teacher/demo-grants').send(body).expect(404);
    reviewer = { email: 'allowed@example.invalid', canAccessAllClasses: false };
    await request(app).post('/api/learning/teacher/demo-grants')
      .send({ assignmentId: legacyDemo.rows[0].assignment_id }).expect(404);
    reviewer = { email: 'denied@example.invalid', canAccessAllClasses: false };
    await request(app).post('/api/learning/teacher/demo-grants')
      .send({ assignmentId: crypto.randomUUID() }).expect(404);
  } finally { await database.close(); }
});

test('dịch vụ demo chặn request thiếu dấu hiệu bản thử hoặc sai origin', async () => {
  const database = new PGlite();
  try {
    await initializeLearningDemoDatabase(database);
    const app = createLearningDemoApp({ pool: createPGlitePool(database),
      allowedOrigin: origin, grantSecret, fetchSource: async () => { throw new Error('Không được gọi.'); } });
    await request(app).post('/api/demo/runs').send({ sourceToken: sourceTokenA }).expect(403);
    await request(app).post('/api/demo/runs')
      .set({ 'x-progress-log-demo': '1', origin: 'https://example.invalid' })
      .send({ sourceToken: sourceTokenA }).expect(403);
  } finally { await database.close(); }
});

test('API lớp thật từ chối dấu hiệu demo trước khi truy vấn dữ liệu', async () => {
  let learningQueries = 0;
  const app = createApp({
    config: {
      nodeEnv: 'test', authMode: 'google', googleClientId: 'client-for-test',
      allowedOrigins: new Set([origin]), trustProxyHops: 0,
      learningEnabled: true, learningDemoSourceSecret: 'a'.repeat(40)
    },
    pool: { query: async () => ({ rowCount: 0, rows: [] }) },
    learningPool: { query: async () => { learningQueries += 1; return { rowCount: 0, rows: [] }; } },
    verifyGoogleToken: async () => { throw new Error('Không được gọi.'); }
  });
  const response = await request(app).post('/api/learning/assignments/open')
    .set('x-progress-log-demo', '1').send({ publicToken: sourceTokenA }).expect(403);
  assert.equal(response.body.error, 'DEMO_REQUEST_ON_LIVE_API');
  assert.equal(learningQueries, 0);
});

test('dịch vụ demo từ chối biến một kho learning có sẵn thành kho thử', async () => {
  const database = new PGlite();
  try {
    await database.exec('CREATE SCHEMA learning; CREATE TABLE learning.form_template (id integer);');
    await assert.rejects(initializeLearningDemoDatabase(database),
      /Từ chối biến kho dữ liệu khác thành kho demo/);
  } finally { await database.close(); }
});

test('kho bản thử cũ nhận bảng Journey và phiên bản bảng lớp, giữ nguyên lượt thử qua hai lần mở', async () => {
  const database = new PGlite();
  try {
    await initializeLearningDemoDatabase(database);
    const pool = createPGlitePool(database);
    const source = sources().get(sourceTokenA);
    const app = createLearningDemoApp({ pool, allowedOrigin: origin, grantSecret,
      fetchSource: async () => source });
    await request(app).post('/api/demo/runs').set(demoHeaders)
      .send({ grant: grantFor(sourceTokenA, source) }).expect(201);
    // Reconstruct the previous schema in this test's in-memory PGlite only.
    const before = await database.query('SELECT id FROM learning.form_assignment ORDER BY id');
    assert.ok(before.rows.length > 0);
    await database.exec(`DROP TABLE learning.class_journey_plan;
      DROP FUNCTION learning.capture_live_change() CASCADE;
      DROP FUNCTION learning.record_live_change(uuid,uuid,text[]);
      DROP TABLE learning.assignment_live_change, learning.assignment_live_revision;`);
    await initializeLearningDemoDatabase(database);
    const revisions = () => database.query(
      'SELECT assignment_id AS id,revision::text AS revision FROM learning.assignment_live_revision ORDER BY assignment_id'
    );
    assert.deepEqual((await revisions()).rows, before.rows.map(row => ({ ...row, revision: '0' })));
    await database.query('UPDATE learning.form_assignment SET title=title WHERE id=$1', [before.rows[0].id]);
    assert.equal((await revisions()).rows[0].revision, '0');
    await database.query("UPDATE learning.form_assignment SET title=title || ' v2' WHERE id=$1", [before.rows[0].id]);
    const changed = (await revisions()).rows;
    assert.equal(changed[0].revision, '1');
    await initializeLearningDemoDatabase(database);
    assert.deepEqual((await revisions()).rows, changed);
    const readback = await database.query(`SELECT
      to_regclass('learning.class_journey_plan') AS plan_table,
      (SELECT count(*)::int FROM learning_demo.run) AS run_count`);
    assert.equal(readback.rows[0].plan_table, 'learning.class_journey_plan');
    assert.equal(readback.rows[0].run_count, 1);
    await database.exec('DROP TABLE learning.assignment_live_change;');
    await assert.rejects(initializeLearningDemoDatabase(database), /thiếu một bảng cập nhật/);
    assert.deepEqual((await revisions()).rows, changed);
  } finally { await database.close(); }
});

test('hai tab đặt lại đồng thời chỉ giữ một lượt mới; lượt hết hạn bị khóa', async () => {
  const database = new PGlite();
  try {
    await initializeLearningDemoDatabase(database);
    const pool = createPGlitePool(database);
    const app = createLearningDemoApp({ pool, allowedOrigin: origin, grantSecret,
      fetchSource: async () => sources().get(sourceTokenA) });
    const created = await request(app).post('/api/demo/runs').set(demoHeaders)
      .send({ grant: grantFor(sourceTokenA, sources().get(sourceTokenA)) }).expect(201);
    const teacher = { ...demoHeaders, 'x-demo-teacher-token': created.body.run.teacherToken };
    const attempts = await Promise.all([1, 2].map(() => request(app)
      .post('/api/demo/runs/reset').set(teacher).send({})));
    assert.equal(attempts.filter(item => item.status === 201).length, 1);
    assert.ok([401, 409].includes(attempts.find(item => item.status !== 201).status));
    const newRun = attempts.find(item => item.status === 201).body.run;
    const active = await pool.query(`SELECT count(*)::int AS n FROM learning_demo.run
      WHERE source_token = $1::uuid AND reset_at IS NULL`, [sourceTokenA]);
    assert.equal(active.rows[0].n, 1);
    await request(app).post('/api/demo/runs').set(demoHeaders)
      .send({ runToken: created.body.run.publicToken }).expect(410);
    await pool.query(`UPDATE learning_demo.run SET expires_at = now() - interval '1 second'
      WHERE id = $1::uuid`, [newRun.runId]);
    await request(app).get('/api/learning/teacher/options').set({ ...demoHeaders,
      'x-demo-teacher-token': newRun.teacherToken }).expect(401);
    await request(app).post('/api/demo/runs').set(demoHeaders)
      .send({ runToken: newRun.publicToken }).expect(410);
  } finally { await database.close(); }
});

test('20 giảng viên cùng mở bản thử vẫn có 20 lượt tách biệt', async () => {
  const database = new PGlite();
  try {
    await initializeLearningDemoDatabase(database);
    const pool = createPGlitePool(database);
    const source = sources().get(sourceTokenA);
    const app = createLearningDemoApp({ pool, allowedOrigin: origin, grantSecret,
      fetchSource: async () => source });
    const grant = grantFor(sourceTokenA, source);
    const opened = await Promise.all(Array.from({ length: 20 }, () => request(app)
      .post('/api/demo/runs').set(demoHeaders).send({ grant })));
    assert.ok(opened.every(result => result.status === 201),
      opened.map(result => result.status).join(','));
    assert.equal(new Set(opened.map(result => result.body.run.publicToken)).size, 20);
    const stored = await pool.query(`SELECT count(*)::int AS n FROM learning_demo.run
      WHERE reset_at IS NULL AND expires_at > now()`);
    assert.equal(stored.rows[0].n, 20);
  } finally { await database.close(); }
});

test('old hidden worksheet: score before final, release only to submitted learners, no duplicate attendance',async()=>{
  const database=new PGlite();
  try {
    await initializeLearningDemoDatabase(database);
    const pool=createPGlitePool(database), catalog=sources();
    catalog.get(sourceTokenB).courseCode="56";
    const app=createLearningDemoApp({pool,allowedOrigin:origin,grantSecret,fetchSource:async token=>catalog.get(token)});
    const post=(route,body,status=200,headers=demoHeaders)=>request(app).post('/api/'+route).set(headers).send(body).expect(status);
    const run=async token=>(await post('demo/runs',{grant:grantFor(token,catalog.get(token))},201)).body.run;
    const a=await run(sourceTokenB),other=await run(sourceTokenA);
    const open=async()=>(await post('learning/assignments/open',{publicToken:a.publicToken})).body.assignment;
    const form=await open(),block=form.definition.blocks[1];
    const identity={publicToken:a.publicToken,studentRef:form.roster[0].studentRef,
      identityConfirmed:true,clientIdempotencyKey:crypto.randomUUID()};
    const {attemptToken}= (await post('learning/attempts/start',identity,201)).body.attempt;
    const input={attemptToken,checkpointSubmissionId:crypto.randomUUID(),blockId:block.blockId,
      checkpoint:block.checkpoint,draftRevision:0,definitionHash:form.definitionHash,responses:{},idempotencyKey:crypto.randomUUID()};
    const submit=async()=>(await post('learning/attempts/checkpoints/submit',input,201)).body.checkpointSubmission;
    const first=await submit();
    assert.deepEqual(first.result.parts[0].summary,{scoreEarned:0,maxScore:1});
    assert.deepEqual(first.result.items,[]);
    assert.equal((await submit()).checkpointSubmissionId,first.checkpointSubmissionId);
    const resume=async()=>(await post('learning/attempts/resume',identity)).body.attempt.checkpointSubmissions[0];
    assert.deepEqual((await resume()).result.parts,first.result.parts);
    const release=(who,status=200)=>post('learning/teacher/blocks/answers',
      {assignmentId:a.assignmentId,blockId:block.blockId},status,{...demoHeaders,'x-demo-teacher-token':who.teacherToken});
    await release(other,403);
    assert.equal((await resume()).result.answerRelease,'hidden');
    await release(a);await release(a);
    assert.equal((await open()).blockReleases[1].answersReleased,true);
    assert.equal((await open()).blockReleases[0].answersReleased,false);
    assert.equal(JSON.stringify(await open()).includes('expectedAnswer'),false);
    const after=await resume();
    assert.equal(after.result.answerRelease,'released');
    assert.ok(after.result.items.some(i=>i.expectedAnswer!=null));
    const counts=await pool.query('SELECT (SELECT count(*) FROM learning.checkpoint_submission)::int AS parts,(SELECT count(*) FROM learning.submission)::int AS finals,(SELECT count(*) FROM learning.attendance_record)::int AS attendance');
    assert.deepEqual(counts.rows[0],{parts:1,finals:0,attendance:1});
  }finally{await database.close();}
});

import {fixture as numberedFixture} from './fixtures/numbered-grading.js';

function lesson11(modern=false) {
  const {definition,gradingKey,items}=numberedFixture();
  const id=()=>crypto.randomUUID();
  const exercise=(n,position,skill='listening')=>{
    const item={...items[0],itemFamilyId:id(),itemVersionId:id(),position,skillCodes:[skill],
      interactionConfig:{responseCount:n},maxScore:n,prompt:'Nhóm '+position};
    gradingKey.items[item.itemVersionId]={graderType:'accepted_text_sequence',
      acceptedBySlot:Array.from({length:n},(_,i)=>['word'+i])};
    return item;
  };
  const survey=position=>({...buildIc2305Session4Definition().blocks[0].items[0],
    itemFamilyId:id(),itemVersionId:id(),position,kind:'survey'});
  gradingKey.items={};
  const blocks=[
    {blockId:id(),checkpoint:1,title:'Listening',items:[exercise(1,1),exercise(5,2),exercise(4,3),survey(4),survey(5)]},
    {blockId:id(),checkpoint:2,title:'Reading',items:[exercise(3,6,'reading')]},
    {blockId:id(),checkpoint:3,title:'Speaking',items:[survey(7)]}
  ];
  if(modern){
    blocks[0].releasePolicy='teacher_release';
    blocks[0].items[0].releasePolicy='immediate';
    blocks[0].items[2].releasePolicy='hidden';
    blocks[1].releasePolicy='hidden';
  }
  const form=parseFormDefinition({...definition,kind:'mixed',answerReleasePolicy:'hidden',blocks,
    ...(modern?{answerPolicyVersion:2,courseCode:modern}:{})});
  return {title:form.title,definition:form,definitionHash:sha256(stableStringify(form)),courseCode:'67',
    gradingKey:parseFormGradingKey(gradingKey),sessionNumber:11,
    blockReleases:blocks.map((b,i)=>({blockId:b.blockId,status:i?'locked':'open'}))};
}

for (const modern of [false,'56','67']) test('IC2376 lesson 11: ten slots and two surveys while later parts stay locked '+(modern||'legacy'),async()=>{
  const db=new PGlite();
  try {
    await initializeLearningDemoDatabase(db);
    const pool=createPGlitePool(db), source={...sources().get(sourceTokenB),...lesson11(modern),...(modern?{courseCode:modern}:{})};
    const app=createLearningDemoApp({pool,allowedOrigin:origin,grantSecret,fetchSource:async()=>source});
    const post=async(route,body,status=200,headers=demoHeaders)=>
      (await request(app).post('/api/'+route).set(headers).send(body).expect(status)).body;
    const run=(await post('demo/runs',{grant:grantFor(sourceTokenB,source)},201)).run;
    const teacher={...demoHeaders,'x-demo-teacher-token':run.teacherToken};
    const open=async()=>(await post('learning/assignments/open',{publicToken:run.publicToken})).assignment;
    const form=await open(), [listening,reading]=form.definition.blocks;
    assert.deepEqual(form.blockReleases.map(r=>r.status),['open','locked','locked']);
    const definitionHash=form.definitionHash;
    const attempts=[];
    for(const [index,scoreEarned] of [8,10,0].entries()){
      const identity={publicToken:run.publicToken,studentRef:form.roster[index].studentRef,
        identityConfirmed:true,clientIdempotencyKey:crypto.randomUUID()};
      const {attemptToken}=(await post('learning/attempts/start',identity,201)).attempt;
      const responses=Object.fromEntries(listening.items.slice(0,3).map(item=>[item.itemVersionId,
        Array.from({length:item.maxScore},(_,i)=>index===2?'wrong':'word'+i)]));
      if(!index) responses[listening.items[1].itemVersionId].splice(1,2,'wrong','');
      const input={attemptToken,checkpointSubmissionId:crypto.randomUUID(),blockId:listening.blockId,
        checkpoint:1,draftRevision:0,definitionHash,responses,idempotencyKey:crypto.randomUUID()};
      const submit=async()=>(await post('learning/attempts/checkpoints/submit',input,201)).checkpointSubmission;
      const first=await submit();
      assert.deepEqual(first.result.parts[0].summary,{scoreEarned,maxScore:10});
      assert.equal(first.result.parts.length,1);
      if(modern){
        assert.deepEqual(first.result.items.map(i=>i.itemVersionId),[listening.items[0].itemVersionId]);
        assert.deepEqual(first.result.parts[0].reviewCounts,{total:3,visible:1,waiting:1,hidden:1});
      }else assert.equal(JSON.stringify(first.result).includes('slotResults'),false);
      assert.equal((await submit()).checkpointSubmissionId,first.checkpointSubmissionId);
      const resume=async()=>(await post('learning/attempts/resume',identity)).attempt.checkpointSubmissions[0];
      assert.deepEqual((await resume()).result.parts,first.result.parts);
      const history=async()=>(await post('learning/student/course-session-detail',
        {publicToken:run.publicToken,studentRef:identity.studentRef,identityConfirmed:true,sessionNumber:11})).detail;
      const partial=await history();
      assert.equal(partial.status,'partial');
      assert.deepEqual(partial.parts,first.result.parts);
      assert.equal(partial.definition.blocks.length,1);
      attempts.push({attemptToken,responses,resume,history});
    }
    assert.deepEqual((await open()).blockReleases.map(r=>r.status),['open','locked','locked']);
    await post('learning/teacher/blocks/answers',{assignmentId:run.assignmentId,blockId:listening.blockId},200,teacher);
    const {attemptToken,responses,resume}=attempts[0];
    assert.equal((await resume()).result.items.flatMap(i=>i.slotResults||[]).length,modern?6:10);
    if(modern){
      const preview=opened=>post('demo/runs/review',{publicToken:run.publicToken,opened},200,teacher);
      await preview(false);
      assert.equal((await resume()).result.items.length,1);
      await preview(true);
      assert.equal((await resume()).result.items.length,2);
      await preview(false);
    }
    await post('demo/runs/open-blocks',{},200,teacher);
    responses[reading.items[0].itemVersionId]=['word0','word1','wrong'];
    const submission={attemptToken,submissionId:crypto.randomUUID(),definitionHash,draftRevision:0,responses};
    const final=(await post('learning/attempts/submit',submission)).result;
    assert.deepEqual(final.parts.map(p=>p.summary),[{scoreEarned:8,maxScore:10},{scoreEarned:2,maxScore:3},undefined]);
    assert.equal(final.parts[1].items.length,0);
    assert.deepEqual((await attempts[0].history()).parts,final.parts);
    assert.deepEqual((await post('learning/attempts/result',{attemptToken})).result.parts,final.parts);
    assert.equal((await pool.query('SELECT count(*)::int n FROM learning.attendance_record')).rows[0].n,3);
  }finally{await db.close();}
});
