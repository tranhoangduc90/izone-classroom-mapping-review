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

test('Separate the 2014 value from the earlier crossing',()=>{
  const figureReview={status:'reference',revision:'figure-1',matches:[{kind:'crossing'}],
    imageSha256:'66f945553c514fd40faf5b5009cfcddfecf8effb758338970c7b701f2ce8f598',
    unit:'%',precision:'estimate',message:'Review'};
  const {visible}=displayEvidence({figureReview},'Data');
  const held='[Đoạn nhận xét về giao điểm đang chờ đối chiếu.]';
  for(const [value,crossing,invalid] of [
    ['B đạt 50% vào năm 2014','Giao điểm nằm dưới 40% trước năm 2014','hai đường giao nhau vào năm 2014.'],
    ['B reached 50% in 2014','The intersection was below 40% before 2014','the two lines crossed in 2014.']
  ]){
    assert.equal(visible(value+', '+invalid),value+', '+held);
    assert.equal(visible(crossing),crossing);
    assert.equal(displayEvidence({figureReview:null},'Data').visible(crossing),held);
  }
});
