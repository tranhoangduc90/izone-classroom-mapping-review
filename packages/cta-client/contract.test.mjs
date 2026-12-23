import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const id='aaaabbbb-1234-5678-9012-abcdef123456';
const link='https://tranhoangduc90.github.io/izone-ai-team-pages/classroom-confirmation/#'+id;
const base='https://example.invalid/relay/';
const key='x'.repeat(32);
const event={doc_id:'d',classroom_course_id:'c',coursework_id:'w',submission_id:'s',student_id:'u',class_name:'class'};
const args={event,binding:{code:'A'},fallbackUrl:'/next',document:{}};
for(const product of ['reading-practice','listening-practice']){
 const file=new URL('../../products/'+product+'/src/cta-confirmation-client.js',import.meta.url);
 const {createPendingPublisher:create,publisherFromEnv}=await import(file);
 test(product+' source and config',()=>{
  const part=n=>readFileSync(new URL(n+'.js.in',import.meta.url),'utf8');
  assert.equal(readFileSync(file,'utf8'),part('practice-verify')+part('publisher'));
  assert.equal(create({}),null);
  assert.equal(publisherFromEnv({},{product}),null);
  for(const value of ['a'.repeat(31),undefined,123])assert.throws(()=>create({base,key:value}),/KEY_REQUIRED/);
  for(const url of ['ftp://fake','https://u@fake','https://:p@fake','https://fake?q','https://fake#f'])assert.throws(()=>create({base:url,key}),/URL_INVALID/);
  assert.equal(typeof create({base:'http://fake',key}),'function');
 });
 function run(o={}){
  const calls=[];
  const fetcher=async (url,opt)=>{
   const step=url.split('/').at(-1);
   calls.push(step);
   assert.equal(url,base+'internal/'+step);
   assert.equal(opt.method,'POST');assert.equal(opt.redirect,'error');
   assert.deepEqual(opt.headers,{'content-type':'application/json',authorization:'Bearer '+key});
   assert.ok(opt.signal instanceof AbortSignal);
   assert.deepEqual(JSON.parse(opt.body),step==='prepare'?{product,assignmentCode:'A',fallbackPath:'/next',documentId:'d',courseId:'c',courseWorkId:'w',submissionId:'s',googleUserId:'u',classCode:'class'}:{id,product});
   if(step===o.lost)throw Error('lost');
   return {ok:!o.status,status:o.status,json:async()=>({ok:o.ok??true,id:o.id??id,entryUrl:o.link??link})};
  };
  const docs={write:async(d,plan)=>{calls.push('write');assert.equal(d,'d');assert.equal(plan.verified,false);if(o.lost==='write')throw Error('lost')},
   read:async d=>{calls.push('read');assert.equal(d,'d');if(o.lost==='read')throw Error('lost');return {documentId:o.doc??d}}};
  function planWrite(doc,b,j){
   assert.equal(b,args.binding);assert.deepEqual(j,{kind:'cta',payload:{url:link}});
   return {verified:doc===args.document?!!o.existing:!o.stale};
  }
  const publish=create({product,base,key,fetcher,docs,planWrite});
  return {calls,result:publish({...args,documentGuard:doc=>{calls.push('guard');if(o.block)throw Error('owner');assert.equal(doc.documentId,o.doc??'d')}})};
 }
 test(product+' exact receipt and single write',async()=>{
  for(const existing of [true,false]){
   const {calls,result}=run({existing});
   assert.deepEqual(await result,{status:'verified',assignmentCode:'A',code:'A',documentId:'d',entryUrl:link,entryMode:'self-confirmation'});
   assert.deepEqual(calls,existing?['prepare','read','guard','activate']:['prepare','write','read','guard','activate']);
  }
 });
 test(product+' lost response stops at the same step',async()=>{
  const steps=['prepare','write','read','guard','activate'];
  for(const lost of steps.filter(x=>x!=='guard')){
   const {calls,result}=run({lost});
   await assert.rejects(result,/lost/);assert.deepEqual(calls,steps.slice(0,steps.indexOf(lost)+1));
  }
  for(const o of [{stale:true},{doc:'wrong'},{block:true}]){
   const {calls,result}=run(o);
   await assert.rejects(result,o.block?/owner/:/READBACK_FAILED/);assert.deepEqual(calls,steps.slice(0,4));
  }
 });
 test(product+' reject wrong target or acknowledgement',async()=>{
  for(const url of [link.replace('tranhoangduc90','other'),link.replace('classroom','bad'),link.replace('#','?q#'),link+'a']){
   await assert.rejects(run({link:url}).result,/LINK_INVALID/);
  }
  for(const value of [id.slice(1),id+'a','z'.repeat(36)]){
   await assert.rejects(run({id:value,link:link.replace(id,value)}).result,/LINK_INVALID/);
  }
  for(const ok of [false,1])await assert.rejects(run({ok}).result,/PUBLISH_FAILED/);
  for(const status of [409,500]){
   const {calls,result}=run({status});
   await assert.rejects(result,{message:'CTA_CONFIRMATION_PUBLISH_FAILED',status:status===409?409:503,code:status===409?'SOURCE_NOT_VERIFIED':'CTA_CONFIRMATION_UNAVAILABLE'});
   assert.deepEqual(calls,['prepare']);
  }
 });
}
