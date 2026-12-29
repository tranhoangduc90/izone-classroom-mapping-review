import {classroomPracticeEntryUrl} from './classroom-practice-entry.js';
import {createHmac} from 'node:crypto';
import {CODE,fail,hash} from './domain.js';
import {ctaParagraphs,ctaCodeAfter,findCtaLabels,planDocWrite} from './docs.js';
import {authoredLesson} from './authored-content.js';

// Match the exact codes accepted by the Listening Homework CTA workflow.
const LISTENING_HOMEWORK_CODES=new Set([
 '67-listening-scandinavian-studies',
 '67-listening-horton-castle',
 '67-listening-origami',
 '67-listening-natural-dyes',
 '67-listening-paper-on-public-libraries'
]);

// Đọc đủ tab và bảng lồng; chỉ nhận một CTA Listening đi cùng đúng mã ngay phía dưới.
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
export function findListeningCta(document,code=CODE){
 const paragraphs=documentParagraphs(document);
 const matches=findCtaLabels(paragraphs,{code}),labels=matches.map(match=>match.last),codes=paragraphs.filter(p=>p.text===code);
 if(!labels.length&&!codes.length)return null;
 // The shared CTA label also belongs to Listening Homework. Require one exact Homework code.
 if(labels.length===1&&!codes.length){
  const listeningCodes=paragraphs.filter(p=>/^67-(?:practice-)?listening[-_]/.test(p.text));
  const next=paragraphs.slice(paragraphs.indexOf(labels[0])+1).find(p=>p.text);
  if(listeningCodes.length===1&&next===listeningCodes[0]&&labels[0].tabId&&
   next.tabId===labels[0].tabId&&LISTENING_HOMEWORK_CODES.has(next.text))return null;
 }
 if(!matches.length||codes.length!==1)fail('CTA_SCOPE_AMBIGUOUS','CTA hoặc mã Listening bị thiếu/trùng.');
 const paired=matches.filter(match=>ctaCodeAfter(paragraphs,match)===code);
 if(paired.length!==1)fail('CTA_CODE_MISMATCH','Mã Listening phải nằm ngay dưới đúng CTA trong cùng tab.');
 return{tabId:paired[0].last.tabId};
}

// Only acknowledge a native Classroom receipt when the current event and CTA still match.
async function readClassroomCta(pool,event,document,target,code,pageBase,expectedVersion){
 const {rows}=await pool.query(`
  SELECT b.id,b.tab_id,b.classroom_google_user_id,b.classroom_submission_id,b.cta_verified_at,
   d.id AS delivery_id,d.course_id,d.coursework_id,d.class_name,c.version,c.code AS content_code
  FROM listening_practice.binding b JOIN listening_practice.classroom_delivery d ON d.id=b.classroom_delivery_id
  LEFT JOIN listening_practice.content c ON c.id=d.content_id
  WHERE b.document_id=$1 AND d.code=$2 LIMIT 2`,[event.doc_id,code]);
 const [b]=rows;
 if(!b)return null;
 if(rows.length!==1||b.course_id!==event.classroom_course_id||b.coursework_id!==event.coursework_id||
    b.classroom_google_user_id!==event.student_id||b.classroom_submission_id!==event.submission_id||b.tab_id!==target.tabId){
  fail('DOC_IDENTITY_MISMATCH','Biên nhận Classroom không khớp đúng bài giao và chủ tài liệu.');
 }
 if(code===CODE&&(!expectedVersion||b.version!==expectedVersion||b.content_code!==code||
    !event.class_name||b.class_name!==event.class_name)){
  fail('DOC_IDENTITY_MISMATCH','Sai lớp hoặc phiên bản Listening của biên nhận Classroom.');
 }
 if(!b.cta_verified_at)fail('CTA_PENDING','Link Classroom đang chờ xác minh.',503);
 const entryUrl=classroomPracticeEntryUrl(pageBase,code,b.id);
 const binding={document_id:event.doc_id,tab_id:target.tabId,code};
 if(!planDocWrite(document,binding,{kind:'cta',payload:{url:entryUrl}}).verified)
  fail('DOC_READBACK_FAILED','Nút CTA chưa khớp link Classroom đã xác minh.',503);
 return {documentId:event.doc_id,status:'verified',code,entryMode:'classroom',bindingId:b.id,entryUrl};
}

