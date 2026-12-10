import {k67SupportTests, rangeOfK67Band} from './learner-support-policy.js';

function bandValue(grade, skill) {
  if ((grade?.status ?? grade?.state) !== 'final' || !grade.receipt) return null;
  const band = rangeOfK67Band(grade, skill);
  if (!band) return null;
  return band[0] === band[1] ? band[0] / 2 : grade.band;
}

export function projectK67TestScores(test, official, native, portal, equalBand) {
  const skills = Object.fromEntries(test.skills.map(skill => {
    const unknown = {state: 'missing'};
    if (official.status === 'revoked') return [skill, unknown];
    const n = native.displaySkills?.[skill] ?? native.grades?.[skill];
    const p = portal.displaySkills?.[skill] ?? portal.grades?.[skill];
    const chosenBand = bandValue(official.grades?.[skill], skill);
    if (official.status === 'verified' && chosenBand !== null) return [skill, {state: 'final', band: chosenBand}];
    const nativeBand = bandValue(n, skill);
    const portalBand = bandValue(p, skill);

    // The submitted Writing run is the selected source until a final result is ready.
    if (native.status === 'pending' && skill === 'writing' && native.stage?.startsWith('awaiting_writing')) {
      return [skill, n?.state === 'waiting' ? {state: 'waiting'} : unknown];
    }

    if (n?.state === 'conflict' || p?.state === 'conflict' ||
        (nativeBand !== null && portalBand !== null && !equalBand(nativeBand, portalBand))) {
      return [skill, {state: 'conflict'}];
    }
    const band = portalBand ?? nativeBand;
    if (band !== null) return [skill, {state: 'final', band}];
    if (n?.state === 'waiting') return [skill, {state: 'waiting'}];
    return [skill, unknown];
  }));
  return {slug: test.slug, skills, status: official.status};
}

export function projectK67ScoreSummary(tests) {
  const projected = [];
  for (const test of k67SupportTests) {
    const source = tests[test.slug];
    if (!source?.scoreProgress || source.status === 'unavailable') return null;
    const {skills, status} = source.scoreProgress;
    const bandValues = test.skills.map(skill => skills[skill]).filter(grade => grade.state === 'final')
      .map(grade => grade.band);
    const complete = status === 'verified' && bandValues.length === test.skills.length;
    const average = complete && bandValues.every(value => typeof value === 'number')
      ? bandValues.reduce((sum, value) => sum + value, 0) / test.skills.length
      : null;
    projected.push({slug: test.slug, skills, complete, average, status});
  }
  return projected;
}
