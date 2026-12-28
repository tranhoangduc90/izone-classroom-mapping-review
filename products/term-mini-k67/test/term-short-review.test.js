import {test} from 'node:test';
import assert from 'node:assert/strict';
import {shortHighTerm} from '../src/writing-policy.js';

test('Term: only hold an unusually high proposal on a very short new submission',()=>{
 for(const [task,limit] of [[1,75],[2,125]]) {
  for(const words of [1,limit-1,limit,limit+1]){
   const base={status:'complete',task_number:task,word_count:words,task_score:'5.5',
    result_json:{policy:{version:'term-final-half-v2'},criteria:Array.from({length:4},()=>({bandScore:5.5}))}};
   assert.equal(shortHighTerm(base),false);
   for(const score of [6,6.5,9]){
    const taskOnly={...base,task_score:String(score)};
    assert.equal(shortHighTerm(taskOnly),words<limit);
    for(const index of [0,1,2,3]){
     const r=structuredClone(base);
     r.result_json.criteria[index].bandScore=score;
     assert.equal(shortHighTerm(r),words<limit);
     for(const status of ['queued','processing','failed']) assert.equal(shortHighTerm({...r,status}),false);
     for(const policy of [undefined,{version:'mini-guided-v1'},{version:'legacy'}])
       assert.equal(shortHighTerm({...r,result_json:{...r.result_json,policy}}),false);
    }
   }
  }
 }
 for(const result_json of [null,{}, {policy:{version:'term-final-half-v2'},halfSum:0}])
  assert.equal(shortHighTerm({status:'complete',task_number:2,word_count:0,task_score:0,result_json}),false);
});
