import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildPreHomework} from '../src/support-reader.js';

const b={class_id:'11',student_ref:'self'};
const s={public_id:'self',erp_course_class_id:'11',erp_student_contact_id:'23',status:'approved'};
const member={erp_course_class_id:'11',erp_student_contact_id:'23',source_state:'active'};
const doc={...b,classroom_delivery_id:'d',classroom_course_id:'c',classroom_google_user_id:'g'};
function check({students=[s],memberships=[member],binding=b,mapped={state:'mapped',classId:11,studentRef:'self'},decisions=['needs_support']}={}){
 let selected;
 const service=buildPreHomework({
  context:{snapshot:async()=>({students,memberships})},
  mappingAuthority:{learner:async input=>{assert.deepEqual(input,{courseId:'c',googleUserId:'g'});return mapped}},
  supportPool:{query:async(sql,args)=>{selected=args;return {rows:decisions.map(decision=>({decision}))}}}
 });
 return service.k67(binding).then(value=>{assert.deepEqual(selected,['11','23']);return value});
}
test('the current approved class and course mapping determine eligibility',async()=>{
 for(const binding of [b,doc]){
  assert.equal(await check({binding}),true);
  for(const decisions of [[],['standard'],['pending']])assert.equal(await check({binding,decisions}),false);
 }
 for(const decisions of [[null],['unknown'],['needs_support','standard']])await assert.rejects(check({decisions}),{code:'PRE_HOMEWORK_STATUS_UNAVAILABLE'});
});
test('an inactive member, ambiguous identity or unresolved copy cannot open this route',async()=>{
 for(const mismatch of [{public_id:'another'},{erp_course_class_id:'12'},{erp_student_contact_id:''},{status:'pending'}]){
  await assert.rejects(check({students:[{...s,...mismatch}]}));
 }
 for(const mismatch of [{erp_course_class_id:'12'},{erp_student_contact_id:'33'},{source_state:'inactive'}]){
  await assert.rejects(check({memberships:[{...member,...mismatch}]}));
 }
 for(const input of [{students:[s,s]},{students:[]},{memberships:[]},{binding:doc,mapped:{state:'pending',classId:11,studentRef:'self'}},{binding:doc,mapped:null},{binding:doc,mapped:{state:'mapped',classId:12,studentRef:'self'}}])await assert.rejects(check(input));
});
test('refuse incomplete identity before touching roster or decisions, with a recoverable message',async()=>{
 let resolutions=0;
 const service=buildPreHomework({context:{snapshot:async()=>{resolutions++;throw Error('unexpected roster')}}});
 for(const missing of [{class_id:''},{student_ref:''},{class_id:null,student_ref:null}]){
  await assert.rejects(service.k67({...b,...missing}),err=>err.status===503&&err.code==='PRE_HOMEWORK_STATUS_UNAVAILABLE'&&/thử lại/i.test(err.message));
 }
 assert.equal(resolutions,0);
});
test('use the effective class decision for this contact, including manual review',async()=>{
 let selected='';
 const service=buildPreHomework({context:{snapshot:async()=>({students:[s],memberships:[member]})},
  supportPool:{query:async sql=>{selected=sql;return {rows:[]}}}});
 assert.equal(await service.k67(b),false);
 assert.match(selected,/select decision from assessment_support\.k67_effective_classification where erp_course_class_id=\$1 and erp_student_contact_id=\$2/i);
});
