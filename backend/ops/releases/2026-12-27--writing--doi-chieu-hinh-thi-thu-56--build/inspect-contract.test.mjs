import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectShortHold} from './short-review.mjs';

function check(name, edit, expected = null) {
  test(name, () => {
    const allocation = {policy:'figure-1', examId:'demo', writingVersion:'w'};
    const input = {
      writingVersion:'w', essay:'Rose slowly. It was higher.',
      figurePolicy:{version:'figure-1', examId:'demo'}
    };
    const codes = ['TA','CC','LR','GRA'];
    const feedback = ['Trend “rose slowly”','Reference “it was”',
      'Comparison “higher”','Verb “was”'];
    const candidate = {band:6, criteria:codes.map((code,i) =>
      ({code, band:6, feedback:feedback[i]}))};
    const held = {reason:'short_high', criteria:codes, candidate};
    edit(candidate, held, input);
    const args = [allocation, input, held];
    const before = structuredClone(args);
    const actual = inspectShortHold(...args);
    assert.deepStrictEqual(args, before, 'inputs changed');
    assert.deepStrictEqual(actual, expected);
  });
}

check('supported', () => {}, {reason:null, criteria:[]});
check('unrelated TA quote', c => {
  c.criteria[0].feedback = 'Trend “fell sharply”';
}, {reason:'support', criteria:['TA']});

check('missing candidate', (_,h) => delete h.candidate);
check('missing criterion', c => c.criteria.pop());
check('duplicate code', c => c.criteria[1].code = 'TA');
check('blank essay', (_,h,i) => i.essay = ' \t\n');
check('wrong exam', (_,h,i) => i.figurePolicy.examId = 'other');
check('wrong held order', (_,h) => h.criteria = ['CC','TA','LR','GRA']);
check('missing held code', (_,h) => h.criteria.pop());
check('duplicate held code', (_,h) => h.criteria[1] = 'TA');

for (const band of [-1, 10, NaN, Infinity, -Infinity]) {
  check('candidate band ' + band, c => c.band = band);
  check('criterion band ' + band, c => c.criteria[0].band = band);
}
