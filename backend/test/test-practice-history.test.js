import {createHash} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {projectPracticeHistory} from '../src/test-practice-history.js';
const attempt=(id,no)=>({id,no,status:'submitted',answers:{14:'A'},notes:'Private history '+id,draft:{notes:'Private draft '+id},flags:[14],result:{score:1},completedAt:'2026-11-01T00:00:00Z'});
test('Projection keeps native/legacy objects complete and only exposes requested historical payloads',()=>{
 const value={attempts:[attempt('first',1),attempt('second',2),attempt('current',3)],events:[{docs:'verified'}],firstCompleted:1},before=structuredClone(value);
 assert.equal(projectPracticeHistory(value),value);const compact=projectPracticeHistory(value,{enabled:true});assert.equal(compact.attempts[0].answers,undefined);assert.equal(compact.attempts[0].answeredCount,1);assert.equal(compact.attempts.at(-1).notes,value.attempts.at(-1).notes);assert.deepEqual(value,before);
 const selected=projectPracticeHistory({...value,attempt:value.attempts[0]},{enabled:true});assert.equal(selected.attempt.detailsLoaded,true);assert.equal(selected.attempt.notes,value.attempts[0].notes);assert.equal(selected.attempts[1].result,undefined);assert.deepEqual(selected.events,value.events);
});
test('The same historical attempt gets a different cache revision after a same-ID content repair',()=>{
 const value={attempts:[attempt('old',1),attempt('latest',2)]},first=projectPracticeHistory(value,{enabled:true});value.attempts[0].notes='Repaired content without changing timestamp';
 const second=projectPracticeHistory(value,{enabled:true});assert.notEqual(first.attempts[0].detailRevision,second.attempts[0].detailRevision);assert.equal(first.attempts[1].detailRevision,second.attempts[1].detailRevision);
});

test('Preserve zero scores, missing fields, empty drafts and the selected attempt',()=>{
 const sample={id:'old',no:1,status:'submitted',startedAt:'a',completedAt:'b',endedAt:'c',
  submissionId:'receipt',usedMs:0,remainingMs:0,phase:'review',finalScore:0,method:'manual',pauseReason:null,sequence:0};
 const prior={...sample,answers:{1:' ',2:'A',3:'B',4:''},draft:'hidden'};
 const latest={id:'last',answers:{}};
 const value={attempts:[prior,{id:'middle'},latest]};
 const digest=obj=>createHash('sha256').update(JSON.stringify(obj)).digest('hex');
 const compact=projectPracticeHistory(value,{enabled:true});
 assert.equal(compact.historyMode,'on-demand-v1');
 assert.equal('attempt' in compact,false);
 assert.deepEqual(compact.attempts,[
  {...sample,answeredCount:2,detailsLoaded:false,detailRevision:digest(prior)},
  {id:'middle',answeredCount:0,detailsLoaded:false,detailRevision:digest({id:'middle'})},
  {...latest,detailsLoaded:true,detailRevision:digest(latest)}
 ]);
 const result=projectPracticeHistory({...value,attempt:{id:'middle'}},{enabled:true});
 assert.strictEqual(result.attempt,result.attempts[1]);
 assert.equal(result.attempt.detailsLoaded,true);
 assert.equal(result.attempts[0].detailsLoaded,false);
 assert.throws(()=>projectPracticeHistory(value,{enabled:true,selectedAttemptId:'other'}),/^Error: HISTORY_ATTEMPT_NOT_FOUND$/);
 assert.equal(projectPracticeHistory(undefined,{enabled:true}),undefined);
 const partial={attempts:{}};
 assert.strictEqual(projectPracticeHistory(partial,{enabled:true}),partial);
 assert.strictEqual(projectPracticeHistory(value,{enabled:false}),value);
 assert.deepEqual(projectPracticeHistory({attempts:[]},{enabled:true}),{attempts:[],historyMode:'on-demand-v1'});
});
