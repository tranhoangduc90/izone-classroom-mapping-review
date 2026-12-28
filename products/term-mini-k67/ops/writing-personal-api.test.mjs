import assert from 'node:assert/strict';
import {mountPersonalWriting as mount} from './writing-personal-api.mjs';
import {createHash,randomUUID} from 'node:crypto';
const id=randomUUID(),ref=randomUUID(),snapshot={attempt:id,writing:6},items=[{essay:'Demo'}];
const jwt='synthetic-fixture';
for(const family of ['k56','k67']){
 const actions={},app={post(path,cache,auth,run){actions[path.split('/').pop()]={cache,auth,run,path}}};
 let reply,hits=[];
 const approvalPool={async query(sql,args){hits.push([sql,args]);if(reply instanceof Error)throw reply;return {rows:[{value:reply}]}}};
 const authenticate=()=>{};
 const cfg={family,approvalPool,authenticate};
 assert.throws(()=>mount(app,{...cfg,family:'bad'}),/WRITING_REVIEW_CONFIG/);
 assert.throws(()=>mount(app,{...cfg,approvalPool:null}),/WRITING_REVIEW_CONFIG/);
 mount(app,cfg);
 const data={attempt:id,receipt:ref,snapshot};
 async function check(action,result,status,error,body=data,authSource='session',teacherSessionToken=jwt){
  hits=[];reply=result;let actual=200,cache=false,ran=false,output;
  const {cache:header,auth,run,path}=actions[action];
  assert.equal(auth,authenticate);assert.equal(path,'/teacher/writing/first-review/'+action);
  const res={set(k,v){assert.equal(k,'Cache-Control');assert.equal(v,'private, no-store');cache=true},status(s){actual=s;return this},json(x){output=x}};
  header({},res,()=>{ran=true});assert.ok(cache&&ran);
  await run({body,authSource,teacherSessionToken},res);
  assert.equal(actual,status);assert.equal(output.ok,status===200);assert.equal(output.error,error);
  if(hits.length){
   const args=action==='confirm'?[id,JSON.stringify(snapshot),ref]:action==='receipt'?[id,ref]:[id];
   args.push(createHash('sha256').update(jwt).digest());
   const schema=family==='k56'?'assessment_k56':'assessment';
   assert.deepEqual(hits,[['SELECT '+schema+'.writing_personal_'+action+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') AS value',args]]);
  }else assert.ok([400,403,409].includes(status));
  return output;
 }
 for(const action of ['preview','confirm','receipt']){
  await check(action,null,403,'PERSONAL_SESSION_REQUIRED',data,'legacy');assert.equal(hits.length,0);
  await check(action,null,403,'PERSONAL_SESSION_REQUIRED',data,'session','');assert.equal(hits.length,0);
  for(const bad of [null,{}, {attempt:id+'a'}, {attempt:'x'+id}, {attempt:[id]}, {attempt:id.replaceAll('-','.')}]){
   await check(action,null,400,'INVALID_REFERENCE',bad);assert.equal(hits.length,0);
  }
  if(action!=='preview')await check(action,null,400,'INVALID_REFERENCE',{attempt:id,snapshot});
  await check(action,Object.assign(Error(),{code:'42501'}),403,'PERSONAL_SESSION_REQUIRED');
  for(const m of ['FIRST_REVIEW_CHANGED','FIRST_REVIEW_CONFLICT'])await check(action,Error(m),409,'REOPEN_REVIEW');
  await check(action,Error('offline'),503,action==='preview'?'REVIEW_UNAVAILABLE':'CHECK_RECEIPT');
 }
 const doc=await check('preview',{items,snapshot},200,undefined,{attempt:id});
 assert.deepEqual(doc.items,items);assert.deepEqual(doc.snapshot,snapshot);assert.match(doc.receipt,/^[a-f0-9-]{36}$/);
 await check('preview',{},409,'REOPEN_REVIEW');
 await check('confirm',null,409,'REOPEN_REVIEW',{...data,snapshot:{attempt:ref}});assert.equal(hits.length,0);
 await check('confirm',id,503,'CHECK_RECEIPT');
 assert.deepEqual(await check('confirm',ref,200),{ok:true,receipt:ref,state:'confirmed'});
 for(const state of [true,false,null,'true'])assert.deepEqual(await check('receipt',state,200),{ok:true,receipt:ref,state:state===true?'confirmed':'unverified'});
 await check('preview',null,409,'REOPEN_REVIEW');
 await check('confirm',null,409,'REOPEN_REVIEW',{attempt:id,receipt:ref,snapshot:null});
 assert.equal(hits.length,0);
 console.log('PASS',family);
}
