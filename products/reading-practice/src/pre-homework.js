import {code14,state14,save14} from './lesson14-pre.js';
import {fail,hash} from './domain.js';
import {FROZEN_FOOD_CODE} from './frozen-food.js';

export const DEEP_SEA_CODE = '67-practice-reading_c19_t4_p2_deep_sea_mining';
const notReady = () => fail('PRE_HOMEWORK_STATUS_UNAVAILABLE','Chưa đối chiếu được trạng thái hỗ trợ của lớp. Hãy thử lại sau.',503);
const progressSql = 'SELECT marks FROM reading_practice.pre_homework_progress WHERE subject_key=$1 AND content_id=$2 AND pre_version=$3';

function evidenceHint(expected,selected) {
  const matches=expected.filter(id=>selected.includes(id)).length;
  if (!matches) return 'Hãy chọn lại câu dẫn chứng phù hợp với ý cần tìm.';
  if (matches===expected.length) return 'Em đã tìm đủ dẫn chứng. Hãy bỏ bớt câu không cần thiết.';
  if (matches===selected.length) return 'Giữ các câu đã chọn và tìm thêm dẫn chứng còn thiếu.';
  return 'Có câu đã khớp. Hãy thay câu không liên quan bằng dẫn chứng còn thiếu.';
}

