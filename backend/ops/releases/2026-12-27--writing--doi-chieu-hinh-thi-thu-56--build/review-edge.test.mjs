import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewCandidate} from './review-candidate.mjs';

function fixture() {
  const essay='Rose slowly. It was higher.';
  const a={examId:'mock-test-k56-future',imageSha:'a'.repeat(64),
    writingVersion:'w',policy:'figure-1',enabledMs:1,createdMs:2};
  const s={id:'attempt',classId:'C',studentId:'S',examId:a.examId,
    phase:'complete',writingVersion:'w',sections:{writing:{
      answers:{essay},result:{status:'review_required'}}}};
  const codes=['TA','CC','LR','GRA'];
  const feedback=['Trend “rose slowly”','Reference “it was”','Comparison “higher”','Verb “was”'];
  const candidate={rubricVersion:'r',figureReview:{status:'reference',imageSha256:a.imageSha},
    band:6,criteria:codes.map((code,i)=>({code,band:6,feedback:feedback[i]}))};
  const j={attempt_id:'attempt',student_id:'S',claim_id:null,status:'review_required',
    input:{essay,wordCount:5,writingVersion:'w',imageSha256:a.imageSha,
      figurePolicy:{version:'figure-1',examId:a.examId},rubricVersion:'r'},
    result:{reason:'short_high',criteria:codes,candidate}};
  return [a,j,s];
}

const ok={reason:null,criteria:[]};
function check(name,edit,want=null) {
  test(name,()=>{
    const args=fixture(),[a,j,s]=args;
    edit(a,j,s,j.input,j.result.candidate,s.sections.writing);
    const before=structuredClone(args);
    const actual=reviewCandidate(...args);
    assert.deepStrictEqual(args,before);
    assert.deepStrictEqual(actual,want);
  });
}
for(const [name,edit] of [
  ['no result',(a,j)=>delete j.result],
  ['no figure policy',(a,j,s,i)=>delete i.figurePolicy],
  ['no answers',(a,j,s,i,c,w)=>delete w.answers],
  ['no criteria',(a,j,s,i,c)=>delete c.criteria],
  ['null row',(a,j,s,i,c)=>c.criteria[1]=null],
  ['prefixed exam',(a,j,s,i)=>a.examId=s.examId=i.figurePolicy.examId='x'+a.examId],
  ['both queued',(a,j,s,i,c,w)=>j.status=w.result.status='queued'],
  ['long digest',(a,j,s,i,c)=>a.imageSha=i.imageSha256=c.figureReview.imageSha256='a'.repeat(65)]
])check(name,edit);

test('reject invalid snapshots before calling the real inspector',async()=>{
  const {registerHooks}=await import('node:module');
  const real=await import('./short-review.mjs');
  const url=new URL('./short-review.mjs',import.meta.url).href;
  const calls=[];
  const key=Symbol.for('g1076.inspect');
  globalThis[key]=(...args)=>{
    calls.push(args);
    return real.inspectShortHold(...args);
  };
  const hooks=registerHooks({
    resolve(spec,ctx,next){
      const r=next(spec,ctx);
      return r.url===url?{...r,url:url+'?observe'}:r;
    },
    load(id,ctx,next){
      if(id!==url+'?observe')return next(id,ctx);
      return {format:'module',shortCircuit:true,
        source:"export const inspectShortHold=globalThis[Symbol.for('g1076.inspect')]"};
    }
  });
  try{
    const {reviewCandidate:run}=await import('./review-candidate.mjs?observe');
    const [a,j,s]=fixture();
    assert.deepEqual(run(a,j,s),ok);
    assert.deepEqual(calls.splice(0),[[a,j.input,j.result]]);
    for(const edit of [
      (a,i,c)=>a.policy=i.figurePolicy.version='legacy',
      (a,i,c)=>i.figurePolicy.version='legacy',
      (a,i,c)=>i.figurePolicy.examId='mock-test-k56-other',
      (a,i,c)=>c.criteria.reverse(),
      (a,i,c)=>{c.criteria.pop();c.band=4.5},
      ...[-1,10,6.25,null].map(x=>(a,i,c)=>{
        c.criteria[0].band=x;
        c.band=Math.floor((18+Number(x))/2)/2;
      })
    ]){
      const [a,j,s]=fixture();
      edit(a,j.input,j.result.candidate);
      assert.equal(run(a,j,s),null);
      assert.equal(calls.length,0,String(edit));
    }
  }finally{hooks.deregister();delete globalThis[key]}
});
