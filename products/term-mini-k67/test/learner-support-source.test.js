import assert from 'node:assert/strict';
import test from 'node:test';
import {decideK67LearnerSupport, k67SupportTests} from '../src/learner-support-policy.js';
import {resolveNativeAssessment} from '../src/learner-support-native.js';
import {selectK67OfficialAssessment} from '../src/learner-support-source.js';

const [term2, term1, mini] = k67SupportTests;
const date = '2026-12-10T01:00:00Z';
const received = {
  completed_at: date, reading_submitted_at: date, listening_submitted_at: date,
  reading: '5.5', listening: '6.0', receipt: 'test-0',
};
const writingReady = {
  ...received, writing_submitted_at: date, writing_scope: 'exam', writing_status: 'ready',
  writing_score: '6.5', task_2_score: '6.5', task_2_run_id: '2',
  grading_version: 'v1', writing_updated_at: date,
};
const absent = {status: 'missing', revision: 'none'};
const portal = (native, changes) => ({
  status: 'verified', revision: 'portal',
  grades: {...native.grades, ...changes},
});

test('Term 2 needs both Tasks and contributes the published Writing band once', () => {
  const almost = resolveNativeAssessment(term2, [writingReady]);
  assert.equal(almost.status, 'pending');
  assert.equal(almost.stage, 'awaiting_writing_grade');
  const final = resolveNativeAssessment(term2, [{
    ...writingReady, task_1_score: '5.0', task_1_run_id: '1', writing_score: '6.0',
  }]);
  assert.equal(final.status, 'verified');
  assert.equal(final.grades.writing.band, '6.0');
  const stored = decideK67LearnerSupport({
    [term2.slug]: final, [term1.slug]: absent, [mini.slug]: absent,
  });
  assert.equal(stored.decision, 'needs_support');
});

test('retains a lower assessment if newest submitted Writing is still being graded', () => {
  const older = resolveNativeAssessment(term1, [writingReady]);
  const result = resolveNativeAssessment(term1, [
    {...writingReady, receipt:'new', writing_status:'waiting'}, writingReady,
  ]);
  const effective = selectK67OfficialAssessment(term1, result, portal(older));
  assert.equal(effective.status, 'pending');
  assert.equal(effective.stage, 'awaiting_writing_grade');
});

test('separates a missing receipt, a submitted pending Writing, and a delayed gradebook', () => {
  const noReceipt = resolveNativeAssessment(term1, [{...received, reading_submitted_at:null}]);
  assert.equal(noReceipt.stage, 'awaiting_lr_receipt');
  const noWritingReceipt = resolveNativeAssessment(term1, [received]);
  assert.equal(noWritingReceipt.stage, 'awaiting_writing_receipt');
  const done = resolveNativeAssessment(term1, [writingReady]);
  assert.equal(selectK67OfficialAssessment(term1, done, absent).stage, 'native_final_portal_pending');
});

test('two eligible Mini channels must agree on bands', () => {
  const paper = {receipt:'sheet', source_submitted_at:date, reading:'5.5', listening:'6'};
  const matches = resolveNativeAssessment(mini, [received], [paper]);
  assert.equal(matches.status, 'verified');
  const conflicts = resolveNativeAssessment(mini, [received], [{...paper, reading:'6.0'}]);
  assert.equal(conflicts.status, 'conflict');
});

test('later official retake can override only the skill with a verified replacement', () => {
  const original = resolveNativeAssessment(term1, [writingReady]);
  const modified = {...original.grades.listening, band: 7, retake: true};
  assert.equal(selectK67OfficialAssessment(term1, original, portal(original, {listening: modified})).grades.listening.band, 7);
  assert.equal(selectK67OfficialAssessment(term1, original,
    portal(original, {listening: modified, writing: {...original.grades.writing, band: 9}})).status, 'conflict');
});

test('native revocation stays revoked when a previous accepted grade is still in Portal', () => {
  const revoked = resolveNativeAssessment(term1, [{...writingReady, superseded_at: date}]);
  const older = resolveNativeAssessment(term1, [writingReady]);
  assert.equal(selectK67OfficialAssessment(term1, revoked, portal(older)).status, 'revoked');
});
