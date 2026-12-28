import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectShortHold as inspect} from './short-review.mjs';

const a={policy:'figure-1',examId:1,writingVersion:'v'};
const i={figurePolicy:{version:a.policy,examId:1},writingVersion:'v',
  essay:'Rose slowly. It was higher.'};
function held(){
  const criteria=['TA','CC','LR','GRA'].map((code,j)=>({code,band:0,
    feedback:['Trend “rose slowly”','Link “it was”','Compare “higher”','Verb “was”'][j]}));
  return {reason:'short_high',criteria:[],candidate:{band:9,criteria}};
}
test('endpoints and nonnumeric or fractional bands',()=>{
  const h=held();
  assert.deepEqual(inspect(a,i,h),{reason:null,criteria:[]});
  for(const value of ['9',6.25,null]){
    const bad=held(); bad.candidate.band=value;
    assert.equal(inspect(a,i,bad),null);
  }
});
test('matching empty high list cannot excuse missing or invalid rows',()=>{
  for(const edit of [r=>r.pop(),r=>r.reverse(),r=>r[0]=null,r=>r[1].code='TA']){
    const h=held(); edit(h.candidate.criteria);
    assert.equal(inspect(a,i,h),null);
  }
});
test('malformed and valid components',()=>{
  for(const components of [{},[{},null]]){
    const h=held(); h.candidate.criteria[0].components=components;
    assert.equal(inspect(a,i,h),null);
  }
  const h=held();
  Object.assign(h.candidate.criteria[0],{feedback:'',components:[{feedback:'Trend “rose slowly”'}]});
  assert.deepEqual(inspect(a,i,h),{reason:null,criteria:[]});
});
test('status and reason must each match independently',()=>{
  const h=held();
  assert.equal(inspect(a,{...i,essay:''},h),null);
  h.candidate.reason='short_high';
  assert.equal(inspect(null,i,h),null);
});
test('legacy passthrough cannot impersonate a hold',()=>{
  const h=held();
  h.candidate.reason=h.reason;
  h.criteria=h.candidate.criteria;
  assert.equal(inspect({policy:'legacy'},i,h),null);
});
test('inspector supplies normalized word count to real length helper',async()=>{
  const {registerHooks}=await import('node:module');
  const url=new URL('./short-length.mjs',import.meta.url).href;
  const real=await import(url);
  const calls=[];
  const key=Symbol.for('g1069.length');
  globalThis[key]=(...args)=>{
    calls.push(args.slice(0,2));
    return real.reviewLength(...args);
  };
  const hooks=registerHooks({load(id,ctx,next){
    if(id!==url+'?observe')return next(id,ctx);
    return {format:'module',shortCircuit:true,
      source:"export const reviewLength=globalThis[Symbol.for('g1069.length')]"};
  },resolve(spec,ctx,next){
    const r=next(spec,ctx);
    return r.url===url?{...r,url:url+'?observe'}:r;
  }});
  try{
    const {inspectShortHold}=await import('./short-review.mjs?observe');
    const input={...i,essay:'  Rose  slowly.\tIt was higher. \u2060 '};
    assert.deepEqual(inspectShortHold(a,input,held()),{reason:null,criteria:[]});
    assert.deepEqual(calls,[[1,5]]);
  }finally{hooks.deregister();delete globalThis[key]}
});
