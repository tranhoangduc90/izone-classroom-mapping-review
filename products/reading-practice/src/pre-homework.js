import {fail} from './domain.js';

export const DEEP_SEA_CODE = '67-practice-reading_c19_t4_p2_deep_sea_mining';
const notReady = () => fail('PRE_HOMEWORK_STATUS_UNAVAILABLE','Chưa đối chiếu được trạng thái hỗ trợ của lớp. Hãy thử lại sau.',503);
const progressSql = 'SELECT marks FROM reading_practice.pre_homework_progress WHERE subject_key=$1 AND content_id=$2 AND pre_version=$3';

export function buildPreHomework({pool, supportPool, mappingAuthority, context, pack, activeClasses}) {
 const enabled = binding => binding.code===DEEP_SEA_CODE && activeClasses.has(binding.class_code);
 function supportedPack(binding) {
  if(!pack || pack.contentVersion!==binding.version) notReady();
  return pack;
 }
 async function subjectFor(binding) {
  try {
   let classId=binding.class_id,studentRef=binding.student_ref;
   if(binding.classroom_delivery_id) {
    const identity=await mappingAuthority.learner({courseId:binding.classroom_course_id,googleUserId:binding.classroom_google_user_id});
    if(identity.state!=='mapped') notReady();
    ({classId,studentRef}=identity);
   }
   const snapshot=await context.snapshot();
   const rows=snapshot.students.filter(row=>row.public_id===studentRef &&
    row.erp_course_class_id===String(classId)&&row.status==='approved');
   if(rows.length!==1) notReady();
   const {erp_student_contact_id:contactId}=rows[0];
   if(!snapshot.memberships.some(row=>row.erp_course_class_id===String(classId)&&
    row.erp_student_contact_id===contactId&&row.source_state==='active')) notReady();
   return {classId:String(classId),contactId};
  } catch {notReady();}
 }
 async function readiness(binding,db=pool) {
  if(!enabled(binding))return null;
  const subject=await subjectFor(binding);
  let rows;
  try {
   ({rows}=await supportPool.query('SELECT decision FROM assessment_support.k67_effective_classification WHERE erp_course_class_id=$1 AND erp_student_contact_id=$2',[subject.classId,subject.contactId]));
  } catch {notReady();}
  const decision=rows[0]?.decision ?? 'pending';
  if(rows.length>1 || !['needs_support','standard','pending'].includes(decision))notReady();
  if(decision!=='needs_support')return {needsSupport:false};
  const material=supportedPack(binding);
  const keys=[JSON.stringify([subject.classId,subject.contactId,binding.assignment_id||binding.classroom_delivery_id]),binding.content_id,material.version];
  const saved=await db.query(progressSql,keys);
  const marks=saved.rows[0]?.marks||{};
  const done=material.vocabulary.every((_,index)=>marks['v'+index]===true)&&material.practice.every((_,index)=>marks['p'+index]===true);
  return {needsSupport:true,done,keys,marks,material};
 }
 async function gate(binding,db) {
  const view=await readiness(binding,db);
  if(view?.needsSupport&&!view.done)fail('PRE_HOMEWORK_REQUIRED','Em cần hoàn thành 6/6 câu từ vựng và 4/4 câu bài luyện trước khi bắt đầu lượt mới.',409);
 }
 function publicState(view) {
  if(!view?.needsSupport)return {needsSupport:false};
  const {material,marks,done}=view;
  return {needsSupport:true,done,completed:marks,
   correctVocabulary:material.vocabulary.filter((_,index)=>marks['v'+index]===true).length,
   correctPractice:material.practice.filter((_,index)=>marks['p'+index]===true).length,
   version:material.version,
   solutions:Object.fromEntries([
    ...material.vocabulary.map((item,index)=>["v"+index,item]),
    ...material.practice.map((item,index)=>["p"+index,item])
   ].filter(([id])=>marks[id]===true).map(([id,{answer,evidence,explanation}])=>[id,{answer,evidence,explanation}]))};
 }
 async function open(binding) {
  const view=await readiness(binding);
  return {...publicState(view),...(view?.needsSupport?{document:view.material.document,glossary:view.material.glossary}:{})};
 }
 async function answer(binding,input) {
  const view=await readiness(binding);
  if(!view?.needsSupport)fail('PRE_HOMEWORK_NOT_AVAILABLE','Hồ sơ này đang dùng luồng thông thường.',403);
  const {material,keys}=view;
  if(input.version!==material.version)fail('PRE_HOMEWORK_VERSION_CHANGED','Bài chuẩn bị đã đổi phiên bản. Hãy mở lại bài.',409);
  const section=input.item[0], index=Number(input.item.slice(1));
  const item=(section==='v'?material.vocabulary:material.practice)[index];
  if(!item)fail('PRE_HOMEWORK_ITEM','Không tìm thấy câu này.',404);
  const value=String(input.answer).trim();
  const equal=section==='p'&&item.kind==='word'?value.toLowerCase()===item.answer.toLowerCase():value===String(item.answer);
  const evidence=input.evidence||[];
  const evidenceCorrect=section==='v'?evidence.length===0:
   evidence.length===item.evidence.length&&item.evidence.every(id=>evidence.includes(id));
  if(!equal||!evidenceCorrect) return {...publicState(view),correct:false,
   feedback:equal?'Đáp án đã khớp. Hãy đọc lại và chọn đủ câu chứa thông tin.':'Hãy đọc lại rồi thử đáp án khác.'};
  await pool.query('INSERT INTO reading_practice.pre_homework_progress(subject_key,content_id,pre_version,marks) VALUES ($1,$2,$3,$4) '+
   'ON CONFLICT (subject_key,content_id,pre_version) DO UPDATE SET marks=reading_practice.pre_homework_progress.marks || EXCLUDED.marks,updated_at=now()',
   [...keys,{[input.item]:true}]);
  const saved=await pool.query(progressSql,keys);
  view.marks=saved.rows[0].marks;
  view.done=material.vocabulary.every((_,i)=>view.marks['v'+i]===true)&&material.practice.every((_,i)=>view.marks['p'+i]===true);
  return {...publicState(view),correct:true,solution:{answer:item.answer,evidence:item.evidence,explanation:item.explanation}};
 }
 return {gate,open,answer};
}
