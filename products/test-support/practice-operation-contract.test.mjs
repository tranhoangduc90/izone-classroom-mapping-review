// Run after installing each Practice service's locked dependencies.
// No DB, journal, external identity, grading, Docs or classroom requests.
import test from 'node:test';
import assert from 'node:assert/strict';

for (const product of ['reading','listening']) {
 const root='../'+product+'-practice/src/';
 const {CODE,canonical,hash,emptyDraft}=await import(root+'domain.js');
 const services=await import(root+'service.js');
 const create=product==='reading'?services.createReadingService:services.createListeningService;
 const operationId='00000000-0000-4000-8000-000000000001';
 const attemptId='00000000-0000-4000-8000-000000000002';
 const token='synthetic-student-session';
 const proof={id:'synthetic-lease',token:'fixture-proof',owner:'tab-a'};
 const binding={id:'binding-a',student_ref:'learner-a',class_id:'class-a',
   class_code:'DEMO',assignment_id:'assignment-a',code:CODE,assignment_status:'open'};
 const schema=product+'_practice';
 function fixture({kind='resume',age=0,owner=proof.id,status='running',eligible=true,noProof=false,noLease=false,noAttempt=false}={}){
   const input=kind==='submit'?{operationId,token,attemptId,lease:proof,snapshot:emptyDraft(),method:'manual'}:{operationId,token,attemptId,owner:proof.owner};
   const fingerprint=hash(canonical(kind==='submit'?{kind,method:'manual',snapshot:input.snapshot,attemptId,lease:proof}:{kind,attemptId,owner:proof.owner}));
   const state={attempts:[{id:attemptId,no:1,code:CODE,status,usedMs:0,draft:emptyDraft(),
     lease:{id:owner,lastSeen:10000,tokenHash:'never disclose'}}],events:[],sequence:0,firstCompleted:null};
   if (noLease) delete state.attempts[0].lease;
   if (noAttempt) state.attempts=[];
   const sql=[];
   const db={release(){},async query(source,params){
     const q=source.replace(/\s+/g,' ').trim();
     sql.push(q);
     const rows=(...rows)=>({rows});
     if(['BEGIN','ROLLBACK','COMMIT'].includes(q))return rows();
     if(q.includes('FROM '+schema+'.binding b')){
       assert.ok(q.includes(schema+'.student_session'));
       assert.ok(q.includes('expires_at>now()'));
       return params[0]===hash(token)?rows({...binding}):rows();
     }
     assert.equal(params[0],binding.id);
     if(q.startsWith('SELECT state FROM '+schema+'.work WHERE binding_id=$1'))return rows({state:structuredClone(state)});
     if(q.startsWith('SELECT sequence,status,error_code FROM '+schema+'.doc_job WHERE binding_id=$1'))return rows();
     // Existing operation() ensures a work row before checking a duplicate.
     if(q.startsWith('INSERT INTO '+schema+'.work(')&&q.includes('ON CONFLICT DO NOTHING'))return rows();
     if(q.startsWith('SELECT fingerprint,response FROM '+schema+'.operation WHERE binding_id=$1 AND operation_id=$2')){
       assert.deepEqual(params,[binding.id,operationId]);
       return rows({fingerprint,response:noProof?{}:{lease:proof}});
     }
     assert.fail('Unexpected query: '+q);
   }};
   const pool={...db,connect:async()=>db};
   const context={async student(c,s){
     assert.deepEqual([c,s],[binding.class_id,binding.student_ref]);
     return eligible?{name:'Fixture'}:undefined;
   }};
   return {service:create({pool,context,clock:()=>10000+age}),sql,input};
 }
 test(product+' reads state twice without entering any write path',async()=>{
   const {service,sql}=fixture({status:'submitted'});
   const a=await service.read({token});
   const b=await service.read({token});
   assert.deepEqual(a,b);
   assert.equal(a.identity.bindingId,binding.id);
   assert.equal(a.attempts.at(-1).id,attemptId);
   assert.equal(a.attempts.at(-1).status,'submitted');
   assert.ok(sql.every(q=>q.startsWith('SELECT ')&&!q.includes('FOR UPDATE')));
   assert.ok(!JSON.stringify(a).includes('never disclose'));
   assert.equal(a.lease,undefined);
 });
 for (const [suffix,options,session,code] of [
   ['expired session',{},'expired','UNAUTHORIZED'],
   ['removed learner',{eligible:false},token,'STUDENT_NOT_ELIGIBLE']
 ]) test(product+' does not expose a draft for '+suffix,async()=>{
   const {service,sql}=fixture(options);
   await assert.rejects(service.read({token:session}),{code});
   assert.ok(!sql.some(q=>q.includes(schema+'.work')));
 });
 for(const [age,owner,status,valid] of [
   [6999,proof.id,'running',true],[7000,proof.id,'paused',true],[7001,proof.id,'running',false],
   [1,'tab-b','running',false],[2,proof.id,'submitted',false]
 ]) test([product,'existing receipt',age,owner,status].join(' '),async()=>{
   const {service,input,sql}=fixture({age,owner,status});
   const result=await service.resume(input);
   assert.deepEqual(result.lease,valid?proof:undefined);
   assert.equal(result.attempts.at(-1).status,status);
   assert.equal(sql.at(-1),'COMMIT');
   assert.equal(sql.filter(q=>q.includes(schema+'.operation ')).length,1);
 });
 test(product+' a submitted attempt without returned proof stays closed',async()=>{
   const {service,input,sql}=fixture({noProof:true,status:'submitted',kind:'submit'});
   const result=await service.submit(input);
   assert.equal(result.attempts.at(-1).status,'submitted');
   assert.equal(result.lease,undefined);
   assert.equal(sql.at(-1),'COMMIT');
 });
 for(const missing of ['noProof','noLease','noAttempt']){
   test(product+' cannot restore a previous lease with '+missing,async()=>{
     const {service,input,sql}=fixture({[missing]:true});
     const result=await service.resume(input);
     assert.equal(result.lease,undefined);
     assert.equal(result.attempts.length,missing==='noAttempt'?0:1);
     assert.equal(sql.at(-1),'COMMIT');
   });
 }
 for(const edit of [{attemptId:'another'},{owner:'other-tab'}]){
   test(product+' rejects reused operation with changed '+Object.keys(edit)[0],async()=>{
     const {service,input,sql}=fixture();
     await assert.rejects(service.resume({...input,...edit}),{code:'OPERATION_CONFLICT',message:'Mã thao tác đã dùng cho nội dung khác.'});
     assert.equal(sql.at(-1),'ROLLBACK');
   });
 }
}
