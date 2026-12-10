import {createHash} from 'node:crypto';
import {k67SupportTests} from './learner-support-policy.js';

const nativeAttempts = `
SELECT erp_student_contact_id::text AS contact_id, test_slug, receipt, completed_at,
  reading_submitted_at, listening_submitted_at, superseded_at, reading, listening,
  writing_submitted_at, writing_scope, writing_status, writing_score, task_1_score,
  task_2_score, task_1_run_id, task_2_run_id, grading_version, writing_updated_at
FROM assessment_support.k67_native_attempts
WHERE erp_course_class_id = $1 AND erp_student_contact_id = ANY($2::bigint[])
  AND test_slug = ANY($3::text[])
ORDER BY writing_submitted_at DESC NULLS LAST, created_at DESC, receipt DESC`;

const paperMini = `
SELECT erp_student_contact_id::text AS contact_id, receipt, reading, listening, source_submitted_at
FROM assessment_support.k67_paper_mini
WHERE erp_course_class_id = $1 AND erp_student_contact_id = ANY($2::bigint[])
ORDER BY receipt, id`;

const miniSlug = 'mini-test-lesson-5';
const definitions = `SELECT slug FROM assessment_support.k67_assessment_versions WHERE slug = ANY($1::text[])`;

function revision(state, evidence) {
  return createHash('sha256').update(JSON.stringify([state, evidence])).digest('hex');
}

function observation(status, evidence = [], grades) {
  return {status, revision: revision(status, evidence), ...(grades ? {grades} : {})};
}

function nativeGrade(band, receipt) {
  return {band, receipt, status: 'final', scale: 'native_k67_band'};
}

function partialNativeSkills(test, attempts) {
  return Object.fromEntries(test.skills.map(skill => {
    if (skill === 'writing') {
      const row = attempts.find(attempt => attempt.writing_scope === 'exam' && attempt.writing_submitted_at);
      if (!row) return [skill, {state: 'missing'}];
      const available = row.writing_status === 'ready' && row.writing_score != null &&
        row.task_2_score != null && row.task_2_run_id &&
        (test.slug !== 'term-test-2' || (row.task_1_score != null && row.task_1_run_id));
      return [skill, available ? nativeGrade(row.writing_score, row.receipt) : {state: 'waiting'}];
    }
    const rows = attempts.filter(row => row[skill + '_submitted_at']);
    const graded = rows.filter(row => row[skill] != null && row.receipt);
    const found = new Set(graded.map(row => row[skill] === '<2.5' ? row[skill] : Number(row[skill])));
    if (found.size > 1) return [skill, {state: 'conflict'}];
    if (graded.length) return [skill, nativeGrade(graded[0][skill], graded[0].receipt)];
    return [skill, {state: rows.length ? 'waiting' : 'missing'}];
  }));
}

export function resolveNativeAssessment(test, attempts, paper = []) {
  const activeAttempts = attempts.filter(row => !row.superseded_at);
  const submitted = [
    ...activeAttempts.filter(row => row.completed_at && row.reading_submitted_at && row.listening_submitted_at),
    ...paper.filter(row => row.source_submitted_at && row.receipt),
  ];
  const malformed = submitted.some(row => row.reading == null || row.listening == null || !row.receipt);
  const history = [activeAttempts.map(row => row.receipt), paper.map(row => row.receipt)];
  if (malformed) return observation('unavailable');
  if (!submitted.length) {
    if (activeAttempts.length || paper.length) {
      return {...observation('pending', history), stage: 'awaiting_lr_receipt', displaySkills: partialNativeSkills(test, activeAttempts)};
    }
    if (attempts.length) return observation('revoked', attempts.map(row => row.receipt));
    return observation('missing');
  }

  const normalizedBand = band => Number.isFinite(Number(band)) ? String(Number(band)) : band;
  const pairs = new Set(submitted.map(row => JSON.stringify([normalizedBand(row.reading), normalizedBand(row.listening)])));
  const evidence = submitted.map(row => [row.receipt, row.reading, row.listening]).sort();
  if (pairs.size > 1) {
    const displaySkills = partialNativeSkills(test, activeAttempts);
    for (const skill of ['reading', 'listening']) {
      if (new Set(submitted.map(row => normalizedBand(row[skill]))).size > 1) displaySkills[skill] = {state: 'conflict'};
    }
    return {...observation('conflict', evidence), displaySkills};
  }

  const [pair] = submitted;
  const grades = {
    reading: nativeGrade(pair.reading, pair.receipt),
    listening: nativeGrade(pair.listening, pair.receipt),
  };
  if (!test.skills.includes('writing')) return observation('verified', evidence, grades);

  // Native teacher results retain the newest submitted Writing for the same
  // learner/class/test version, independently of a later L/R-only sheet.
  const writing = activeAttempts.find(row => row.writing_scope === 'exam' && row.writing_submitted_at);
  const complete = writing?.writing_status === 'ready' && writing.writing_score != null &&
    writing.task_2_score != null && writing.task_2_run_id &&
    (test.slug !== 'term-test-2' || (writing.task_1_score != null && writing.task_1_run_id));
  if (!complete) {
    return {
      ...observation('pending', [evidence, writing?.receipt, writing?.writing_status]),
      stage: writing ? 'awaiting_writing_grade' : 'awaiting_writing_receipt',
      displaySkills: {...grades, writing: {state: writing ? 'waiting' : 'missing'}},
    };
  }
  grades.writing = nativeGrade(writing.writing_score, writing.receipt);
  const writingEvidence = [writing.receipt, writing.grading_version, writing.task_1_run_id ?? null,
    writing.task_2_run_id, writing.writing_score, writing.writing_updated_at];
  return observation('verified', [evidence, writingEvidence], grades);
}

export async function readK67NativeAssessments(pool, classId, contactIds) {
  const testSlugs = k67SupportTests.map(test => test.slug);
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {rows: knownTests} = await client.query(definitions, [testSlugs]);
    const {rows: attempts} = await client.query(nativeAttempts, [classId, contactIds, testSlugs]);
    const {rows: paper} = await client.query(paperMini, [classId, contactIds]);
    await client.query('COMMIT');

    const defined = new Set(knownTests.map(row => row.slug));
    return new Map(contactIds.map(contactId => [contactId, Object.fromEntries(k67SupportTests.map(test => {
      const localAttempts = attempts.filter(row => row.contact_id === contactId && row.test_slug === test.slug);
      const localPaper = test.slug === miniSlug ? paper.filter(row => row.contact_id === contactId) : [];
      const assessment = defined.has(test.slug)
        ? resolveNativeAssessment(test, localAttempts, localPaper)
        : observation('unavailable');
      return [test.slug, assessment];
    }))]));
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
