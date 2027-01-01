// Keep the existing lesson 11, 13 and 14 gates and their progress store intact.
import {buildPreHomework as buildExisting} from './pre-homework.js';
import {fail} from './domain.js';

const unavailable=()=>fail('PRE_HOMEWORK_STATUS_UNAVAILABLE','Chưa đối chiếu được trạng thái hỗ trợ của lớp. Hãy thử lại sau.',503);

export function buildPreHomework(options){
 const existing=buildExisting(options);
 const {context,mappingAuthority,supportPool}=options;
 async function decision67(binding){
  let classId=binding.class_id,studentRef=binding.student_ref;
  try{
   if(binding.classroom_delivery_id){
    const mapped=await mappingAuthority.learner({courseId:binding.classroom_course_id,googleUserId:binding.classroom_google_user_id});
    if(mapped?.state!=='mapped')return unavailable();
    ({classId,studentRef}=mapped);
   }
   if(!classId||!studentRef)return unavailable();
   const snapshot=await context.snapshot(),course=String(classId);
   const students=snapshot.students.filter(s=>s.public_id===studentRef&&s.erp_course_class_id===course&&s.status==='approved');
   if(students.length!==1)return unavailable();
   const contact=students[0].erp_student_contact_id;
   if(!contact||!snapshot.memberships.some(m=>m.erp_course_class_id===course&&m.erp_student_contact_id===contact&&m.source_state==='active'))return unavailable();
   const {rows}=await supportPool.query('SELECT decision FROM assessment_support.k67_effective_classification WHERE erp_course_class_id=$1 AND erp_student_contact_id=$2',[course,contact]);
   if(rows.length===0)return 'pending';
   if(rows.length!==1||!['needs_support','standard','pending'].includes(rows[0].decision))return unavailable();
   return rows[0].decision;
  }catch{return unavailable()}
 }
 return {...existing,decision67,k67:async b=>(await decision67(b))==='needs_support'};
}
