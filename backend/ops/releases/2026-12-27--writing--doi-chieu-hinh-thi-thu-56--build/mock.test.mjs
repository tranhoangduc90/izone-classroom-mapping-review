import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writingInput,processWriting} from './writing-worker.mjs';
import {writingInput as legacy} from '../original.mjs';
const sha='66f945553c514fd40faf5b5009cfcddfecf8effb758338970c7b701f2ce8f598';
const essay='B overtook country A in 2014 at 50%.';
const rubricVersion='mock-k56-task1-mobile-v1';
const examId='synthetic-next',writingVersion='mock-demo';
const state={id:'a',writingVersion,examId,sections:{writing:{answers:{essay}}}};
const writingFigure=Buffer.from('test only');
const bundle={examId,writingVersion,writingFigure,writing:{figure:{sha256:createHash('sha256').update(writingFigure).digest('hex')},paragraphs:[]}};
const alloc={policy:'figure-1',examId,enabledMs:1,createdMs:2};
const next=writingInput(bundle,state,rubricVersion,alloc);
test('old allocation, equality, existing exam and changed bytes',()=>{
 assert.deepEqual(writingInput(bundle,state,rubricVersion),legacy(bundle,state,rubricVersion));
 assert.equal(next.figurePolicy.version,'figure-1');
 for(const createdMs of [0,1,undefined,'2'])assert.ok(!writingInput(bundle,state,rubricVersion,{...alloc,createdMs}).figurePolicy);
 const old={examId:'mock-test-k56'};
 assert.ok(!writingInput({...bundle,...old},{...state,...old},rubricVersion,{...alloc,...old}).figurePolicy);
 assert.ok(!writingInput({...bundle,writingFigure:Buffer.from('other')},state,rubricVersion,alloc).figurePolicy);
});
async function run({extra={},change=()=>{},current=state,input={...next,imageSha256:sha}}={}){
 let finished,calls=0;
 const criteria=['GRA','TA','CC','LR'].map((code,i)=>({code,band:i?6:7,feedback:'demo',components:code==='TA'?['Đặc điểm chính và tổng quan','Dẫn chứng số liệu'].map(label=>({label,feedback:'demo'})):[]}));
 change(criteria[1].components);
 await processWriting({async claimWriting(){return {attempt_id:'a',student_id:'s',input,tries:1}},async read(){return {state:current}},async finishWriting(job,x){finished=x}},async(id,payload)=>{
 calls++;assert.ok(!Object.hasOwn(payload,'figurePolicy'));
 return {jobId:id,writingVersion,rubricVersion,status:'ready',criteria,imageSha256:sha,imageReadable:true,...extra};
 },()=>10);
 return {calls,...finished};
}
test('F1 matches without changing old score or adding calls',async()=>{
 const r=await run();assert.equal(r.calls,1);assert.equal(r.result.band,6);
 assert.equal(r.result.figureReview.matches[0].kind,'crossing');
 assert.match(r.result.figureReview.message,/dưới 40%/);
 const old=await run({input:legacy(bundle,state,rubricVersion)});
 assert.ok(!old.result.figureReview);
 assert.deepEqual(r.result.criteria,old.result.criteria);
});
test('unknown receipt, unreadable, different bytes and fifth item',async()=>{
 for(const opts of [{extra:{imageSha256:undefined}},{extra:{imageReadable:false}},{extra:{imageSha256:'other'}},{change:a=>a.push(a[0],a[0],a[1])},{change:a=>a.unshift({label:null})},{input:next}]){
 const {result}=await run(opts);assert.equal(result.figureReview.status,'unverified');assert.equal(result.band,6);
 assert.ok(result.criteria[0].components.length<=4);
 }
});
test('different exam, version or text stops before adapter',async()=>{
 for(const current of [{...state,examId:'other'},{...state,writingVersion:'other'},{...state,sections:{}}]){
 const r=await run({current});assert.equal(r.calls,0);assert.equal(r.status,'review_required');
 }
});
test('TA: code and visible label must describe the same component before display filtering',async()=>{
 for(const [one,two,ok] of [['ta_overview','ta_data',true],['ta_key_features_overview','ta_data_support',true],
  ['ta_overview','ta_key_features_overview',false],['ta_data','ta_overview',false],
  ['ta_data','ta_data_support',false],['wrong','ta_data',false],['Đặc điểm chính và tổng quan','ta_data',false],['ta_overview',null,false]]){
  const {result,calls}=await run({change:a=>{a[0].code=one;a[1].code=two}});
  assert.equal(calls,1);assert.equal(result.band,6);
  assert.equal(result.figureReview.status,ok?'reference':'unverified');
  assert.equal(result.criteria[0].components.length,2);
  assert.ok(!Object.hasOwn(result.criteria[0].components[0],'code'));
 }
});
