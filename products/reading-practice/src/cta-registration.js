import {createHmac} from 'node:crypto';
import {CODE,fail,hash} from './domain.js';
import {ctaParagraphs,findCtaLabels,planDocWrite} from './docs.js';
import {authoredLesson} from './authored-content.js';
import {lessonFor,ROBOTS_CODE} from './lessons.js';

// Đọc đủ tab và bảng lồng; chỉ nhận một CTA Reading đi cùng đúng mã ngay phía dưới.
function documentParagraphs(document){
 const paragraphs=[];
 function tabs(items){
  for(const tab of items||[]){
   const tabId=tab.tabProperties?.tabId;
   for(const paragraph of ctaParagraphs(tab.documentTab?.body?.content)){
    paragraphs.push({...paragraph,tabId,text:paragraph.text.trim()});
   }
   tabs(tab.childTabs);
  }
 }
 tabs(document.tabs);
 return paragraphs;
}
export function findReadingCta(document,code=CODE){
 const paragraphs=documentParagraphs(document);
 const labels=findCtaLabels(paragraphs).map(match=>match.last),codes=paragraphs.filter(p=>p.text===code);
 if(!labels.length&&!codes.length)return null;
 if(labels.length!==1||codes.length!==1)fail('CTA_SCOPE_AMBIGUOUS','CTA hoặc mã Reading bị thiếu/trùng.');
 const index=paragraphs.indexOf(labels[0]);
 const next=paragraphs.slice(index+1).find(p=>p.text);
 if(next!==codes[0]||next.tabId!==labels[0].tabId)fail('CTA_CODE_MISMATCH','Mã Reading phải nằm ngay dưới đúng CTA trong cùng tab.');
 return{tabId:labels[0].tabId};
}

// Khi Homework đã được đăng ký cá nhân, đối soát đúng link đó thay vì đòi
// binding link chung của một lần giao khác. Nhánh này chỉ đọc.
async function readPersonalCta({pool,event,owner,target,code,document,pageBase}){
 const {rows}=await pool.query(`SELECT b.id AS binding_id,b.assignment_id,b.student_ref,b.tab_id,b.entry_hash,b.owner_proof,
   b.cta_verified_at,a.class_id,a.class_code,a.source_course_id,a.source_work_id,a.status AS assignment_status,
   c.code,j.status AS job_status,j.payload->>'url' AS entry_url
  FROM reading_practice.binding b JOIN reading_practice.assignment a ON a.id=b.assignment_id
  JOIN reading_practice.content c ON c.id=a.content_id
  LEFT JOIN reading_practice.doc_job j ON j.binding_id=b.id AND j.sequence=0 AND j.kind='cta'
  WHERE b.document_id=$1`,[event.doc_id]);
 const [b]=rows;
 if(!b)return null;
 const proof=b.owner_proof;
 if(rows.length!==1||b.class_id!==owner.classId||b.class_code!==event.class_name||b.student_ref!==owner.studentRef
   ||b.code!==code||b.tab_id!==target.tabId||b.source_course_id!==event.classroom_course_id||b.source_work_id!==event.coursework_id
   ||!proof?.verifiedAt||proof.fixtureOnly||proof.code!==code||proof.tabId!==b.tab_id||proof.documentId!==event.doc_id
   ||proof.googleUserId!==event.student_id||proof.courseId!==b.source_course_id||proof.courseWorkId!==b.source_work_id
   ||proof.submissionId!==event.submission_id){
  fail('DOC_IDENTITY_MISMATCH','Hồ sơ cá nhân không khớp lần giao và bản Docs đã đối chiếu.');
 }
 if(!b.cta_verified_at||b.job_status!=='verified'||b.assignment_status!=='open'){
  fail('CTA_PENDING','Link cá nhân chưa được mở và đọc lại.',503);
 }
 const href=URL.canParse(b.entry_url)?new URL(b.entry_url):null;
 const token=href&&new URLSearchParams(href.hash.slice('#login?'.length)).get('entry');
 const expected=new URL(pageBase);
 expected.searchParams.set('assignmentCode',code);
 expected.searchParams.set('documentId',event.doc_id);
 expected.hash='login?entry='+token;
 if(!token||!/^[-_a-zA-Z0-9]{43}$/.test(token)||hash(token)!==b.entry_hash||expected.href!==href.href){
  fail('CTA_STORED_LINK_INVALID','Link cá nhân đã lưu không khớp bài.');
 }
 const binding={document_id:event.doc_id,tab_id:target.tabId,code};
 if(!planDocWrite(document,binding,{kind:'cta',payload:{url:href.href}}).verified){
  fail('DOC_READBACK_FAILED','CTA đọc lại chưa khớp link cá nhân đã đăng ký.',503);
 }
 return {documentId:event.doc_id,status:'verified',code,entryMode:'homework',
   bindingId:b.binding_id,assignmentId:b.assignment_id,studentRef:owner.studentRef,entryUrl:href.href};
}

