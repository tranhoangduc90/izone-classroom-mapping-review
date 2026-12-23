import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const id='aaaaaaaa-1111-4444-bbbb-000000000000';
const job={id,kind:'status',sequence:2,payload:{text:'private-answer',attemptId:id},created_at:0};
const binding={code:'unit',student_ref:'test',class_code:'demo',journal_attempts:[{id,no:1}]};
for(const product of ['reading-practice','listening-practice']){
 const root='../../products/'+product+'/src/';
 const {createDocsObserver,queuedDocsReceipt,readDocsBinding}=await import(root+'docs-journal-observer.js');
 const {startPracticeJournal,stopPracticeJournal}=await import(root+'learning-journal-runtime.js');
 test(product+' preserves caller result with disabled or failed logging',async()=>{
  for(const journal of [null,{scheduleSource(){throw Error('offline')},recordProgress(){}}]){
   const observer=createDocsObserver({journal,job,binding});
   let writes=0;
   assert.equal(await observer.write({write:()=>++writes},id,{requests:[]}),1);
   assert.equal(writes,1);
  }
 });
 test(product+' lost ACK, retry and event identity',async()=>{
  const events=[];
  const journal={scheduleSource:f=>f(),recordProgress:(_,r)=>events.push(r)};
  const observer=createDocsObserver({journal,job,binding,clock:()=>200});
  observer.target({document_id:'private-doc',tab_id:'private-tab'});
  let writes=0;
  await assert.rejects(observer.write({write(){writes++;throw Error('timeout')}},id,{requests:[]}),/timeout/);
  observer.failure('DOC_TIMEOUT',false,5,true);
  assert.equal(writes,1);
  assert.deepEqual(events.map(e=>e.data.phase),['target_resolved','write_attempt','outcome_unknown','retry']);
  assert.ok(events.every(e=>e.operationId===id&&e.scope.attemptId===id));
  assert.doesNotMatch(JSON.stringify(events),/private-/);
  const receipt=()=>queuedDocsReceipt(binding,job,{id,no:1});
  assert.equal(receipt().operationId,id);
  assert.deepEqual(receipt(),receipt());
  await assert.rejects(readDocsBinding({},'wrong',job,journal),/DOCS_SCHEMA_INVALID/);
 });
 test(product+' switch and isolated lifecycle',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'practice-journal-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(join(dir,'adapters'));
  writeFileSync(join(dir,'adapters','learning-runtime.mjs'),'export function startLearningJournalRuntime({productId,allowedOrigins}){return {productId,allowedOrigins,close:()=>42}}');
  const opts={productId:product,origins:['https://example.invalid'],env:{EXAM_JOURNAL_LIBRARY_ROOT:dir}};
  assert.equal(await startPracticeJournal(opts),null);
  opts.env.EXAM_JOURNAL_ENABLED='1';
  const runtime=await startPracticeJournal(opts);
  assert.equal(runtime.productId,product);
  assert.deepEqual(runtime.allowedOrigins,opts.origins);
  assert.equal(await stopPracticeJournal(runtime),42);
  assert.equal(await stopPracticeJournal(null),undefined);
 });
}
