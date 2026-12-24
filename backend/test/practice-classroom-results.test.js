import test from 'node:test';
import assert from 'node:assert/strict';
import {createPracticeObservation} from '../src/test-practice-observation.js';

const token='B'.repeat(43), attemptId='attempt';
for(const schema of ['reading_practice','listening_practice']){
 test(schema+' observes only the verified owner and submitted attempt across refreshes',async()=>{
  const row={binding_id:'binding',student_ref:'learner',assignment_id:'delivery',classroom_id:'delivery',classroom_name:'Student',class_id:null,class_code:'Class',code:'lesson',result_exists:true,attempts_type:'array'};
  const unit={...row,id:'binding',document_id:'doc',tab_id:'tab',student_state:{valid:true,attempts:[{id:attemptId,no:1,status:'submitted',valid:true,resultRevision:'r'}],events:[],docStates:[]}};
  let eligible=true;
  const pool={async query(sql){
   if(sql.includes('teacher_session'))return {rows:[]};
   assert.ok(sql.includes('LEFT JOIN '+schema+'.classroom_delivery d ON d.id=b.classroom_delivery_id AND b.assignment_id IS NULL'));
   assert.ok(sql.includes('b.cta_verified_at IS NOT NULL'));
   assert.ok(sql.includes('COALESCE(a.id,d.id) AS assignment_id'));
   assert.ok(sql.includes('c.id=COALESCE(a.content_id,d.content_id)'));
   return {rows:sql.includes('student_watched')?[unit]:[{...row}]};
  }};
  const service=createPracticeObservation({schema,pool,context:{async student(c,s){
   assert.equal(c,'internal');assert.equal(s,row.student_ref);return eligible?{name:'Native'}:null;
  }},fail(code,message){assert.ok(message);throw Error(code);}});
  const open=()=>service.studentGuard({token,attemptId});
  const {scope,guard}=await open();
  const session={binding_id:'binding'};
  const read=async()=>{
   const {states}=await service.read({scopes:[scope],guards:[guard]});
   const base=states.get(scope.key);
   if(unit.classroom_id)assert.deepEqual(base.rows,[]);
   return guard.state(base,await guard.verify(session));
  };
  const first=await read();
  assert.equal(first.identity.documentId,'doc');
  assert.equal(first.identity.documentUrl,'https://docs.google.com/document/d/doc/edit?tab=tab');
  assert.equal(first.identity.name,'Student');
  assert.equal(first.identity.entryMode,'classroom');
  assert.equal(first.identity.assignmentId,'delivery');
  assert.equal(first.attemptId,attemptId);
  assert.deepEqual(await read(),first);
  for(const [key,value] of Object.entries({student_ref:'other',assignment_id:'other',classroom_id:null,classroom_name:null})){
   const before=unit[key];unit[key]=value;await assert.rejects(read,/ACCESS_DENIED/);unit[key]=before;
  }
  session.binding_id='other';await assert.rejects(read,/UNAUTHORIZED/);
  row.classroom_name=null;await assert.rejects(open,/STUDENT_NOT_ELIGIBLE/);
  row.classroom_id=null;row.class_id='internal';eligible=false;await assert.rejects(open,/STUDENT_NOT_ELIGIBLE/);
  eligible=true;const native=await open();
  Object.assign(unit,row);
  const base=(await service.read({scopes:[native.scope],guards:[native.guard]})).states.get(native.scope.key);
  assert.equal(base.rows.length,1);
  assert.equal(native.guard.state(base,{member:{name:'Native'}}).identity.entryMode,'homework');
  unit.document_id=null;
  const shared=native.guard.state(base,{member:{name:'Native'}}).identity;
  assert.equal(shared.entryMode,'shared');
  assert.equal(shared.documentId,null);
  assert.equal(shared.documentUrl,null);
  const a={...native.scope,key:'a',classId:'elsewhere'},b={...native.scope,key:'b',code:'different'};
  const {states}=await service.read({scopes:[a,b],guards:[native.guard]});
  assert.equal(states.get('a').rows.length,0);
  assert.equal(states.get('b').rows.length,0);
  let calls=0;
  const duplicate={...native.scope,get classId(){calls++;return 'internal';}};
  await service.read({scopes:[native.scope,duplicate],guards:[native.guard]});
  assert.equal(calls,0);
  row.result_exists=false;await assert.rejects(open,/RESULT_NOT_AVAILABLE/);
 });
}