async function runCtaStep(reason,operation){
 try{return await operation();}
 catch(error){
  if(error?.name!=='TimeoutError')throw error;
  fail('CTA_DEPENDENCY_TIMEOUT','Hết thời gian xác minh ở bước gắn link Listening. Hãy thử lại.',503,{reason});
 }
}

// Nhận một sự kiện Classroom đã chuẩn hóa; đối chiếu chủ Docs trước đăng ký, giữ link ổn định khi chạy lại.
// Hàng Docs hiện có chịu trách nhiệm ghi/đọc lại; timeout trả lỗi để thử lại an toàn, không báo đã gắn khi mới xếp hàng.
export function createCtaRegistrar({pool,service,context,docs,resolveOwner,publishPending,verifyClassroomCopy,pageBase,entryKey,contentVersion,code=CODE,waitMs=12000,sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 async function readDocument(event){
  const document=await runCtaStep('CTA_DOC_READ_TIMEOUT',()=>docs.read(event.doc_id));
  if(document.documentId!==event.doc_id)fail('DOC_IDENTITY_MISMATCH','Nguồn Docs trả sai tài liệu.',409,{reason:'SOURCE_DOC_ID_MISMATCH',fields:['documentId']});
  return document;
 }
 async function registerCode(event,document,selectedCode){
  const target=findListeningCta(document,selectedCode);
  if(!target)return{documentId:event.doc_id,status:'not_applicable',code};
  // Keep published personal links on replay. Unbound Buổi 8 copies use the shared catalog.
  const authored=Boolean(authoredLesson(selectedCode));
  const old=authored?[]:(await pool.query(`SELECT b.entry_hash,j.payload FROM listening_practice.binding b
   JOIN listening_practice.doc_job j ON j.binding_id=b.id AND j.kind='cta' AND j.sequence=0 WHERE b.document_id=$1`,[event.doc_id])).rows;
  if(old.length>1)fail('CTA_BINDING_AMBIGUOUS','Có nhiều link cho cùng tài liệu.');
  const shared=authored||(selectedCode===CODE&&!old.length&&Boolean((await pool.query(
   'SELECT 1 FROM listening_practice.shared_lesson WHERE code=$1',[selectedCode])).rows.length));
  const checkOpen=async()=>{
   if(!shared){
    const classes=await context.classes();
    if(classes.filter(c=>c.classCode===event.class_name).length!==1)fail('CTA_CLASS_MISMATCH','Lớp chưa có nguồn quyền Listening.',403);
    const content=(await pool.query('SELECT id FROM listening_practice.content WHERE code=$1 AND version=$2',[selectedCode,contentVersion])).rows;
    if(content.length!==1)fail('CONTENT_NOT_FOUND','Chưa nạp đúng phiên bản bài Listening.',404);
    return;
   }
   const catalog=await service.lessonCatalog({code:selectedCode});
   if(!catalog.classes.some(c=>c.classCode===event.class_name))fail('CTA_CLASS_MISMATCH','Lớp chưa mở bài Listening.',403);
  };
  if(event.check_only)await checkOpen();
  await runCtaStep('CTA_CLASSROOM_PROOF_TIMEOUT',()=>verifyClassroomCopy(event));
  if(event.check_only){
   return {documentId:event.doc_id,status:'eligible',code:selectedCode};
  }
  // The original Lesson 8 can also have a verified Classroom delivery.
  // Never register a second assignment or overwrite an unverified copy.
  if(authored||selectedCode===CODE){
   const native=await readClassroomCta(pool,event,document,target,selectedCode,pageBase,contentVersion);
   if(native)return native;
  }
  let owner;
  try { owner=await runCtaStep('CTA_OWNER_LOOKUP_TIMEOUT',()=>resolveOwner({
   courseId:event.classroom_course_id,googleUserId:event.student_id
  })); }
  catch(error){
   if(!publishPending||error.code!=='OWNER_NOT_MAPPED')throw error;
   await checkOpen();
   const fallback=new URL(pageBase);
   fallback.search=new URLSearchParams({[shared?'lesson':'assignmentCode']:selectedCode,mode:'student',class:event.class_name}).toString();
   return publishPending({event,document,binding:{document_id:event.doc_id,tab_id:target.tabId,code:selectedCode},fallbackUrl:fallback.href});
  }
  const snapshot=await context.snapshot();
  const found=snapshot.classes.filter(c=>c.erp_course_class_id===owner.classId&&c.erp_class_name_snapshot===event.class_name);
  if(found.length!==1)fail('CTA_CLASS_MISMATCH','Lớp sự kiện không khớp mapping đã duyệt.',403);
  if(shared){
   await waitForRedelivery(pool,event,owner,selectedCode);
   const registered=await runCtaStep('CTA_BINDING_CHECK_TIMEOUT',()=>service.registerSharedHomework({
    code:selectedCode,classId:owner.classId,classCode:event.class_name,studentRef:owner.studentRef,
    documentId:event.doc_id,tabId:target.tabId,courseId:event.classroom_course_id,courseWorkId:event.coursework_id,submissionId:event.submission_id}));
   const binding={document_id:event.doc_id,tab_id:target.tabId,code:selectedCode},job={kind:'cta',payload:{url:registered.entryUrl}};
   if(!planDocWrite(document,binding,job).verified)await pool.query(`UPDATE listening_practice.doc_job SET status='pending',available_at=now(),attempts=0,verified_at=null
    WHERE binding_id=$1 AND kind='cta' AND sequence=0 AND status='verified'`,[registered.bindingId]);
   const deadline=Date.now()+waitMs;
   do{
    const state=(await pool.query("SELECT status,error_code FROM listening_practice.doc_job WHERE binding_id=$1 AND kind='cta' AND sequence=0",[registered.bindingId])).rows[0];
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
  if(!initial.verified)await pool.query(`UPDATE listening_practice.doc_job SET status='pending',available_at=now(),attempts=0,verified_at=null
   WHERE binding_id=$1 AND kind='cta' AND sequence=0 AND status='verified'`,[registered.bindingId]);
  const deadline=Date.now()+waitMs;
  do{
   const state=(await pool.query("SELECT status,error_code FROM listening_practice.doc_job WHERE binding_id=$1 AND kind='cta' AND sequence=0",[registered.bindingId])).rows[0];
   if(state?.status==='blocked')fail('CTA_WRITE_BLOCKED','Chưa gắn được CTA: '+state.error_code,409);
   if(state?.status==='verified'){
    if(!planDocWrite(await docs.read(event.doc_id),binding,job).verified)fail('DOC_READBACK_FAILED','CTA đọc lại chưa khớp link đã đăng ký.',503);
    const entry=new URL(registered.entryUrl);entry.searchParams.set('class',event.class_name);entry.searchParams.set('mode','student');
    return{documentId:event.doc_id,status:'verified',code,bindingId:registered.bindingId,assignmentId:registered.assignmentId,studentRef:owner.studentRef,entryUrl:entry.href};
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
  const codes=documentParagraphs(document).map(paragraph=>paragraph.text)
   .filter(candidate=>authoredLesson(candidate)||candidate===code);
  return registerTargets(event,document,codes.length?[...new Set(codes)]:[code]);
 };
}

// A new Classroom copy has its own destination. Never repoint the earlier homework.
export async function waitForRedelivery(pool,event,owner,code){
 const {rows}=await pool.query(`
  SELECT true AS redelivery
  FROM listening_practice.classroom_delivery d
  JOIN listening_practice.assignment a ON a.content_id=d.content_id AND a.class_code=d.class_name
  JOIN listening_practice.shared_lesson l ON l.code=d.code AND l.content_id=d.content_id
  WHERE d.course_id=$1 AND d.coursework_id=$2 AND d.code=$3 AND d.class_name=$4
    AND a.class_id=$5 AND a.status='open' AND l.status='open'
    AND (
      (a.source_course_id=d.course_id AND a.source_work_id<>d.coursework_id)
      OR (a.source_course_id IS NULL AND EXISTS (
        SELECT 1 FROM listening_practice.binding b
        WHERE b.assignment_id=a.id AND b.student_ref=$6
          AND b.owner_proof->'homework'->>'courseId'=d.course_id
          AND b.owner_proof->'homework'->>'courseWorkId'<>d.coursework_id
          AND b.owner_proof->'homework'->>'documentId'<>$7
      ))
    ) LIMIT 1`,[event.classroom_course_id,event.coursework_id,code,event.class_name,
     owner.classId,owner.studentRef,event.doc_id]);
 if(rows[0]?.redelivery)fail('CTA_PENDING','Đang chờ xác minh liên kết Classroom cho lần giao mới.',503);
}
