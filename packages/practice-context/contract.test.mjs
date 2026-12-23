import {test} from 'node:test';
import assert from 'node:assert/strict';

for(const product of ['reading-practice','listening-practice']){
 const dir='../../products/'+product+'/src/';
 const {createContextSnapshot:create,parseContextSnapshot:parse,CONTEXT_PRODUCT:productId}=await import(dir+'context-contract.js');
 const {createEntryContext}=await import(dir+'entry-context.js');
 const now=1700000000000;
 const payload=(id='1124',course)=>({apiVersion:1,productId,
  classes:[{erp_course_class_id:id,erp_class_name_snapshot:'Fixture',...(course===undefined?{}:{erp_course_id:course})}],
  students:[],accounts:[],memberships:[],access:[]});
 const deny=(fn,code)=>assert.throws(fn,{code});
 test(product+' retains live course scope and legacy restrictions',()=>{
  for(const course of [undefined,null]){
   assert.equal(create(payload('1124',course),now).classes.length,1);
   deny(()=>create(payload('987654321',course),now),'CONTEXT_OUTSIDE_SCOPE');
  }
  for(const id of ['1124','987654321']){
   const record=create(payload(id,'5'),now);
   assert.equal(parse(record,now).classes[0].erp_course_id,'5');
   for(const other of ['4','6','15'])deny(()=>create(payload(id,other),now),'CONTEXT_OUTSIDE_SCOPE');
   for(const bad of [5,'05','',false])deny(()=>create(payload(id,bad),now),'CONTEXT_INVALID_PAYLOAD');
  }
  const account=(email,google_subject)=>({email,google_subject,display_name:null,role:'teacher',status:'active',can_access_all_classes:false});
  const two=subject=>({...payload(),accounts:[account('one@example.org',subject),account('two@example.org',subject)]});
  assert.equal(create(two(null),now).accounts.length,2);
  deny(()=>create(two('same'),now),'CONTEXT_DUPLICATE');
  const member=erp_course_class_id=>({erp_course_class_id,erp_student_contact_id:'7',erp_student_name_snapshot:'Fixture',source_state:'active'});
  const scoped=key=>({...payload(),memberships:[member(key)]});
  assert.equal(create(scoped('1124'),now).memberships.length,1);
  deny(()=>create(scoped('1131'),now),'CONTEXT_OUTSIDE_SCOPE');
  const access=key=>({...payload(),accounts:[account('t@example.org','id')],access:[{reviewer_email:'t@example.org',erp_course_class_id:key}]});
  assert.equal(create(access('1124'),now).access.length,1);
  deny(()=>create(access('1131'),now),'CONTEXT_OUTSIDE_SCOPE');
  const mixed=payload('1124','5');
  mixed.classes.push(...payload('1131','6').classes);
  deny(()=>create(mixed,now),'CONTEXT_OUTSIDE_SCOPE');
  const dup=payload();dup.classes.push(dup.classes[0]);
  deny(()=>create(dup,now),'CONTEXT_DUPLICATE');
  deny(()=>create({...payload(),access:[{erp_course_class_id:'1124',reviewer_email:'teacher@example.invalid'}]},now),'CONTEXT_OUTSIDE_SCOPE');
 });
 test(product+' checks snapshot age, future clock skew and revision',()=>{
  const record=create(payload(),now);
  for(const delta of [-5000,-4999,0,119999,120000])assert.deepEqual(parse(record,now+delta),record);
  for(const delta of [-5001,120001])deny(()=>parse(record,now+delta),'CONTEXT_INVALID_TIME');
  for(const capturedAt of ['invalid',null,[],record.capturedAt.replace('Z','+00:00')]){
   deny(()=>parse({...record,capturedAt},now),'CONTEXT_INVALID_TIME');
  }
  deny(()=>parse({...record,sourceRevision:'0'.repeat(64)},now),'CONTEXT_REVISION_MISMATCH');
  deny(()=>parse({...record,classes:payload('1131').classes},now),'CONTEXT_REVISION_MISMATCH');
 });
 test(product+' verifies the unique current owner before returning a student',async()=>{
  const input={documentId:'doc',code:'lesson'};
  const proof={...input,verifiedAt:'fixture',courseId:'course',courseWorkId:'work',submissionId:'submission',googleUserId:'user',classId:'class',studentRef:'ref'};
  const b={id:'binding',class_id:'class',class_code:'A',student_ref:'ref',document_id:'doc',owner_proof:proof,version:2};
  const owner={courseId:'course',googleUserId:'user'};
  const resolve=(rows,current=owner,classes=[{id:'class',classCode:'A'}],student={name:'Fixture'})=>createEntryContext({
   pool:{query:async(sql,params)=>{assert.deepEqual(params,['doc','lesson']);return {rows};}},
   schema:'practice',lessonFor:x=>x,fail:code=>{throw Object.assign(new Error(code),{code});},
   context:{classes:async()=>classes,student:async(a,r)=>{assert.deepEqual([a,r],['class','ref']);return student;}},
   resolveCurrentOwner:current===null?undefined:async()=>current
  }).resolve(input);
  const valid=await resolve([b]);
  assert.deepEqual(await resolve([b],null),valid);
  assert.equal(valid.entryMode,'homework');
  assert.deepEqual(valid.students,[{id:'ref',name:'Fixture'}]);
  for(const rows of [[],[b,b]])await assert.rejects(resolve(rows),{code:'ENTRY_NOT_VERIFIED'});
  for(const k of Object.keys(proof).slice(0,7)){
   await assert.rejects(resolve([{...b,owner_proof:{...proof,[k]:null}}]),{code:'ENTRY_NOT_VERIFIED'});
  }
  for(const current of [{...owner,googleUserId:'other'},{...owner,courseId:'other'}])await assert.rejects(resolve([b],current),{code:'ENTRY_NOT_VERIFIED'});
  for(const classes of [[],[{id:'class',classCode:'B'}],[{id:'other',classCode:'A'}]])await assert.rejects(resolve([b],owner,classes),{code:'STUDENT_NOT_ELIGIBLE'});
  await assert.rejects(resolve([b],owner,undefined,null),{code:'STUDENT_NOT_ELIGIBLE'});
  const shared=p=>({...b,document_id:null,owner_proof:{homework:p}});
  assert.equal((await resolve([shared(proof)])).entryMode,'shared');
  for(const k of ['classId','studentRef'])await assert.rejects(resolve([shared({...proof,[k]:'wrong'})]),{code:'ENTRY_NOT_VERIFIED'});
 });
}
