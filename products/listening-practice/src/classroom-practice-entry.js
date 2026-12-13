import {fail,hash,secret,uuid} from './domain.js';

const schema='listening_practice';
const ownerRef=(courseId,googleUserId)=>{
 const h=hash(JSON.stringify(['classroom-practice-student',courseId,googleUserId]));
 return h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
};
const timeOf=value=>value==null?null:new Date(value).toISOString();

export async function lockPracticeDocument(db,documentId){
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[documentId]);
}


export function classroomPreparation(b,clock){
 if(!b.classroom_delivery_id)return undefined;
 const opensAt=timeOf(b.classroom_release_at),now=clock();
 return {opensAt,serverTime:new Date(now).toISOString(),
  canBegin:b.assignment_status==='open'&&(!opensAt||Date.parse(opensAt)<=now)};
}

export function requireClassroomStart(b,clock){
 if(b.classroom_release_at&&new Date(b.classroom_release_at).getTime()>clock())
  fail('CLASSROOM_PRACTICE_NOT_STARTED','Bài thực chiến chưa đến giờ bắt đầu.',409);
}

export function classroomPracticeEntryUrl(pageBase,code,id){
 const url=new URL(pageBase);
 url.searchParams.set('lesson',code);
 url.hash='classroom='+id;
 return url.href;
}

