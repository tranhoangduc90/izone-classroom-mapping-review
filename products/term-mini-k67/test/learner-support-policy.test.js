import assert from 'node:assert/strict';
import test from 'node:test';
import {decideK67LearnerSupport, k67SupportTests} from '../src/learner-support-policy.js';

const [term2, term1, mini] = k67SupportTests.map(test => test.slug);
const result = (status, revision = 'v1') => ({status, revision});
const photo = (changes = {}) => ({
  [term2]: result('missing'), [term1]: result('missing'), [mini]: result('missing'),
  ...changes,
});
const final = (bands, revision = 'v1') => ({
  ...result('verified', revision),
  grades: Object.fromEntries(Object.entries(bands).map(([skill, band]) => [
    skill, {band, status: 'final', receipt: 'valid-receipt', scale: 'native_k67_band'},
  ])),
});
const miniBelowSix = final({listening: 6, reading: 5.5});
const termAtSix = final({listening: 6, reading: 5.5, writing: 6.5});

test('Missing or partial test stays standard, submitted zero is counted', () => {
  assert.equal(decideK67LearnerSupport(photo()).decision, 'standard');
  assert.equal(decideK67LearnerSupport(photo({[mini]: result('pending')})).sourceTest, null);
  const output = decideK67LearnerSupport(photo({[mini]: final({listening: 0, reading: 9})}));
  assert.deepEqual([output.decision, output.sourceTest], ['needs_support', mini]);
});

test('Mini 5.75, incomplete Writing, then Term 1 exactly 6.0', () => {
  const waiting = photo({[mini]: miniBelowSix, [term1]: result('pending')});
  const whenWaiting = decideK67LearnerSupport(waiting);
  assert.deepEqual([whenWaiting.decision, whenWaiting.sourceTest], ['needs_support', mini]);
  const latest = {...waiting, [term1]: termAtSix};
  const atSix = decideK67LearnerSupport(latest);
  assert.deepEqual([atSix.decision, atSix.sourceTest], ['standard', term1]);
  assert.deepEqual(decideK67LearnerSupport(latest), atSix);
});

test('Complete Term 2 supersedes earlier tests even if Mini revisions arrive later', () => {
  const output = decideK67LearnerSupport(photo({
    [term2]: final({listening: 5, reading: 5.5, writing: 6}),
    [term1]: termAtSix, [mini]: final({listening: 9, reading: 9}, 'latest'),
  }));
  assert.deepEqual([output.decision, output.sourceTest], ['needs_support', term2]);
});

test('Correction changes evidence, confirmed revocation reselects prior result', () => {
  const before = decideK67LearnerSupport(photo({[mini]: miniBelowSix, [term1]: termAtSix}));
  const corrected = final({listening: 7, reading: 5.5, writing: 6.5}, 'teacher-correction');
  const after = decideK67LearnerSupport(photo({[mini]: miniBelowSix, [term1]: corrected}));
  assert.equal(after.decision, before.decision);
  assert.notEqual(after.evidenceVersion, before.evidenceVersion);
  const revoked = decideK67LearnerSupport(photo({[mini]: miniBelowSix, [term1]: result('revoked')}));
  assert.equal(revoked.sourceTest, mini);
});

test('Read failure preserves last verified row and never guesses from partial data', () => {
  for (const data of [null, {}, photo({[term2]: result('unavailable'), [mini]: miniBelowSix})]) {
    assert.equal(decideK67LearnerSupport(data).decision, null);
  }
});

test('A known conflict makes that test ineligible', () => {
  const output = decideK67LearnerSupport(photo({
    [mini]: miniBelowSix, [term1]: result('conflict'), [term2]: result('pending'),
  }));
  assert.equal(output.sourceTest, mini);
});

test('A result with a display band below 2.5 cannot cross 6 here', () => {
  const data = photo({
    [term2]: final({listening: '<2.5', reading: 8, writing: 8}),
    [mini]: final({listening: 7, reading: 7}),
  });
  assert.equal(decideK67LearnerSupport(data).sourceTest, mini);
  data[term2] = final({listening: '<2.5', reading: 8, writing: 7.5});
  assert.equal(decideK67LearnerSupport(data).sourceTest, term2);
});

test('A malformed official result never turns into a guessed decision', () => {
  const malformed = [
    final({listening: 6}),
    final({listening: 6, reading: 5.25}),
    final({listening: 6, reading: null}),
  ];
  const withoutReceipt = final({listening: 6, reading: 5.5});
  delete withoutReceipt.grades.reading.receipt;
  for (const assessment of [...malformed, withoutReceipt]) {
    assert.equal(decideK67LearnerSupport(photo({[mini]: assessment})).decision, null);
  }
});
