import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPreHomework,DEEP_SEA_CODE} from '../src/pre-homework.js';

function fixture() {
 let decision='needs_support',student='ref',mapping='mapped';
 const saved=new Map();
 const pool={query:async(sql,params)=>{
  const key=JSON.stringify(params.slice(0,3));
  if(sql.startsWith('INSERT'))saved.set(key,{...saved.get(key),...params[3]});
  return {rows:saved.has(key)?[{marks:saved.get(key)}]:[]};
 }};
 const supportPool={query:async()=>({rows:decision?[{decision}]:[]})};
 const mappingAuthority={learner:async()=>({state:mapping,classId:'77',studentRef:student})};
 const context={snapshot:async()=>({students:[
  {public_id:'ref',erp_course_class_id:'77',erp_student_contact_id:'95',status:'approved'},
  {public_id:'other',erp_course_class_id:'77',erp_student_contact_id:'96',status:'approved'}
 ],memberships:[
  {erp_course_class_id:'77',erp_student_contact_id:'95',source_state:'active'},
  {erp_course_class_id:'77',erp_student_contact_id:'96',source_state:'active'}
 ]})};
 const pack={contentVersion:'version',version:'p1',document:'client docs',glossary:{example:'nghĩa'},
  vocabulary:Array.from({length:6},()=>({answer:1,explanation:'Đúng'})),
  practice:Array.from({length:4},()=>({kind:'word',answer:'One',evidence:['A1','A2'],explanation:'Đúng'}))};
 const b={code:DEEP_SEA_CODE,class_code:'QA225',class_id:'77',student_ref:'ref',version:'version',content_id:'id',assignment_id:'a'};
 const service=buildPreHomework({pool,supportPool,mappingAuthority,context,pack,activeClasses:new Set(['QA225'])});
 return {service,b,pool,setDecision:value=>{decision=value;},setStudent:value=>{student=value;},setMapping:value=>{mapping=value;}};
}
test('gate requires all 6 vocabulary and 4 practice items, returns solutions only after right answers',async()=>{
 const {service,b,pool}=fixture();
 await assert.rejects(service.gate(b,pool),{code:'PRE_HOMEWORK_REQUIRED'});
 assert.deepEqual((await service.open(b)).solutions,{});
 const answer=(item,value,evidence)=>service.answer(b,{version:'p1',item,answer:value,evidence});
 for(let i=0;i<6;i++)await answer('v'+i,1);
 for(let i=0;i<3;i++)await answer('p'+i,' one ',['A1','A2']);
 await assert.rejects(service.gate(b,pool),{code:'PRE_HOMEWORK_REQUIRED'});
 assert.equal((await answer('p3','one',['A1','A1'])).correct,false);
 assert.equal((await answer('p3','one',['A1','A2','A3'])).correct,false);
 assert.equal((await answer('p3','ONE',['A2','A1'])).done,true);
 await service.gate(b,pool);
 await assert.rejects(service.gate({...b,assignment_id:'other'},pool),{code:'PRE_HOMEWORK_REQUIRED'});
});
test('only current effective support displays content and unresolved native identity stays distinguishable',async()=>{
 const {service,b,pool,setDecision,setMapping}=fixture();
 const native={...b,classroom_delivery_id:'delivery'};
 setDecision('standard');
 assert.deepEqual(await service.open(native),{needsSupport:false});
 setDecision(null);
 await service.gate(native,pool);
 setDecision('needs_support');
 assert.equal((await service.open(native)).document,'client docs');
 setMapping('review');
 await assert.rejects(service.gate(native,pool),{code:'PRE_HOMEWORK_STATUS_UNAVAILABLE'});
 await service.gate({...b,code:'another'},pool);
});

test('practice gives separate answer and evidence guidance without disclosing keys',async()=>{
 const {service,b}=fixture();
 const ask=async(answer,evidence)=>{
  const r=await service.answer(b,{item:'p0',version:'p1',answer,evidence});
  assert.equal(r.correct,false);
  assert.doesNotMatch(r.feedback,/A1|A2|One/);
  return r.feedback;
 };
 assert.match(await ask('one',['A1']),/đúng.*thêm/i);
 assert.match(await ask('one',['A1','A2','A3']),/đúng.*bỏ bớt/i);
 assert.match(await ask('one',['A1','A3']),/thay/i);
 assert.match(await ask('other',['A1','A2']),/dẫn chứng.*đúng.*đáp án/i);
 assert.match(await ask('other',['A3']),/đáp án.*chọn lại/i);
 assert.equal((await service.open(b)).done,false);
});
