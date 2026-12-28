import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {randomUUID} from 'node:crypto';
const deps=new Map([
  ['./review-candidate.mjs','export const reviewCandidate=()=>({reason:null,criteria:[]})'],
  ['./short-review.mjs','export const publicWriting=(status,result)=>({status,grading:result})']
]);
const hook=registerHooks({resolve(s,c,next){
  return deps.has(s)?{shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(deps.get(s))}:next(s,c);
}});
const {reviewStore}=await import('./review-store.mjs');
hook.deregister();

const body={examId:'mock-test-k56-future',attemptId:randomUUID(),studentId:'S',classId:'C'};
const alloc={policy:'figure-1',examId:body.examId};
const conflict={message:'REVIEW_CONFLICT'};
function lab(a=alloc){
  const owner={subject:'X',email:'demo@example.invalid',enabled:true};
  const auth={...owner,classIds:['C'],expires:20};
  const row={attempt_id:body.attemptId,student_id:'S',input:{essay:'a',wordCount:1},
    result:{candidate:{band:6}},state:{classId:'C',sections:{writing:{}}}};
  const rows=[[],[row],[],[{attempt_id:body.attemptId}],[{student_id:'S'}]];
  const x={owner,auth,rows,commits:0,queries:0};
  const engine={async transaction(fn){
    let i=0;
    const out=await fn({async query(){
      x.queries++;
      x.at?.(i);
      return {rows:rows[i++]};
    }});
    if(i>2)x.commits++;
    return out;
  }};
  const run=reviewStore(engine,a,owner,()=>10);
  x.preview=()=>run('preview',body,auth);
  x.confirm=({receipt,snapshot})=>run('confirm',{...body,receipt,snapshot},auth);
  return x;
}

test('allocation, owner configuration and expiry',async()=>{
  for(const a of [null,{...alloc,policy:'other'},{...alloc,examId:'mock-test-k56-other'}])
    await assert.rejects(lab(a).preview(),conflict);
  for(const field of ['email','subject'])for(const value of [null,42,'',' ']){
    const x=lab();x.owner[field]=value;
    await assert.rejects(x.preview(),conflict);
    assert.equal(x.queries,0);
  }
  const x=lab();x.auth.expires=20.5;
  await assert.rejects(x.preview(),conflict);
});

test('missing, duplicate and wrong returned rows',async()=>{
  for(const [i,k] of [[1,'attempt_id'],[1,'student_id'],[3,'attempt_id'],[4,'student_id']])
    for(const mode of ['empty','duplicate','wrong']){
      const x=lab(),p=await x.preview(),[r]=x.rows[i];
      x.rows[i]=mode==='empty'?[]:mode==='duplicate'?[r,r]:[{...r,[k]:'other'}];
      await assert.rejects(x.confirm(p),conflict);
      assert.equal(x.commits,0);
    }
});

test('disable or change owner during selection or final update',async()=>{
  for(const when of [1,4])for(const field of ['enabled','subject','email']){
    const x=lab(),p=await x.preview();
    x.at=i=>{if(i===when)x.owner[field]=field==='enabled'?false:'other'};
    await assert.rejects(x.confirm(p),conflict);
    assert.equal(x.queries,when===1?4:7);
    assert.equal(x.commits,0);
  }
});

test('each write failure aborts the fake transaction',async()=>{
  for(const when of [2,3,4]){
    const x=lab(),p=await x.preview();
    x.at=i=>{if(i===when)throw Error('write failed')};
    await assert.rejects(x.confirm(p),/write failed/);
    assert.equal(x.commits,0);
  }
});

test('crossed previews and altered job state',async()=>{
  const x=lab(),p=await x.preview(),q=await x.preview();
  for(const [a,b] of [[p,q],[q,p]])
    await assert.rejects(x.confirm({...a,receipt:b.receipt}),conflict);
  x.rows[1][0].state.sections.writing={revision:2};
  await assert.rejects(x.confirm(q),conflict);
  assert.equal(x.commits,0);
});
