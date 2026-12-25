import {test} from 'node:test';
import assert from 'node:assert/strict';
import {speakingWebRooms,requireSpeakingAccount} from '../src/speaking-course67.js';
const row={class_id:'1300',class_code:'IC141',course_id:null,ready:true,student_ref:'s',name:'An'};
function rooms(...rows){
 return speakingWebRooms({query:async q=>{
  assert.match(q,/FROM mapping\.speaking67_web_members/);return {rows};
 }});
}
test('active ERP class without Classroom, next snapshot removes member',async()=>{
 const r=await rooms(row,{...row,student_ref:'v'});
 assert.deepEqual(r.classes,[{class_id:'1300',class_code:'IC141',course_id:null}]);
 assert.deepEqual(r.students(1300),['s','v'].map(student_ref=>({student_ref,name:'An',google_user_id:null})));
 assert.throws(()=>r.students('14'),/SPEAKING_ROSTER_UNAVAILABLE/);
 const empty=await rooms({...row,name:null,student_ref:null});
 assert.deepEqual(empty.students('1300'),[]);
 const stale=await rooms({...row,ready:false});
 assert.throws(()=>stale.students(1300),/SPEAKING_ROSTER_UNAVAILABLE/);
});
test('conflicts and malformed rows fail closed',async()=>{
 for(const class_id of ['0','a13','13a',''])await assert.rejects(rooms({...row,class_id}),/SPEAKING_SCOPE_INVALID/);
 for(const class_code of ['aIC1','IC','IC1X'])await assert.rejects(rooms({...row,class_code}),/SPEAKING_SCOPE_INVALID/);
 await assert.rejects(rooms({...row,ready:'true'}),/SPEAKING_SCOPE_INVALID/);
 for(const patch of [{class_id:'14'},{class_code:'IC142'},{course_id:'24'},{ready:false}])
  await assert.rejects(rooms(row,{...row,...patch}),/SPEAKING_SCOPE_CONFLICT/);
 for(const patch of [{},{name:''},{student_ref:''}])await assert.rejects(rooms(row,{...row,...patch}),/SPEAKING_MEMBER_CONFLICT/);
});
const input={assignmentCode:'67-speaking-ta_nguoi',studentRef:'s',classCode:'IC141'};
const room={classCode:'IC141',classRef:'13'},ticket='t'.repeat(43),header='Bearer '+ticket;
const service={classes:async q=>{assert.deepEqual(q,{assignmentCode:input.assignmentCode});return [room,{classCode:'IC142'}]}};
const fail=(code,message,status)=>{throw Error([code,message,status].join(' '))};
const denied=/SPEAKING_ACCOUNT_REQUIRED Hãy xác minh.*403/;
test('one lesson/class/learner, direct only',async()=>{
 await requireSpeakingAccount({...input,documentId:'doc'},null,null,fail);
 await requireSpeakingAccount(input,header,service,fail,async(u,o)=>{
  assert.equal(u,'https://ducizone.ddns.net/homework-writing67-api/api/access/practice-confirm');
  assert.equal(o.method,'POST');assert.equal(o.redirect,'error');assert.deepEqual(o.headers,{'Content-Type':'application/json'});
  assert.deepEqual(JSON.parse(o.body),{ticket,classRef:'IC141',classId:'13',studentRef:'s',code:input.assignmentCode});
  return {ok:true,json:()=>({verified:true})};
 });
});
test('reject invalid, ambiguous, or missing confirmation',async()=>{
 for(const h of [null,'','x'+header,header.slice(1),header+'-',header.slice(0,-1),'Bearer '+'!'.repeat(43)])
  await assert.rejects(requireSpeakingAccount(input,h,null,fail),denied);
 for(const a of [[],[room,room]])await assert.rejects(requireSpeakingAccount(input,header,{classes:()=>a},fail,async()=>({ok:true,json:()=>({verified:true})})),denied);
 for(const r of [{status:403},{ok:true,json:()=>({verified:false})}])await assert.rejects(requireSpeakingAccount(input,header,service,fail,async()=>r),denied);
 for(const r of [{ok:false,json:()=>({verified:true})},{ok:true,json:()=>({verified:1})},null])await assert.rejects(requireSpeakingAccount(input,header,service,fail,async()=>r),/SPEAKING_ACCOUNT_UNAVAILABLE Chưa xác minh.*503/);
});
test('no inference on empty roster, source or network failure',async()=>{
 assert.deepEqual((await rooms()).classes,[]);
 await assert.rejects(rooms(row,{...row,class_id:'15',class_code:'IC144'}),/SPEAKING_MEMBER_CONFLICT/);
 await assert.rejects(speakingWebRooms({query:async()=>{throw Error('source')}}),/source/);
 await assert.rejects(requireSpeakingAccount(input,header,{classes:()=>{throw Error('classes')}},fail),/classes/);
 for(const send of [async()=>{throw Error('timeout')},async()=>({ok:true,json:()=>({})}),async()=>({ok:true,json:()=>{throw Error('body')}})]){
  await assert.rejects(requireSpeakingAccount(input,header,service,fail,send),/SPEAKING_ACCOUNT_UNAVAILABLE/);
 }
});
