import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {reviewLength} from '../../../../products/term-mini-k67/src/writing-length.js';

const src=readFileSync(new URL('./display-evidence.mjs',import.meta.url),'utf8');
const {displayEvidence}=await import('data:text/javascript;base64,'+
  Buffer.from(reviewLength.toString()+'\n'+src).toString('base64'));

test('A crossing is not a value or an unrelated sentence',()=>{
  const {visible}=displayEvidence({figureReview:null},'Data');
  const held='[Đoạn nhận xét về giao điểm đang chờ đối chiếu.]';
  for(const claim of ['A crosses B in 2014.', 'A crossed B in\n2014.', 'Giao điểm năm 2014.']){
    assert.equal(visible('Clear overview; '+claim+' B reached 50.2% in 2014.'),
      'Clear overview; '+held+' B reached 50.2% in 2014.');
  }
  assert.equal(visible('I passed my exam in 2014.'),'I passed my exam in 2014.');
});
test('Report caps are not attached to a random criterion',()=>{
  const report='100 words capped at 5.';
  const input={figureReview:null,report,criteria:[{code:'TA',feedback:report}]};
  assert.deepEqual([...displayEvidence(input,'Data').flag],['nhận xét chung','TA']);
  assert.equal(input.report,report);
});