export function buildPreHomework({pool, supportPool, mappingAuthority, context, pack, activeClasses, lesson14, frozenFood, mappingPool, report}) {
 function log(binding,action,details={}) {
  const active=binding.code===code14?lesson14:binding.code===FROZEN_FOOD_CODE?frozenFood:null;
  if(!report||!active)return;
  try {
   report({event:'reading_pre_homework',lesson:binding.code,version:active.pack?.version,
    delivery:hash(binding.assignment_id||binding.classroom_delivery_id).slice(0,16),
    binding:hash(binding.id).slice(0,16),action,...details});
  } catch { /* Diagnostics must not block a learner. */ }
 }
 function unavailable(binding,reason) {
  log(binding,'unavailable',{reason});
  notReady();
 }
 async function subjectFor(binding,classes) {
  try {
   let classId=binding.class_id,studentRef=binding.student_ref,mappedCode=binding.class_code;
   if(binding.classroom_delivery_id) {
    const identity=await mappingAuthority.learner({courseId:binding.classroom_course_id,googleUserId:binding.classroom_google_user_id});
    if(identity.state!=='mapped') notReady();
    // Classroom display names need not equal ERP class codes.
    if(classes) {
     if(!identity.classCode)notReady();
     mappedCode=identity.classCode;
     if(!classes.has(identity.classCode)) {
      if(classes.has(binding.class_code))notReady();
      return null;
     }
    }
    ({classId,studentRef}=identity);
   }
   if(classes instanceof Map && classes.get(mappedCode)!==String(classId))notReady();
   const snapshot=await context.snapshot();
   const rows=snapshot.students.filter(row=>row.public_id===studentRef &&
    row.erp_course_class_id===String(classId)&&row.status==='approved');
   if(rows.length!==1) notReady();
   const {erp_student_contact_id:contactId}=rows[0];
   if(!snapshot.memberships.some(row=>row.erp_course_class_id===String(classId)&&
    row.erp_student_contact_id===contactId&&row.source_state==='active')) notReady();
   return {classId:String(classId),contactId};
  } catch {unavailable(binding,'identity');}
 }
 async function readiness(binding,db=pool) {
  let classes, material;
  const config=binding.code===code14?lesson14:binding.code===FROZEN_FOOD_CODE?frozenFood:null;
  if(config) {
   try {classes=await config.classes(mappingPool);}catch{unavailable(binding,'scope');}
   if(!classes.size)return null;
   if(!binding.classroom_delivery_id && !classes.has(binding.class_code)) {
    if(classes instanceof Map && [...classes.values()].includes(String(binding.class_id)))unavailable(binding,'identity');
    return null;
   }
   material=config.pack;
  } else if(binding.code===DEEP_SEA_CODE && activeClasses?.has(binding.class_code))material=pack;
  else return null;
  const subject=await subjectFor(binding,classes);
  if(!subject)return null;
  if(classes && (!material || material.contentVersion!==binding.version))unavailable(binding,'material');
  let rows;
  try {
   ({rows}=await supportPool.query('SELECT decision FROM assessment_support.k67_effective_classification WHERE erp_course_class_id=$1 AND erp_student_contact_id=$2',[subject.classId,subject.contactId]));
  } catch {unavailable(binding,'classification');}
  const decision=rows[0]?.decision ?? 'pending';
  if(rows.length>1 || !['needs_support','standard','pending'].includes(decision))unavailable(binding,'classification');
  log(binding,'classified',{decision});
  if(decision!=='needs_support')return {needsSupport:false};
  if(!material || material.contentVersion!==binding.version)notReady();
  const keys=[JSON.stringify([subject.classId,subject.contactId,binding.assignment_id||binding.classroom_delivery_id]),binding.content_id,material.version];
  let saved;
  try{saved=await db.query(progressSql,keys);}catch{unavailable(binding,'progress');}
  const marks=saved.rows[0]?.marks||{};
  if(binding.code===code14)return {...state14(material,marks,Date.now()),keys,marks,material};
  const done=material.vocabulary.every((_,index)=>marks['v'+index]===true)&&material.practice.every((_,index)=>marks['p'+index]===true);
  return {needsSupport:true,done,keys,marks,material};
 }
 async function gate(binding,db) {
  const view=await readiness(binding,db);
  if(view)log(binding,view.needsSupport&&!view.done?'blocked':'allowed',counts(view));
  if(!view?.needsSupport||view.done)return;
  if(view.lesson14)fail('READING14_PRE_REQUIRED','Hãy mở lại phần ôn Buổi 14 để tiếp tục. Lượt đang làm vẫn được giữ.',409);
  // Old Pages intercept the Deep Sea code but cannot display the Frozen Food dialog.
  // Give those tabs a recovery message. Current Pages reopen the right pack directly.
  if(binding.code===FROZEN_FOOD_CODE)
   fail('FROZEN_PRE_HOMEWORK_REQUIRED','Hãy tải lại trang để mở Pre-homework Frozen Food. Các lần làm bài vẫn được giữ.',409);
  fail('PRE_HOMEWORK_REQUIRED','Em cần hoàn thành 6/6 câu từ vựng và 4/4 câu bài luyện trước khi bắt đầu lượt mới.',409);
 }
 function counts(view) {
  if(view?.lesson14)return {completedCount:Object.keys(view.outcome).length,expired:view.expired};
  if(!view.needsSupport)return {};
  const {material,marks}=view;
  return {correctVocabulary:material.vocabulary.filter((_,index)=>marks['v'+index]===true).length,
   correctPractice:material.practice.filter((_,index)=>marks['p'+index]===true).length};
 }
 function publicState(view) {
  if(!view?.needsSupport)return {needsSupport:false};
  const {material,marks,done}=view;
  return {needsSupport:true,done,completed:marks,...counts(view),
   version:material.version,
   solutions:Object.fromEntries([
    ...material.vocabulary.map((item,index)=>["v"+index,item]),
    ...material.practice.map((item,index)=>["p"+index,item])
   ].filter(([id])=>marks[id]===true).map(([id,{answer,evidence,explanation}])=>[id,{answer,evidence,explanation}]))};
 }
 async function open(binding) {
  const view=await readiness(binding);
  if(view?.needsSupport)log(binding,'opened',counts(view));
  if(view?.lesson14)return state14(view.material,view.marks,Date.now());
  return {...publicState(view),...(view?.needsSupport?{document:view.material.document,glossary:view.material.glossary}:{})};
 }
 async function answer(binding,input) {
  const view=await readiness(binding);
  if(!view?.needsSupport)fail('PRE_HOMEWORK_NOT_AVAILABLE','Hồ sơ này đang dùng luồng thông thường.',403);
  const {material,keys}=view;
  if(view.lesson14){
   if(!input.action||!input.op)notReady();
   const result=await save14(pool,keys,material,input);
   log(binding,input.action,{...counts(result),item:input.item});return result;
  }
  if(input.action)notReady();
  if(input.version!==material.version)fail('PRE_HOMEWORK_VERSION_CHANGED','Bài chuẩn bị đã đổi phiên bản. Hãy mở lại bài.',409);
  const section=input.item[0], index=Number(input.item.slice(1));
  const item=(section==='v'?material.vocabulary:material.practice)[index];
  if(!item)fail('PRE_HOMEWORK_ITEM','Không tìm thấy câu này.',404);
  const value=String(input.answer).trim();
  const equal=section==='p'&&item.kind==='word'?value.toLowerCase()===item.answer.toLowerCase():value===String(item.answer);
  const evidence=input.evidence||[];
  const evidenceCorrect=section==='v'?evidence.length===0:
   evidence.length===item.evidence.length&&item.evidence.every(id=>evidence.includes(id));
  if(!equal||!evidenceCorrect) {
   log(binding,'retry',{item:input.item,...counts(view)});
   let feedback=item.hint||'Hãy đọc lại rồi thử đáp án khác.';
   if(section==='p'){
    const answerHint=item.hint||({info:'Hãy tìm lại đoạn chứa ý đề bài.',names:'Ai đã nêu ý này?',word:'Hãy tìm lại một từ trong bài phù hợp với chỗ trống.'}[item.kind]||'Hãy đọc lại đề.');
    if(equal) feedback='Đáp án đúng. '+evidenceHint(item.evidence,evidence);
    else if(evidenceCorrect) feedback='Dẫn chứng đã đúng. Hãy sửa đáp án. '+answerHint;
    else feedback='Hãy xem lại đáp án và dẫn chứng. '+answerHint+' '+evidenceHint(item.evidence,evidence);
   }
   return {...publicState(view),correct:false,feedback};
  }
  const repeat=view.marks[input.item]===true;
  try {
   const saved=await pool.query('INSERT INTO reading_practice.pre_homework_progress(subject_key,content_id,pre_version,marks) VALUES ($1,$2,$3,$4) '+
   'ON CONFLICT (subject_key,content_id,pre_version) DO UPDATE SET marks=reading_practice.pre_homework_progress.marks || EXCLUDED.marks,updated_at=now() RETURNING marks',
    [...keys,{[input.item]:true}]);
   view.marks=saved.rows[0].marks;
  } catch {
   log(binding,'write_failed',{item:input.item});
   fail('PRE_HOMEWORK_SAVE_UNCONFIRMED','Chưa xác nhận được tiến độ. Em hãy kiểm tra lại.',503);
  }
  log(binding,'saved',{item:input.item,repeat,...counts(view)});
  view.done=material.vocabulary.every((_,i)=>view.marks['v'+i]===true)&&material.practice.every((_,i)=>view.marks['p'+i]===true);
  return {...publicState(view),correct:true,solution:{answer:item.answer,evidence:item.evidence,explanation:item.explanation}};
 }
 async function k67(b){
   const subject=await subjectFor(b);
   if(!subject?.contactId)notReady();
   const {rows}=await supportPool.query('SELECT decision FROM assessment_support.k67_effective_classification WHERE erp_course_class_id=$1 AND erp_student_contact_id=$2',[subject.classId,subject.contactId]);
   const decision=rows[0]?.decision??'pending';
   if(rows.length>1||!['needs_support','standard','pending'].includes(decision))notReady();
   return decision==='needs_support';
  }
  return {gate,open,answer,k67};
}
