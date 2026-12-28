import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewEvidence} from '../src/writing-evidence.js';

test('Keep only the full-year omission and the actual year in the essay',()=>{
  const input={criteria:[{code:'TA',feedback:'Thiếu năm 2005.'.normalize('NFD')}],
    report:'Thiếu một số số liệu năm 2005.'};
  const review=reviewEvidence(1,'Compare','A reached 42% in 2005.',input);
  assert.deepEqual(review.checks.map(x=>x.paths),[['feedback']]);
  assert.deepEqual(reviewEvidence(1,'Compare','A rose in 2006.',input).checks,[]);
});
test('Separate statement, extent, development and completeness',()=>{
  const check=(prompt,essay,feedback)=>reviewEvidence(2,prompt,essay,{criteria:[{code:'TR',feedback}]});
  const q='Why is congestion rising? What can be done?';
  const a='People drive because buses are rare. Cities should add buses.';
  assert.equal(check(q,a,'Kết luận thiếu nguyên nhân.').checks.length,1);
  assert.deepEqual(check(q,a,'Kết luận không thiếu nguyên nhân.').checks,[]);
  assert.equal(check(q,'This should surprise nobody.','').parts.at(-1).range,null);
  const opinion='To what extent do you agree or disagree?';
  assert.equal(check(opinion,'Critics strongly disagree.','').parts.at(-1).range,null);
  assert.ok(check(opinion,'I partly agree.','').parts.at(-1).range);
  const praise='Nhất quán đến kết luận.';
  assert.deepEqual(check(q,'Many workers need a car',praise).checks,[]);
  assert.equal(check(q,'They want to ach',praise).checks.length,1);
  const view='Is this a positive or negative development?';
  assert.equal(check(view,'It is a positive integer.','').parts[0].range,null);
  assert.equal(check(view,'It is a positive development.','Thiếu hoàn toàn vế thứ hai.').checks.length,1);
});

test('Negation, shared omission and quotation',()=>{
  const essay='12% in 2020 and 15% in 2021.';
  const years=reviewEvidence(1,'Compare',essay,{criteria:[{code:'TA',
    feedback:'Thiếu cả năm 2020 và 2021.'}],report:'Bài không hề thiếu năm 2020.'});
  assert.deepEqual(years.checks.map(x=>[x.part,x.paths]),[
    ['year-2020',['feedback']],['year-2021',['feedback']]]);
  const view=reviewEvidence(2,'Agree or disagree?', 'The critics say, “I strongly disagree.”',
    {criteria:[{code:'TR'}]});
  assert.ok(view.parts.every(x=>!x.range));
  const answer=reviewEvidence(2,'Why? What can be done?',
    'Costs rose because supply fell. This should not surprise anyone.',
    {criteria:[{code:'TR',feedback:'Kết luận không bỏ sót nguyên nhân.'}]});
  assert.equal(answer.parts.at(-1).range,null);
  assert.deepEqual(answer.checks,[]);
});