// Nhận một sự kiện Classroom đã chuẩn hóa; đối chiếu chủ Docs trước đăng ký, giữ link ổn định khi chạy lại.
// Hàng Docs hiện có chịu trách nhiệm ghi/đọc lại; timeout trả lỗi để thử lại an toàn, không báo đã gắn khi mới xếp hàng.
export function createCtaRegistrar({pool,service,context,docs,resolveOwner,publishPending,verifyClassroomCopy,pageBase,entryKey,contentVersion,code=CODE,legacyCtaSources=new Set((process.env.READING_LEGACY_CTA_SOURCES||'').split(',').filter(Boolean)),waitMs=12000,sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 return async event=>{
  const document=await docs.read(event.doc_id);
  if(document.documentId!==event.doc_id)fail('DOC_IDENTITY_MISMATCH','Nguồn Docs trả sai tài liệu.');
  // Mã hiển thị trong Docs quyết định bài; hyperlink cũ không được dùng để chọn buổi.
  const legacyScope=legacyCtaSources.has(event.classroom_course_id+':'+event.coursework_id);
  const authoredCodes=documentParagraphs(document)
   .filter(p=>authoredLesson(p.text)||p.text===ROBOTS_CODE||(legacyScope&&p.text===CODE)).map(p=>p.text);
  if(authoredCodes.length>1)fail('CTA_SCOPE_AMBIGUOUS','Có nhiều mã Reading mới trong tài liệu.');
  if(!authoredCodes.length)return{documentId:event.doc_id,status:'not_applicable',code};
  const selectedCode=authoredCodes[0],shared=true;
  const target=findReadingCta(document,selectedCode);
  if(!target)return{documentId:event.doc_id,status:'not_applicable',code};
  const checkOpen=async()=>{
   const catalog=await service.lessonCatalog({code:selectedCode});
   if(!catalog.classes.some(c=>c.classCode===event.class_name))fail('CTA_CLASS_MISMATCH','Lớp chưa mở bài Reading.',403);
  };
  if(event.check_only)await checkOpen();
  await verifyClassroomCopy(event);
  if(event.check_only){
   return {documentId:event.doc_id,status:'eligible',code:selectedCode};
  }
  let owner;
  try { owner=await resolveOwner({courseId:event.classroom_course_id,googleUserId:event.student_id}); }
  catch(error){
   if(!publishPending||error.code!=='OWNER_NOT_MAPPED')throw error;
   await checkOpen();
   const fallback=new URL(pageBase);
   fallback.search=new URLSearchParams({lesson:selectedCode,mode:'student',class:event.class_name}).toString();
   return publishPending({event,document,binding:{document_id:event.doc_id,tab_id:target.tabId,code:selectedCode},fallbackUrl:fallback.href});
  }
  const snapshot=await context.snapshot();
  const found=snapshot.classes.filter(c=>c.erp_course_class_id===owner.classId&&c.erp_class_name_snapshot===event.class_name);
  if(found.length!==1)fail('CTA_CLASS_MISMATCH','Lớp sự kiện không khớp mapping đã duyệt.',403);
  const personal=await readPersonalCta({pool,event,owner,target,code:selectedCode,document,pageBase});
  if(personal)return personal;
  if(shared){
   const registered=await service.registerSharedHomework({code:selectedCode,classId:owner.classId,classCode:event.class_name,studentRef:owner.studentRef,
    documentId:event.doc_id,tabId:target.tabId,courseId:event.classroom_course_id,courseWorkId:event.coursework_id,submissionId:event.submission_id});
   const binding={document_id:event.doc_id,tab_id:target.tabId,code:selectedCode},job={kind:'cta',payload:{url:registered.entryUrl}};
   if(!planDocWrite(document,binding,job).verified)await pool.query(`UPDATE reading_practice.doc_job SET status='pending',available_at=now(),attempts=0,verified_at=null
    WHERE binding_id=$1 AND kind='cta' AND sequence=0 AND status='verified'`,[registered.bindingId]);
   const deadline=Date.now()+waitMs;
   do{
    const state=(await pool.query("SELECT status,error_code FROM reading_practice.doc_job WHERE binding_id=$1 AND kind='cta' AND sequence=0",[registered.bindingId])).rows[0];
    if(state?.status==='blocked')fail('CTA_WRITE_BLOCKED','Chưa gắn được CTA: '+state.error_code,409);
    if(state?.status==='verified'){
     if(!planDocWrite(await docs.read(event.doc_id),binding,job).verified)fail('DOC_READBACK_FAILED','CTA đọc lại chưa khớp link chung.',503);
     return{documentId:event.doc_id,status:'verified',code:selectedCode,entryMode:'shared',bindingId:registered.bindingId,
      assignmentId:registered.assignmentId,studentRef:owner.studentRef,entryUrl:registered.entryUrl};
    }
    if(Date.now()>=deadline)break;
    await sleep(250);
   }while(true);
   fail('CTA_PENDING','CTA chung đang chờ ghi; thử lại cùng sự kiện để kiểm kết quả.',503);
  }
  const old=(await pool.query(`SELECT b.entry_hash,j.payload FROM reading_practice.binding b
   JOIN reading_practice.doc_job j ON j.binding_id=b.id AND j.kind='cta' AND j.sequence=0 WHERE b.document_id=$1`,[event.doc_id])).rows;
  if(old.length>1)fail('CTA_BINDING_AMBIGUOUS','Có nhiều link cho cùng tài liệu.');
  let entryToken=createHmac('sha256',entryKey).update(JSON.stringify([code,event.doc_id,event.classroom_course_id,event.coursework_id,event.submission_id,event.student_id])).digest('base64url');
  if(old.length){
   const previous=new URL(old[0].payload.url);
   entryToken=new URLSearchParams(previous.hash.split('?')[1]).get('entry');
   if(!entryToken||hash(entryToken)!==old[0].entry_hash||previous.searchParams.get('documentId')!==event.doc_id||previous.searchParams.get('assignmentCode')!==code)
    fail('CTA_STORED_LINK_INVALID','Link đã lưu không khớp đăng ký.');
  }
  const registered=await service.register({code,classId:owner.classId,classCode:event.class_name,studentRef:owner.studentRef,
   documentId:event.doc_id,tabId:target.tabId,contentVersion,entryToken,
   courseId:event.classroom_course_id,courseWorkId:event.coursework_id,submissionId:event.submission_id});
  const binding={document_id:event.doc_id,tab_id:target.tabId,code},job={kind:'cta',payload:{url:registered.entryUrl}};
  const initial=planDocWrite(document,binding,job);
  if(!initial.verified)await pool.query(`UPDATE reading_practice.doc_job SET status='pending',available_at=now(),attempts=0,verified_at=null
   WHERE binding_id=$1 AND kind='cta' AND sequence=0 AND status='verified'`,[registered.bindingId]);
  const deadline=Date.now()+waitMs;
  do{
   const state=(await pool.query("SELECT status,error_code FROM reading_practice.doc_job WHERE binding_id=$1 AND kind='cta' AND sequence=0",[registered.bindingId])).rows[0];
   if(state?.status==='blocked')fail('CTA_WRITE_BLOCKED','Chưa gắn được CTA: '+state.error_code,409);
   if(state?.status==='verified'){
    if(!planDocWrite(await docs.read(event.doc_id),binding,job).verified)fail('DOC_READBACK_FAILED','CTA đọc lại chưa khớp link đã đăng ký.',503);
    return{documentId:event.doc_id,status:'verified',code,bindingId:registered.bindingId,assignmentId:registered.assignmentId};
   }
   if(Date.now()>=deadline)break;
   await sleep(250);
  }while(true);
  fail('CTA_PENDING','CTA đang chờ ghi; thử lại cùng sự kiện để kiểm kết quả.',503);
 };
}
