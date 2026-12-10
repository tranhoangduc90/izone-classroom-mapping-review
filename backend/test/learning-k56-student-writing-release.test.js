import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createLearningTestResultReader } from '../src/learning-test-results.js';
import { combineLearningTestReaders } from '../src/learning-test-current-sources.js';

const classId = '990000567';
const studentRef = '21000000-0000-4000-8000-000000000003';
const attemptId = '21000000-0000-4000-8000-000000000004';
const resultRef = createHash('sha256').update(attemptId).digest('hex');
const now = Date.parse('2026-12-10T08:00:00Z');
const beforeRelease = new Date(now - 119 * 60_000).toISOString();
const released = new Date(now - 120 * 60_000).toISOString();

function createFixture(testSlug, readyAt, taskNumber, writingScore = 6.5) {
  const summary = {
    test_slug: testSlug, title: testSlug, result_json: { reading: { correct: 20, total: 40 } },
    completed_at: new Date(now - 3 * 60 * 60_000), writing_submitted_at: new Date(now - 3 * 60 * 60_000),
    writing_score: writingScore, result_attempt_id: attemptId,
    writing_final: { ready_at: readyAt, [`task_${taskNumber}_score`]: 6.5 },
    writing_task_states: [{ number: taskNumber, status: 'complete' }]
  };
  const detail = {
    attempt_id: attemptId, test_slug: testSlug, completed_at: summary.completed_at,
    writing_ready_at: readyAt, task_number: taskNumber, task_score: 6.5, essay_text: 'bài giả', result_json: {}
  };
  const pool = { async query(sql) { return { rows: [sql.includes('run.essay_text') ? detail : summary] }; } };
  const reader = createLearningTestResultReader({ pool, now: () => now });
  return combineLearningTestReaders([reader]);
}

for (const [testSlug, taskNumber] of [['term-test-1-k56', 2], ['term-test-2-k56', 1]]) {
  test(`${testSlug} chỉ công bố Writing cho học viên sau đúng hai giờ`, async () => {
    const input = { classId, studentRef, testSlug, resultRef };
    const held = createFixture(testSlug, beforeRelease, taskNumber);
    const [studentResult] = await held.readStudent(input);
    assert.deepEqual(studentResult.writing, { status: 'pending', score: null });
    assert.equal(studentResult.reading.correct, 20);
    assert.equal(await held.readWriting({ ...input, studentVisibility: true }), null);
    const partial = createFixture(testSlug, beforeRelease, taskNumber, null);
    assert.deepEqual((await partial.readStudent(input))[0].writing, { status: 'pending', score: null });
    assert.equal((await held.readWriting(input)).tasks[0].essay, 'bài giả');

    const visible = createFixture(testSlug, released, taskNumber);
    assert.equal((await visible.readStudent(input))[0].writing.score, 6.5);
    assert.equal((await visible.readWriting({ ...input, studentVisibility: true })).tasks[0].taskNumber, taskNumber);
    const invalidTime = createFixture(testSlug, null, taskNumber);
    assert.equal((await invalidTime.readStudent(input))[0].writing.score, null);
    assert.equal(await invalidTime.readWriting({ ...input, studentVisibility: true }), null);
  });
}

test('K67 cho học viên xem kết quả sẵn sàng như trước', async () => {
  const testSlug = 'term-test-2';
  const reader = createFixture(testSlug, beforeRelease, 1);
  const input = { classId, studentRef, testSlug, resultRef };
  assert.equal((await reader.readStudent(input))[0].writing.score, 6.5);
  assert.equal((await reader.readWriting({ ...input, studentVisibility: true })).tasks[0].essay, 'bài giả');
});