export function createClassroomPracticeEntry({pool,transaction,clock,pageBase,verifyClassroomEntry,binding,view,initialState}){
 const entryUrl=(code,id)=>classroomPracticeEntryUrl(pageBase,code,id);

 async function copy(input){
  return transaction(pool,async db=>{
   const {courseId,courseWorkId,code,version,templateDocumentId,googleUserId,submissionId,documentId,tabId,
    observedUrl,checkOnly,boundary,revision}=input;
   if(checkOnly&&(!observedUrl||boundary||revision))
    fail('CLASSROOM_PRACTICE_READBACK_INVALID','Kiểm link cũ cần một URL và không được kèm thông tin ghi.',409);
   // The delivery is immutable. Only the binding is locked when reserving a copy.
   const delivery=(await db.query('SELECT d.id,d.template_document_id,c.version FROM '+schema+'.classroom_delivery d '+
    'JOIN '+schema+'.content c ON c.id=d.content_id WHERE d.course_id=$1 AND d.coursework_id=$2 AND d.code=$3',
    [courseId,courseWorkId,code])).rows[0];
   if(!delivery||delivery.version!==version||documentId===templateDocumentId)
    fail('CLASSROOM_PRACTICE_SOURCE_CHANGED','Nguồn Classroom không khớp với đăng ký thực chiến.',409);
   // A changed material must be attested against the live Coursework and its code.
   if(delivery.template_document_id!==templateDocumentId){
    if(!verifyClassroomEntry)fail('CLASSROOM_PRACTICE_SOURCE_CHANGED','Chưa xác minh được mẫu hiện hành.',409);
    const proof=await verifyClassroomEntry({courseId,courseWorkId,code,version,templateDocumentId,
      googleUserId,submissionId,documentId,tabId});
    if(!proof?.name?.trim())fail('CLASSROOM_PRACTICE_SOURCE_CHANGED','Chưa xác minh được mẫu hiện hành.',409);
   }

   if(!checkOnly)await lockPracticeDocument(db,documentId);
   const read=async()=>(await db.query('SELECT b.*,d.course_id AS source_course_id,d.coursework_id AS source_work_id FROM '+schema+'.binding b '+
    'LEFT JOIN '+schema+'.classroom_delivery d ON d.id=b.classroom_delivery_id WHERE b.document_id=$1 OR '+
    "(b.classroom_delivery_id=$2 AND (b.classroom_google_user_id=$3 OR b.classroom_submission_id=$4)) "+
    "OR b.owner_proof->'homework'->>'documentId'=$1"+(checkOnly?'':' FOR UPDATE OF b'),
    [documentId,delivery.id,googleUserId,submissionId])).rows;

   const conflict=()=>fail('CLASSROOM_PRACTICE_COPY_CONFLICT','Docs hoặc bản nộp đã gắn với bài hoặc học viên khác.',409);
   function exact(rows){
    let current;
    for(const row of rows){
     if(row.document_id!==documentId||row.source_course_id!==courseId||row.source_work_id!==courseWorkId||
       row.classroom_google_user_id!==googleUserId||
       row.classroom_submission_id!==submissionId)conflict();
     if(row.classroom_delivery_id===delivery.id){
      if(current||row.tab_id!==tabId)conflict();
      current=row;
     }
    }
    return current;
   }
   const rows=await read();
   // Read-only acknowledgement of an existing Homework receipt. It must match the same
   // delivery, version, learner, tab and URL. Never convert a binding or sign a login.
   if(checkOnly&&rows.length===1&&rows[0].assignment_id&&!rows[0].classroom_delivery_id){
    const row=rows[0];
    const shared=row.owner_proof?.mode==='shared'&&row.document_id===null;
    const proof=shared?row.owner_proof.homework:row.owner_proof;
    const target={courseId,courseWorkId,googleUserId,submissionId,documentId,tabId,code};
    if(!proof?.verifiedAt||proof.fixtureOnly||Object.keys(target).some(k=>proof[k]!==target[k])||
      (!shared&&(row.document_id!==documentId||row.tab_id!==tabId)))conflict();
    const records=(await db.query('SELECT a.class_id,a.class_code,a.source_course_id,a.source_work_id,'+
      'c.code,c.version,a.status,j.status AS job_status,j.verified_at,j.payload FROM '+schema+'.assignment a '+
      'JOIN '+schema+'.content c ON c.id=a.content_id JOIN '+schema+'.doc_job j ON j.binding_id=$2 '+
      "AND j.kind='cta' AND j.sequence=0 WHERE a.id=$1",[row.assignment_id,row.id])).rows;
    const recorded=records[0];
    if(records.length!==1||recorded.code!==code||recorded.version!==version||recorded.status!=='open'||
      (shared?(proof.classId!==recorded.class_id||proof.studentRef!==row.student_ref):
       (recorded.source_course_id!==courseId||recorded.source_work_id!==courseWorkId)))conflict();
    if(!row.cta_verified_at||recorded.job_status!=='verified'||!recorded.verified_at)
     fail('CTA_PENDING','Chưa đọc lại được nút thực chiến có sẵn.',503);
    const expected=new URL(pageBase);
    if(shared){
     expected.search=new URLSearchParams({lesson:code,mode:'student',class:recorded.class_code,documentId}).toString();
    }else{
     const token=new URLSearchParams(new URL(observedUrl).hash.slice('#login?'.length)).get('entry');
     if(!token||!/^[-_a-zA-Z0-9]{43}$/.test(token)||hash(token)!==row.entry_hash)conflict();
     expected.search=new URLSearchParams({assignmentCode:code,documentId}).toString();
     expected.hash='login?entry='+token;
    }
    if(recorded.payload?.url!==observedUrl||observedUrl!==expected.href)
     fail('CLASSROOM_PRACTICE_LINK_MISMATCH','Link khác đích đã xác minh.',409);
    return {ok:true,status:'verified',created:false,bindingId:row.id,
     courseId,courseWorkId,code,version,submissionId,documentId,tabId,entryUrl:observedUrl,
     entryMode:shared?'shared':'homework'};
   }
   let current=exact(rows),created=false;
   if(!current){
    if(checkOnly||observedUrl)fail('CLASSROOM_PRACTICE_COPY_UNRESERVED','Bản Docs chưa có đăng ký để đối chiếu.',409);
    const added=(await db.query('INSERT INTO '+schema+'.binding(id,student_ref,document_id,tab_id,entry_hash,owner_proof,'+
     'classroom_delivery_id,classroom_google_user_id,classroom_submission_id) '+
     'VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id',
     [uuid(),ownerRef(courseId,googleUserId),documentId,tabId,hash(secret()),{mode:'classroom'},delivery.id,googleUserId,submissionId])).rows[0];
    created=Boolean(added);
    current=exact(await read());
    if(!current)fail('CLASSROOM_PRACTICE_COPY_CONFLICT','Chưa xác nhận được đích bản Docs.',409);
   }
   const entry=entryUrl(code,current.id);
   if(observedUrl&&observedUrl!==entry)fail('CLASSROOM_PRACTICE_LINK_MISMATCH','Link đọc lại khác link của bản Docs.',409);
   if(Boolean(boundary)!==Boolean(revision)||observedUrl&&!boundary&&!checkOnly)
    fail('CLASSROOM_PRACTICE_READBACK_INVALID','Thiếu biên nhận nội dung hoặc revision của Docs.',409);
   if(!current.cta_verified_at&&boundary){
    const baseline=current.classroom_cta_boundary;
    if(baseline&&baseline!==boundary)
     fail('CLASSROOM_PRACTICE_BOUNDARY_CHANGED','Nội dung ngoài nút đã đổi trong lúc chờ đọc lại Docs.',409);
    if(observedUrl&&!baseline)
     fail('CLASSROOM_PRACTICE_READBACK_INVALID','Chưa lưu mốc trước khi đổi nút.',409);
    const saved=(await db.query('UPDATE '+schema+'.binding SET classroom_cta_boundary=$2,classroom_cta_revision=$3,'+
     'cta_verified_at=CASE WHEN $4 THEN now() ELSE NULL END WHERE id=$1 RETURNING *',
     [current.id,boundary,revision,Boolean(observedUrl)])).rows[0];
    current=saved;
   }
   return {ok:true,status:current.cta_verified_at?'verified':'reserved',created,bindingId:current.id,
    courseId,courseWorkId,code,version,submissionId,documentId,tabId,entryUrl:entry,
    boundary:current.classroom_cta_boundary,revision:current.classroom_cta_revision};
  });
 }

 async function login({bindingId,account}){
  if(account?.email_verified!==true||!account.sub||!account.email)
   fail('GOOGLE_IDENTITY_INVALID','Google chưa xác minh tài khoản.',401);
  const target=(await pool.query('SELECT b.*,d.course_id,d.coursework_id,d.code,d.template_document_id,c.version FROM '+schema+'.binding b '+
   'JOIN '+schema+'.classroom_delivery d ON d.id=b.classroom_delivery_id JOIN '+schema+'.content c ON c.id=d.content_id '+
   'WHERE b.id=$1 AND b.cta_verified_at IS NOT NULL',[bindingId])).rows[0];
  if(!target||target.classroom_google_user_id!==account.sub)
   fail('CLASSROOM_PRACTICE_OWNER_MISMATCH','Link chưa được xác minh cho tài khoản Google này.',403);
  if(!verifyClassroomEntry)fail('CLASSROOM_PRACTICE_SOURCE_UNAVAILABLE','Chưa kết nối được nguồn xác minh Classroom.',503);
  const verified=await verifyClassroomEntry({
   courseId:target.course_id,courseWorkId:target.coursework_id,code:target.code,version:target.version,
   templateDocumentId:target.template_document_id,submissionId:target.classroom_submission_id,documentId:target.document_id,
   tabId:target.tab_id,googleUserId:target.classroom_google_user_id,verifiedEntry:true,entryUrl:entryUrl(target.code,bindingId),
  },account);
  if(!verified?.name?.trim())
   fail('CLASSROOM_PRACTICE_OWNER_MISMATCH','Classroom chưa xác nhận được chủ bài.',403);
  return transaction(pool,async db=>{
   const refreshed=(await db.query('UPDATE '+schema+'.binding SET owner_proof=$2 WHERE id=$1 AND cta_verified_at IS NOT NULL RETURNING id',
    [bindingId,{mode:'classroom',name:verified.name.trim()}])).rows[0];
   if(!refreshed)fail('CLASSROOM_PRACTICE_OWNER_MISMATCH','Link cần được đối chiếu lại.',403);
   const b=await binding(db,{bindingId}),token=secret();
   await db.query('INSERT INTO '+schema+'.student_session(token_hash,binding_id,expires_at) VALUES($1,$2,$3)',
    [hash(token),bindingId,new Date(clock()+86400000).toISOString()]);
   const state=(await db.query('SELECT state FROM '+schema+'.work WHERE binding_id=$1',[bindingId])).rows[0]?.state||initialState();
   return {token,...await view(db,b,state)};
  });
 }
 return {copy,login};
}
