import test from 'node:test';
import assert from 'node:assert/strict';
import {policyFor,canReview} from '../src/learning-answer-policy.js';
const modes=['teacher_release','hidden','immediate'];
const choices=['inherit',...modes];
test('48 form, block and item combinations with four access states',()=>{
  let cases=0;
  for(const parent of modes) for(const block of choices) for(const item of choices){
    const expected=[item,block,parent].find(m=>m!=='inherit');
    const effective=policyFor({answerReleasePolicy:parent},{releasePolicy:block},{releasePolicy:item});
    assert.equal(effective,expected);
    const table={teacher_release:[false,false,false,true],hidden:[false,false,false,false],immediate:[false,false,true,true]};
    for(let i=0;i<4;i++){
      assert.equal(canReview(effective,i>=2,Boolean(i%2)),table[expected][i]);
      cases++;
    }
  }
  assert.equal(cases,192);
});
test('missing inheritance, invalid inputs and strict booleans',()=>{
  const f={answerReleasePolicy:'immediate'};
  assert.equal(policyFor(f,{},{}),'immediate');
  for(const v of ['','bad',false,0]){
    assert.equal(policyFor({answerReleasePolicy:v},{},{releasePolicy:'immediate'}),'hidden');
    assert.equal(policyFor(f,{releasePolicy:v},{releasePolicy:'immediate'}),'hidden');
    assert.equal(policyFor(f,{},{releasePolicy:v}),'hidden');
    assert.equal(canReview(v,true,true),false);
  }
  assert.equal(canReview('immediate',1,true),false);
  assert.equal(canReview('teacher_release',true,'yes'),false);
});

import {studentPartResults} from '../src/learning-part-results.js';
test('Listening, old definitions, zero score, partial release and forbidden answers',()=>{
 const items=Array.from({length:12},(_,i)=>({itemVersionId:'i'+i,maxScore:i<10?1:0,graderType:i<10?'exact_option':'none',releasePolicy:i===0?'immediate':i===9?'hidden':'inherit'}));
 const block={blockId:'listen',items,releasePolicy:'teacher_release'};
 const d={answerPolicyVersion:2,formVersionId:'v',blocks:[block],answerReleasePolicy:'immediate'};
 const grade={formVersionId:'v',items:items.map((x,i)=>({...x,scoreEarned:i<8?1:0,verdict:i<8?'correct':'incorrect',expectedAnswer:'key-'+i}))};
 const read=(opened=[],def=d)=>studentPartResults(def,grade,opened)[0];
 const first=read();assert.deepEqual(first.summary,{maxScore:10,scoreEarned:8});
 assert.deepEqual(first.items.map(x=>x.expectedAnswer),['key-0']);
 assert.deepEqual(first.reviewCounts,{total:10,visible:1,waiting:8,hidden:1});
 const open=read(['listen']);assert.equal(open.items.length,9);
 assert.equal(open.items.some(x=>x.itemVersionId==='i9'),false);
 assert.equal(read(['reading']).items.length,1);
 delete block.releasePolicy;
 assert.equal(read().items.length,9);
 d.answerReleasePolicy='hidden';
 assert.equal(read(['listen']).items.length,1);
 const old={...d};delete old.answerPolicyVersion;
 assert.equal(read(['listen'],old).items.length,11);
 assert.equal(read([],old).reviewCounts,undefined);
 for(const x of grade.items)x.scoreEarned=0;
 assert.equal(read().summary.scoreEarned,0);
 grade.items.pop();grade.items.pop();grade.items.pop();
 assert.equal(read().status,'unavailable');assert.deepEqual(read().items,[]);
});

test('Never include ungraded or zero-weight rows alongside released answers',()=>{
  const items=[
    {itemVersionId:'counted',maxScore:1,graderType:'exact_option'},
    {itemVersionId:'zero',maxScore:0,graderType:'exact_option'},
    {itemVersionId:'disabled',maxScore:1,graderType:'none'}
  ];
  const form={answerPolicyVersion:2,answerReleasePolicy:'immediate',formVersionId:'x',blocks:[{blockId:'b',items}]};
  const grade={formVersionId:'x',items:items.map(i=>({...i,verdict:'correct',scoreEarned:i.maxScore,expectedAnswer:'secret'}))};
  const [part]=studentPartResults(form,grade,['b']);
  assert.deepEqual(part.items.map(i=>i.itemVersionId),['counted']);
  assert.deepEqual(part.summary,{scoreEarned:1,maxScore:1});
});
