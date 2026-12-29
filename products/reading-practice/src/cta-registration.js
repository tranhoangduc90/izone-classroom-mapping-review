import {classroomPracticeEntryUrl} from './classroom-practice-entry.js';
import {createHmac} from 'node:crypto';
import {CODE,fail,hash} from './domain.js';
import {ctaParagraphs,ctaCodeAfter,findCtaLabels,planDocWrite} from './docs.js';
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
 const matches=findCtaLabels(paragraphs,{code}),labels=matches.map(match=>match.last),codes=paragraphs.filter(p=>p.text===code);
 if(!labels.length&&!codes.length)return null;
 if(!matches.length||codes.length!==1)fail('CTA_SCOPE_AMBIGUOUS','CTA hoặc mã Reading bị thiếu/trùng.');
 const paired=matches.filter(match=>ctaCodeAfter(paragraphs,match)===code);
 if(paired.length!==1)fail('CTA_CODE_MISMATCH','Mã Reading phải nằm ngay dưới đúng CTA trong cùng tab.');
 return{tabId:paired[0].last.tabId};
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
  WHERE b.document_id=$1 AND c.code=$2`,[event.doc_id,code]);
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

// Only acknowledge a native Classroom receipt when the current event and CTA still match.
async function readClassroomCta(pool,event,document,target,code,pageBase){
 const {rows}=await pool.query(`
  SELECT b.id,b.tab_id,b.classroom_google_user_id,b.classroom_submission_id,b.cta_verified_at,
   d.id AS delivery_id,d.course_id,d.coursework_id
  FROM reading_practice.binding b JOIN reading_practice.classroom_delivery d ON d.id=b.classroom_delivery_id
  WHERE b.document_id=$1 AND d.code=$2 LIMIT 2`,[event.doc_id,code]);
 const [b]=rows;
 if(!b)return null;
 if(rows.length!==1||b.course_id!==event.classroom_course_id||b.coursework_id!==event.coursework_id||
    b.classroom_google_user_id!==event.student_id||b.classroom_submission_id!==event.submission_id||b.tab_id!==target.tabId){
  fail('DOC_IDENTITY_MISMATCH','Biên nhận Classroom không khớp đúng bài giao và chủ tài liệu.');
 }
 if(!b.cta_verified_at)fail('CTA_PENDING','Link Classroom đang chờ xác minh.',503);
 const entryUrl=classroomPracticeEntryUrl(pageBase,code,b.id);
 const binding={document_id:event.doc_id,tab_id:target.tabId,code};
 if(!planDocWrite(document,binding,{kind:'cta',payload:{url:entryUrl}}).verified)
  fail('DOC_READBACK_FAILED','Nút CTA chưa khớp link Classroom đã xác minh.',503);
 return {documentId:event.doc_id,status:'verified',code,entryMode:'classroom',bindingId:b.id,entryUrl};
}

// Nhận một sự kiện Classroom đã chuẩn hóa; đối chiếu chủ Docs trước đăng ký, giữ link ổn định khi chạy lại.
// Hàng Docs hiện có chịu trách nhiệm ghi/đọc lại; timeout trả lỗi để thử lại an toàn, không báo đã gắn khi mới xếp hàng.
export function createCtaRegistrar({pool,service,context,docs,resolveOwner,publishPending,verifyClassroomCopy,pageBase,entryKey,contentVersion,code=CODE,legacyCtaSources=new Set((process.env.READING_LEGACY_CTA_SOURCES||'').split(',').filter(Boolean)),waitMs=12000,sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 async function readDocument(event){
  const document=await docs.read(event.doc_id);
  if(document.documentId!==event.doc_id)fail('DOC_IDENTITY_MISMATCH','Nguồn Docs trả sai tài liệu.');
  return document;
 }
 async function registerCode(event,document,selectedCode){
  const shared=true;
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
  if(selectedCode!==CODE){
   const native=await readClassroomCta(pool,event,document,target,selectedCode,pageBase);
   if(native)return native;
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
   if(selectedCode!==CODE)await waitForRedelivery(pool,event,owner,selectedCode);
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
 }
 async function registerTargets(event,document,codes){
  if(codes.length===1)return registerCode(event,document,codes[0]);
  const targets=[];
  let errorCode;
  for(const selectedCode of codes){
   const current=targets.length&&!event.check_only?await readDocument(event):document;
   try{
    targets.push(await registerCode(event,current,selectedCode));
   }catch(error){
    // A different authored code can still be processed after a local pairing error.
    if(!['CTA_SCOPE_AMBIGUOUS','CTA_CODE_MISMATCH'].includes(error?.code))throw error;
    errorCode??=error.code;
   }
  }
  return {documentId:event.doc_id,status:errorCode?'review':event.check_only?'eligible':'verified',
   targets,...(errorCode?{errorCode}:{})};
 }
 return async event=>{
  const document=await readDocument(event);
  const legacyScope=legacyCtaSources.has(event.classroom_course_id+':'+event.coursework_id);
  const codes=documentParagraphs(document).map(paragraph=>paragraph.text)
   .filter(code=>authoredLesson(code)||code===ROBOTS_CODE||(legacyScope&&code===CODE));
  if(!codes.length)return{documentId:event.doc_id,status:'not_applicable',code};
  return registerTargets(event,document,[...new Set(codes)]);
 };
}

// A new Classroom copy has its own destination. Never repoint the earlier homework.
export async function waitForRedelivery(pool,event,owner,code){
 const {rows}=await pool.query(`
  SELECT true AS redelivery
  FROM reading_practice.classroom_delivery d
  JOIN reading_practice.assignment a ON a.content_id=d.content_id AND a.class_code=d.class_name
  JOIN reading_practice.shared_lesson l ON l.code=d.code AND l.content_id=d.content_id
  WHERE d.course_id=$1 AND d.coursework_id=$2 AND d.code=$3 AND d.class_name=$4
    AND a.class_id=$5 AND a.status='open' AND l.status='open'
    AND (
      (a.source_course_id=d.course_id AND a.source_work_id<>d.coursework_id)
      OR (a.source_course_id IS NULL AND EXISTS (
        SELECT 1 FROM reading_practice.binding b
        WHERE b.assignment_id=a.id AND b.student_ref=$6
          AND b.owner_proof->'homework'->>'courseId'=d.course_id
          AND b.owner_proof->'homework'->>'courseWorkId'<>d.coursework_id
          AND b.owner_proof->'homework'->>'documentId'<>$7
      ))
    ) LIMIT 1`,[event.classroom_course_id,event.coursework_id,code,event.class_name,
     owner.classId,owner.studentRef,event.doc_id]);
 if(rows[0]?.redelivery)fail('CTA_PENDING','Đang chờ xác minh liên kết Classroom cho lần giao mới.',503);
}
