import {createHash} from 'node:crypto';

export const k67SupportPolicyVersion = 'latest-complete-k67-v1';
export const k67SupportTests = Object.freeze([
  Object.freeze({slug: 'term-test-2', skills: Object.freeze(['listening', 'reading', 'writing'])}),
  Object.freeze({slug: 'term-test-1', skills: Object.freeze(['listening', 'reading', 'writing'])}),
  Object.freeze({slug: 'mini-test-lesson-5', skills: Object.freeze(['listening', 'reading'])}),
]);

function halfBands(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (!/^(?:[0-8](?:[.][05]0*)?|9(?:[.]0+)?)$/.test(String(value))) return null;
  return Number(value) * 2;
}

export function rangeOfK67Band(value, type) {
  const band = halfBands(value.band);
  if (band !== null) return [band, band];
  // K67's native L/R result can store the band's display label only.
  // Keep the entire range below 2.5 and use it only when it cannot affect the decision.
  if (type !== 'writing' && value.band === '<2.5' && value.scale === 'native_k67_band') {
    return [0, 4];
  }
  return null;
}

// Input is a scoped projection of one snapshot from the authoritative source, keyed by test.
// Return a null decision when a read failed or returned a partial snapshot, so an existing
// verified projection row stays valid until the source is readable again.
export function decideK67LearnerSupport(snapshot) {
  const checked = [];
  for (const test of k67SupportTests) {
    const result = snapshot?.[test.slug];
    if (!result || result.status === 'unavailable') {
      return {decision: null, sourceTest: null, reason: 'source_unavailable'};
    }
    if (typeof result.revision !== 'string' || !result.revision) {
      return {decision: null, sourceTest: null, reason: 'source_invalid'};
    }
    if (['missing', 'pending', 'conflict', 'revoked'].includes(result.status)) {
      checked.push([test.slug, result.status, result.revision]);
      continue;
    }
    if (result.status !== 'verified') {
      return {decision: null, sourceTest: null, reason: 'source_invalid'};
    }

    const ranges = test.skills.map(skill => {
      const grade = result.grades?.[skill];
      if (!grade || grade.status !== 'final' || !grade.receipt) return null;
      return rangeOfK67Band(grade, skill);
    });
    if (ranges.some(range => range === null)) {
      return {decision: null, sourceTest: null, reason: 'final_result_invalid'};
    }

    const lower = ranges.reduce((sum, range) => sum + range[0], 0);
    const upper = ranges.reduce((sum, range) => sum + range[1], 0);
    const threshold = 12 * ranges.length;
    if (lower < threshold && upper >= threshold) {
      checked.push([test.slug, 'range_crosses_threshold', result.revision]);
      continue;
    }
    checked.push([test.slug, 'verified', result.revision, ranges]);
    return decisionWithEvidence(upper < threshold ? 'needs_support' : 'standard', test.slug, checked);
  }
  return decisionWithEvidence('standard', null, checked);
}

function decisionWithEvidence(decision, sourceTest, checked) {
  return {
    decision, sourceTest,
    evidenceVersion: createHash('sha256').update(JSON.stringify(checked)).digest('hex'),
    reason: sourceTest ? 'complete_assessment' : 'no_complete_assessment',
  };
}
