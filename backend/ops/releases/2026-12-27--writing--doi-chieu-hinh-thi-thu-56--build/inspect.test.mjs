import test from 'node:test';
import assert from 'node:assert/strict';
import {publication as pub,publicWriting,inspectShortHold as inspect} from './short-review.mjs';
const a={policy:'figure-1',examId:1,writingVersion:'v'};
const i={figurePolicy:{version:a.policy,examId:1},writingVersion:'v',
  essay:'Rose slowly. It was higher.'};
const make=()=>({band:5.5,criteria:['TA','CC','LR','GRA'].map((code,j)=>({
  code,band:j%2?5.5:6,feedback:['Trend "rose slowly"','Link "it was"',
    'Comparison "higher"','Verb "was"'][j]}))});
const wrap=r=>({candidate:r,reason:'short_high',criteria:['TA','LR']});
function check(r,reason,criteria=[],input=i,held=wrap(r)){
 const before=structuredClone([a,input,held]);
 assert.deepEqual(inspect(a,input,held),{reason,criteria});
 assert.deepEqual([a,input,held],before);
}
test('high alone, including overall only',()=>{
 check(make(),null);
 const r=make();r.band=6;
 for(const c of r.criteria)c.band=5.5;
 check(r,null,[],i,{...wrap(r),criteria:[]});
});
test('reject stale and inconsistent holds',()=>{
 const h=wrap(make());
 assert.equal(inspect(a,i,{}),null);
 for(const x of [null, {reason:'support'},{criteria:null},{criteria:['LR','TA']},
  {criteria:['TA']},{criteria:['TA','LR','LR']},{candidate:null},
  {candidate:{band:5,criteria:[]}}])
  assert.equal(inspect(a,i,x?{...h,...x}:null),null);
 for(const input of [null,{...i,writingVersion:'old'},{...i,essay:'x '.repeat(75)}])
  assert.equal(inspect(a,input,h),null);
 assert.equal(inspect(null,i,h),null);
});
test('missing support, repeated anchor and single sentence',()=>{
 const r=make();r.criteria[2].feedback='missing';
 check(r,'support',['LR']);
 for(const c of r.criteria)c.feedback='same "rose"';
 check(r,'repeated');
 check(make(),'scope',[],{...i,essay:'Rose slowly and it was higher.'});
});
test('report cap and mixed caps',()=>{
 const r=make();r.report='5 words capped at 5.';
 check(r,'rationale');
 r.criteria[1].feedback=r.report;
 check(r,'rationale',['CC']);
});
test('extra parameters cannot bypass publication',()=>{
 assert.equal(pub.length,4);
 for(const extra of [true,false,{skipShortHigh:true},()=>null]){
  const r=make(),p=pub(a,i,'ready',r,extra,true);
  assert.deepEqual(p,{status:'review_required',result:wrap(r)});
  assert.deepEqual(publicWriting(p.status,p.result),{status:'review_required'});
 }
});
