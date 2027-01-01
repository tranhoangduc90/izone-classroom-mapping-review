// Kiểm hành vi thật qua service và PostgreSQL nhiều connection bằng quyền ứng dụng.
// Chỉ fixture loopback được phép; không gọi Portal hoặc tạo bài của lớp thật.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { postgresFixture, publishedFixture } from './learning-postgres-fixture.js';

async function checkpoint(fixture, input, block, key = crypto.randomUUID()) {
  return fixture.service.submitCheckpoint({
    attemptToken: input.attemptToken, checkpointSubmissionId: crypto.randomUUID(),
    blockId: block.blockId, checkpoint: block.checkpoint, draftRevision: 0,
    definitionHash: input.definitionHash, responses: {}, idempotencyKey: key
  });

}
test('Giao bù giữ đủ 24h, nộp phần và cuối không thay điểm danh', async () => {
  const clock = { value: '2026-12-31T16:00:00Z' };
  const fixture = await postgresFixture({ asApplication: true, clock, studentCount: 5 });
  try {
    const { assignment, inputs } = await publishedFixture(fixture);
    const updated = await fixture.pool.query(`UPDATE learning.form_assignment
      SET opens_at=$1::timestamptz, closes_at=$1::timestamptz+interval '24 hours',
          makeup_reason='Fixture' WHERE id=$2`, [clock.value, assignment.assignmentId]);
    assert.equal(updated.rowCount, 1);
    await checkpoint(fixture, inputs[0], assignment.definition.blocks[0]);
    for (const input of inputs.slice(0, 3)) {
      const result = await fixture.service.submit(input);
      assert.equal(result.receipt.attendanceStatus, 'makeup_exempt');
      assert.equal((await fixture.service.submit(input)).replayed, true);
    }
    clock.value = '2027-01-01T15:59:59.999Z';
    assert.equal((await fixture.service.submit(inputs[3])).receipt.attendanceStatus, 'makeup_exempt');
    clock.value = '2027-01-01T16:00:00Z';
    await assert.rejects(() => fixture.service.submit(inputs[4]), {code:'ASSIGNMENT_CLOSED'});
    await assert.rejects(() => fixture.service.overrideAttendance({assignmentId: assignment.assignmentId,
      studentRef: assignment.roster[1].studentRef, status: 'not_eligible', reason: 'Fixture attendance',
      operationKey: crypto.randomUUID(), reviewer: {email: 'teacher@example.test', canAccessAllClasses: false}}));
    const counts = await fixture.pool.query(`SELECT
      (SELECT count(*)::int FROM learning.submission) AS finals,
      (SELECT count(*)::int FROM learning.attendance_record) AS attendance,
      (SELECT count(*)::int FROM learning.attendance_event) AS events,
      (SELECT count(*)::int FROM learning.outbox_job WHERE job_type='sync_portal_attendance') AS jobs`);
    assert.deepEqual(counts.rows[0], { finals: 4, attendance: 0, events: 0, jobs: 0 });
  } finally { await fixture.close(); }
});
