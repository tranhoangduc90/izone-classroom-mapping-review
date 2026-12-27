import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {openStore} from './store.mjs';
import {original,bindBundle,schemaName,bindSitting} from './sitting.mjs';
import {provision} from './provision.mjs';
import {processWriting,writingInput} from './writing-worker.mjs';

const [stage]=process.argv.slice(2);
const dataDir='./sitting-db',student='synthetic-only';
const a=original+'-a',b=original+'-b';
const writingFigure=Buffer.from('synthetic image');
const imageSha=createHash('sha256').update(writingFigure).digest('hex');
const writingVersion='0123456789abcdef';
const bundle={writingVersion,writingFigure,writing:{figure:{sha256:imageSha},paragraphs:[]}};
const spec=examId=>({examId,imageSha,writingVersion});
const connect=examId=>openStore({examId,dataDir});
const submit=async(store,id)=>{
 const sections={writing:{answers:{essay:'Demo '+id}}};
 const state={sections,id:randomUUID(),studentId:student,writingVersion,...(id===original?{}:{examId:id})};
 const job=writingInput(bindBundle(bundle,store.allocation),state,'mock-k56-task1-mobile-v1',store.allocation);
 assert.equal(!!job.figurePolicy,id===a);
 await store.change(student,()=>({state,job,classId:'demo',ownerHash:'fixture'}));
};
if(stage==='original'){
 const s=await connect(original);
 try{assert.equal(s.allocation,null);await submit(s,original);await s.setting('acceptance',{open:true})}finally{await s.close()}
}else if(stage==='create'){
 const c=new PGlite(dataDir);
 try{
  await c.query('CREATE ROLE mock_test_k56_app');
  await provision(c,'create',spec(b));
  await provision(c,'enable');
  await c.query('SELECT pg_sleep(0.02)');
  await provision(c,'create',spec(a));
  await provision(c,'disable');
  await assert.rejects(provision(c,'create',spec(a)));
  await assert.rejects(provision(c,'create',spec(original)));
  const rows=(await c.query('SELECT * FROM public.mock56_sitting')).rows;
  assert.equal(rows.length,2);
  for(const r of rows)assert.equal(Number(r.enabled_ms)>0,r.exam_id===a);
 }finally{await c.close()}
}else if(stage==='wrong'){
 await assert.rejects(connect(original+'-absent'),/MOCK_SITTING_UNKNOWN/);
}else if(stage==='queue-a'||stage==='queue-b'){
 const id=stage==='queue-a'?a:b;
 const s=await connect(id);
 try{
  assert.equal(s.allocation.policy,id===a?'figure-1':'legacy');
  assert.equal(await s.read(student),null);
  assert.equal(await s.claimWriting(100,randomUUID()),null);
  assert.ok(!(await s.setting('acceptance'))?.open);
  assert.throws(()=>bindBundle({...bundle,writingVersion:'other'},s.allocation),/ASSET/);
  await assert.rejects(s.change(student,()=>({state:{examId:original,writingVersion}})),/MOCK_SITTING_ATTEMPT/);
  await submit(s,id);
  if(id===a){
   const lease=await s.claimWriting(100,randomUUID());
   assert.equal(lease.input.essay,'Demo '+a);
   assert.equal(await s.claimWriting(101,randomUUID()),null);
   assert.equal(await s.finishWriting({...lease,claim_id:randomUUID()},{status:'ready',result:{band:9}}),false);
  }
 }finally{await s.close()}
}else if(['finish-a','finish-b','finish-old'].includes(stage)){
 const id=stage==='finish-a'?a:stage==='finish-b'?b:original;
 const s=await connect(id);
 try{
  let calls=0;
  const expected=(await s.read(student)).state;
  const band=id===a?7:id===b?6:5;
  assert.equal(expected.sections.writing.answers.essay,'Demo '+id);
  const grade=async(jobId,input)=>{
   calls++;
   assert.equal(jobId,expected.id);assert.equal(input.essay,'Demo '+id);
   assert.ok(!Object.hasOwn(input,'figurePolicy'));
   return {jobId,writingVersion,rubricVersion:input.rubricVersion,status:'ready',
    criteria:['TA','CC','LR','GRA'].map(code=>({code,band,feedback:'demo'}))};
  };
  await processWriting(s,grade,()=>1000000);await processWriting(s,grade,()=>2000000);
  assert.equal(calls,1);
  const result=(await s.read(student)).state.sections.writing.result;
  assert.equal(result.status,'ready');assert.equal(result.grading.band,band);
  assert.equal(!!result.grading.figureReview,id===a);
  if(id===a)assert.equal(result.grading.figureReview.status,'unverified');
  assert.deepEqual((await s.read(student)).state.sections.writing.result,result);
  assert.equal(!!(await s.setting('acceptance'))?.open,id===original);
  console.log('SCORE',id,band,calls,result.grading.figureReview?.status??'legacy');
 }finally{await s.close()}
}else throw Error(stage);
console.log('PASS',stage);
