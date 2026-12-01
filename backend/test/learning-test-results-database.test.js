import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createLearningTestResultReader } from '../src/learning-test-results.js';

for (const slug of ['term-test-2', 'term-test-1-k56', 'term-test-2-k56']) {
  test(`đọc đúng lớp/người và nhận Writing về muộn cho ${slug}`, async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE SCHEMA assessment; CREATE SCHEMA mapping;
        CREATE TABLE assessment.term_test_roster (
          test_slug text, erp_course_class_id bigint, student_ref uuid,
          erp_student_contact_id bigint
        );
        CREATE TABLE mapping.student_mapping_review (
          erp_course_class_id bigint, public_id uuid, erp_student_contact_id bigint, status text
        );
        CREATE TABLE assessment.term_test_temporary_student (
          test_slug text, erp_course_class_id bigint, student_ref uuid,
          temporary_student_id bigint, active boolean
        );
        CREATE TABLE assessment.term_test_attempt (
          id uuid, test_slug text, erp_course_class_id bigint,
          erp_student_contact_id bigint, combined_result jsonb,
          completed_at timestamptz, writing_submitted_at timestamptz
        );
        CREATE TABLE assessment.test_definition (slug text, title text);
        CREATE TABLE assessment.term_test_writing_grading_final (
          attempt_id uuid, status text, writing_score numeric, task_1_run_id uuid, task_2_run_id uuid, task_1_score numeric
        );
        CREATE TABLE assessment.term_test_writing_grading_run (
          attempt_id uuid, task_number integer, grading_version integer, status text, id uuid,
          task_score numeric, word_count integer, prompt_text text, prompt_image_url text, essay_text text, result_json jsonb
        );
        CREATE TABLE assessment.mini_test_result (
          test_slug text, erp_course_class_id bigint,
          erp_student_contact_id bigint, result jsonb, updated_at timestamptz
        );
        INSERT INTO mapping.student_mapping_review VALUES
          (1294, '10000000-0000-4000-8000-000000000001', 101, 'active'),
          (1294, '10000000-0000-4000-8000-000000000002', 102, 'active'),
          (9999, '10000000-0000-4000-8000-000000000001', 101, 'active');
        INSERT INTO assessment.test_definition VALUES
          ('${slug}', 'Term Test 2'), ('mini-test-lesson-5', 'Mini Test');
        INSERT INTO assessment.term_test_attempt VALUES
          ('20000000-0000-4000-8000-000000000001', '${slug}', 1294, 101,
            '{"listening":{"correct":30,"total":40,"band":7},"reading":{"correct":28,"total":40,"band":6.5}}',
            '2026-09-20T12:00:00Z', '2026-09-21T12:00:00Z'),
          ('20000000-0000-4000-8000-000000000002', '${slug}', 1294, 102,
            '{"listening":{"correct":40,"total":40,"band":9}}',
            '2026-09-22T12:00:00Z', NULL),
          ('20000000-0000-4000-8000-000000000003', '${slug}', 9999, 101,
            '{"listening":{"correct":1,"total":40,"band":2}}',
            '2026-09-23T12:00:00Z', NULL);
        INSERT INTO assessment.term_test_writing_grading_final VALUES
          ('20000000-0000-4000-8000-000000000001', 'pending', 6.5, '30000000-0000-4000-8000-000000000001', NULL, NULL);
        INSERT INTO assessment.term_test_writing_grading_run VALUES
          ('20000000-0000-4000-8000-000000000001', 1, 1, 'complete', '30000000-0000-4000-8000-000000000001',
          6.5, 95, 'Synthetic prompt', NULL, 'Synthetic worksheet response', '{"report":"Synthetic feedback"}');
        INSERT INTO assessment.mini_test_result VALUES
          ('mini-test-lesson-5', 1294, 101,
            '{"listening":{"correct":15,"total":20,"band":7}}',
            '2026-09-19T12:00:00Z');
      `);
      const reader = createLearningTestResultReader({ pool: db });
      const input = { classId: '1294', studentRef: '10000000-0000-4000-8000-000000000001',
        testSlugs: [slug, 'mini-test-lesson-5'] };
      const first = await reader(input);
      const batch = await reader.readClass({classId: input.classId, studentRefs: [input.studentRef]});
      assert.deepEqual(batch.map(entry => entry.result).sort((a,b)=>a.testSlug.localeCompare(b.testSlug)),
        [...first].sort((a,b)=>a.testSlug.localeCompare(b.testSlug)));
      assert.deepEqual(await reader.readStudent({classId:input.classId,studentRef:input.studentRef}),first);
      await assert.rejects(reader({...input,testSlugs:['term-test-3-k56']}), /TEST_RESULT_INPUT_INVALID/);

      assert.equal(first.find(item => item.testSlug === slug).listening.correct, 30);
      assert.deepEqual(first.find(item => item.testSlug === slug).writing,
        { status: 'pending', score: null, tasks:{1:{status:'pending',score:null}} });
      assert.equal(first.find(item => item.testSlug === 'mini-test-lesson-5').writing, null);
      await db.exec(`UPDATE assessment.term_test_writing_grading_final
        SET status = 'ready', task_1_score = 6.5 WHERE attempt_id = '20000000-0000-4000-8000-000000000001';`);
      const ready = await reader(input);
      assert.deepEqual(ready.find(item => item.testSlug === slug).writing,
        { status: 'ready', score: 6.5, tasks:{1:{status:'ready',score:6.5}} });
      const reference = ready.find(item => item.testSlug === slug).resultRef;
      const writing = await reader.readWriting({classId:input.classId,studentRef:input.studentRef,testSlug:slug,resultRef:reference});
      assert.equal(writing.testSlug, slug);
      assert.equal(writing.tasks[0].essay, 'Synthetic worksheet response');
      assert.equal(writing.tasks[0].score, 6.5);
      assert.equal(await reader.readWriting({classId:input.classId,studentRef:input.studentRef,
        testSlug:slug,resultRef:'0'.repeat(64)}), null);
      assert.equal(await reader.readWriting({classId:input.classId,studentRef:'10000000-0000-4000-8000-000000000002',
        testSlug:slug,resultRef:reference}), null);
      const other = await reader({ ...input,
        studentRef: '10000000-0000-4000-8000-000000000002', testSlugs: [slug] });
      assert.equal(other[0].listening.correct, 40);
      await db.exec(`INSERT INTO mapping.student_mapping_review VALUES
        (1294, '10000000-0000-4000-8000-000000000001', 103, 'active');`);
      assert.deepEqual(await reader(input), []);
    } finally {
      await db.close();
    }
  });
}
