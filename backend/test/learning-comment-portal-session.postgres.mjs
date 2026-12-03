import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { postgresFixture } from './learning-postgres-fixture.js';
import { createLearningFormDraftService } from '../src/learning-form-drafts.js';
import { previewFormImport } from '../src/learning-form-import.js';
import { createLearningService } from '../src/learning-service.js';

test('PostgreSQL: giao phiếu đợi nhận xét chưa commit rồi tái dùng đúng khóa buổi Portal', { timeout: 30000 }, async () => {
  const fixture = await postgresFixture({ asApplication: true, studentCount: 2 });
  let unblock, sending, publishing;
  try {
    for (const name of ['202609160005_publisher_account_lookup', '202610010001_progress_log_form_drafts',
      '202610070001_student_journey_comments', '202610220002_form_library', '202610280001_form_publications',
      '202611020001_teacher_comment_drafts', '202611040001_form_assignment_portal_target',
      '202612030010_comment_portal_sessions']) {
      await fixture.pool.query(await readFile(new URL('../ops/learning-migrations/' + name + '.sql', import.meta.url), 'utf8'));
    }
    await fixture.pool.query(`
      ALTER TABLE mapping.reviewer_account ADD COLUMN role text DEFAULT 'teacher';
      INSERT INTO mapping.erp_class_membership_snapshot
        SELECT erp_course_class_id,erp_student_contact_id FROM mapping.student_mapping_review;
    `);
    const classId = '2139';
    const reviewer = { email: 'teacher@example.test', canAccessAllClasses: false };
    const [student] = (await fixture.pool.query('SELECT public_id::text AS ref FROM mapping.student_mapping_review ORDER BY erp_student_contact_id')).rows;
    const slot = { erpSessionId: '36252', date: '2026-12-02', startsAt: '2026-12-02 19:00:00',
      endsAt: '2026-12-02 21:30:00', statusCode: 1 };
    const options = { pool: fixture.clockPool, portalFirstForClass: () => true,
      portalAssignmentReader: async () => ({ classId, sessions: [slot] }) };
    const drafts = createLearningFormDraftService(options);
    const payload = previewFormImport('type,prompt,skill\nreflection,Kiểm hai giao dịch,speaking').payload;
    payload.definition.courseCode = '56';
    const draft = await drafts.create({ ...payload, classId, sessionNumber: 1, operationId: randomUUID(), reviewer });
    await drafts.approve({ id: draft.id, expectedRevision: 1, expectedHash: draft.contentHash, reviewer });
    const publication = await drafts.publishLibrary({ id: draft.id, expectedRevision: 1, operationId: randomUUID(), reviewer });
    let signal;
    const enteredCommit = new Promise(resolve => { signal = resolve; });
    const gate = new Promise(resolve => { unblock = resolve; });
    const slowPool = { ...fixture.clockPool, async connect() {
      const client = await fixture.clockPool.connect();
      return { release: client.release, async query(sql, params) {
        if (sql.trim() === 'COMMIT') {
          signal();
          await gate;
        }
        return client.query(sql, params);
      } };
    } };
    const service = createLearningService({ ...options, pool: slowPool, journeyCommentsEnabled: true,
      commentPortalSessionForClass: () => true });
    const target = { classId, studentRef: student.ref, sessionNumber: 1, portalSessionId: slot.erpSessionId };
    sending = service.sendSessionComment({ ...target, reviewer, noteText: 'Một mã buổi',
      operationId: randomUUID(), expectedRevision: 0, expectedDraftRevision: 0 });
    await Promise.race([enteredCommit, sending.then(() => assert.fail('Gửi nhận xét chưa dừng ở COMMIT'))]);
    const before = await fixture.pool.query('SELECT count(*)::int AS n FROM learning.comment_portal_session');
    assert.equal(before.rows[0].n, 0, 'Kết nối khác chưa thấy khóa lưu chưa commit');
    publishing = drafts.assignPublication({ id: publication.id, reviewer, operationId: randomUUID(),
      targets: [{ classId, sessionNumber: 1, portalTarget: { id: slot.erpSessionId, startsAt: slot.startsAt } }] });
    let waiting = false;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const locks = await fixture.pool.query(`SELECT 1 FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%learning.form_draft_class_lock%'`);
      if (locks.rowCount) { waiting = true; break; }
      await delay(30);
    }
    assert.equal(waiting, true, 'Lệnh giao phải đợi cùng khóa PostgreSQL của lớp');
    unblock();
    const [comment, delivery] = await Promise.all([sending, publishing]);
    assert.equal(comment.sessionNumber, 1);
    assert.equal(delivery.status, 'success', JSON.stringify(delivery));
    assert.deepEqual((await fixture.pool.query(`SELECT a.session_number, t.portal_session_id::text
      FROM learning.form_assignment a JOIN learning.form_assignment_portal_target t ON t.assignment_id=a.id`)).rows,
    [{ session_number: 1, portal_session_id: '36252' }]);
    assert.deepEqual((await fixture.pool.query(`SELECT COUNT(*)::int AS links,
      (SELECT COUNT(*)::int FROM learning.student_session_comment_revision) AS revisions,
      (SELECT COUNT(*)::int FROM learning.attendance_event) AS attendance,
      (SELECT COUNT(*)::int FROM learning.outbox_job) AS outbox FROM learning.comment_portal_session`)).rows,
    [{ links: 1, revisions: 1, attendance: 0, outbox: 0 }]);
  } finally {
    unblock?.();
    await Promise.allSettled([sending, publishing]);
    await fixture.close();
  }
});
