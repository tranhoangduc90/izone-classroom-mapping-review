import {test} from 'node:test';
import assert from 'node:assert/strict';
import {emptyDraft,validateSnapshot} from '../src/domain.js';
import {attemptCode,lessonOf} from '../src/support-scope.js';

const b={code:'67-practice-reading_c21_t2_full_test',version:'c21-t2-full-reading-20261028-v2'};
const code=attemptCode(b,true);
const [first,last]=lessonOf({code}).passages;
test('restoring a shorter reading paper handles stale passage focus independently of answers',()=>{
 assert.equal(last.start,27);
 for(const [p,valid,invalid] of [[first,[1,2,13],[0,14,26,27,40,1.2]],[last,[27,28,40],[0,13,14,26,41,27.2]]]){
  for(const number of [...valid,...invalid]){
   const x=emptyDraft(code);
   x.answers={'13':'A','27':'B'};x.notes='Keep these notes';
   const key='active:'+p.id;
   const unaffected={all:34,['passage:'+p.id]:19,['questions:'+p.id]:32};
   x.scroll.questions={...unaffected,[key]:number,'active:p2':22};
   const result=validateSnapshot(x,code);
   assert.deepEqual(result.scroll.questions,valid.includes(number)?{...unaffected,[key]:number}:unaffected);
   assert.deepEqual(result.answers,x.answers);assert.equal(result.notes,x.notes);
   assert.equal(x.scroll.questions[key],number);
  }
 }
});
test('legacy draft layout retained, submitted answers and active question still strictly scoped',()=>{
 const full=emptyDraft(b.code);full.scroll.questions={'active:p2':22,'active:p3':4,'active:archive':75};assert.deepEqual(validateSnapshot(full,b.code),full);
 const x=emptyDraft(code);
 assert.throws(()=>validateSnapshot({...x,activeQuestion:14},code),{code:'INVALID_DRAFT'});
 assert.throws(()=>validateSnapshot({...x,answers:{26:'A'}},code),{code:'INVALID_DRAFT'});
});
test('a draft without explicit code keeps all original UI keys',()=>{
 const draft=emptyDraft();
 draft.scroll.questions={'active:p2':0,'active:old':1};
 assert.deepEqual(validateSnapshot(draft),draft);
});
