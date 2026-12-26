import {fail} from './domain.js';
import {lessonFor} from './lessons.js';
import {createOwnerVerifier,readOwnerSource} from './owner.js';

const allTabs=list=>(list||[]).flatMap(t=>[t,...allTabs(t.childTabs)]);
function hasMarker(content,code){
 return(content||[]).some(e=>{
  const text=(e.paragraph?.elements||[]).map(p=>p.textRun?.content||'').join('');
  return text.split(/\r?\n/).some(line=>line.trim()===code)||
   (e.table?.tableRows||[]).some(r=>(r.tableCells||[]).some(c=>hasMarker(c.content,code)));
 });
}

// Tìm bản Homework bằng mapping UUID → Google user → submission → mã bài trong tab.
// Không chọn theo tên học viên; thiếu hoặc có nhiều đích thì để job chờ kiểm, không ghi nhầm.
export function createSharedHomeworkResolver({url,key,auth,docs,fetcher=fetch,clock=Date.now,schoolAccounts=async()=>Object.values((await import('/opt/izone-docs-write/google.js')).docsAccountEmails)}){
 return async function resolve(binding,{pool,job,checkLink}={}){
  try{lessonFor(binding.code);}catch{fail('DOC_CODE_MISMATCH','Mã Listening chưa được đăng ký.');}
  if(binding.owner_proof?.mode!=='shared')fail('DOC_CODE_MISMATCH','Hồ sơ không dùng link Listening chung.');
  const identity={classId:binding.class_id,studentRef:binding.student_ref,code:binding.code};
  const cached=binding.owner_proof.homework;
  if(cached){
   if(cached.classId!==identity.classId||cached.studentRef!==identity.studentRef||cached.code!==identity.code)fail('DOC_IDENTITY_MISMATCH','Đích Homework đã lưu không đúng hồ sơ.');
  }
  const deadline=clock()+40000,source=await readOwnerSource({url,key,fetcher,clock},identity);
  const access=await auth.getAccessToken(),headers={Authorization:`Bearer ${typeof access==='string'?access:access.token}`};
  async function get(path,params={},drive=false){
   const remaining=deadline-clock();if(remaining<=0)fail('HOMEWORK_LOOKUP_TIMEOUT','Tìm Homework vượt thời gian; sẽ thử lại.');
   const endpoint=new URL((drive?'https://www.googleapis.com/drive/v3/files/':'https://classroom.googleapis.com/v1/')+path);
   for(const [k,v] of Object.entries(params))if(v!==undefined)endpoint.searchParams.set(k,v);
   const r=await fetcher(endpoint.href,{headers,signal:AbortSignal.timeout(Math.min(10000,remaining))});
   if(!r.ok)fail(`HOMEWORK_HTTP_${r.status}`,'Chưa đọc được Homework từ Classroom.',503);
   const data=await r.json();
   if(clock()>=deadline)fail('HOMEWORK_LOOKUP_TIMEOUT','Tìm Homework vượt thời gian; sẽ thử lại.');
   return data;
  }
  async function list(path,field,params){
   const items=[];let pageToken;const seen=new Set();
   do{
    const page=await get(path,{...params,pageSize:'100',pageToken});items.push(...(page[field]||[]));
    pageToken=page.nextPageToken;
    if(pageToken){if(seen.has(pageToken)||seen.size>=9)fail('HOMEWORK_LOOKUP_LIMIT','Danh sách Homework quá lớn; cần kiểm tra.');seen.add(pageToken);}
   }while(pageToken);
   return items;
  }
  const course=encodeURIComponent(source.courseId);
  const documents=new Map(),transferred=new Set();
  let issuedUrl;
  async function verifyTransfer(id,email,owner){
   const refuse=()=>fail('DOC_LINK_UNVERIFIED','Chưa xác minh được trường giữ bài, quyền đọc hoặc liên kết cũ.');
   if(!cached||id!==cached.documentId||!binding.cta_verified_at||job?.kind!=='status'||
      job.binding_id!==binding.id||!binding.id||!pool||typeof checkLink!=='function')refuse();
   const accounts=await schoolAccounts();
   if(!accounts.includes(owner))refuse();
   const path='courses/'+course;
   const room=await get(path,{fields:'id,ownerId,courseState'});
   if(room.id!==source.courseId||!room.ownerId||room.courseState!=='ACTIVE')refuse();
   const teacher=await get(path+'/teachers/'+encodeURIComponent(room.ownerId),{fields:'courseId,userId,profile(id,emailAddress)'});
   if(teacher.courseId!==room.id||teacher.userId!==room.ownerId||teacher.profile?.id!==room.ownerId||
      teacher.profile.emailAddress?.toLowerCase()!==owner)refuse();
   const sub=await get(path+'/courseWork/'+encodeURIComponent(cached.courseWorkId)+'/studentSubmissions/'+encodeURIComponent(cached.submissionId));
   if(sub.state!=='TURNED_IN'||sub.id!==cached.submissionId||sub.userId!==source.googleUserId||
      sub.courseId!==room.id||sub.courseWorkId!==cached.courseWorkId||
      sub.assignmentSubmission?.attachments?.filter(a=>a.driveFile?.id===id).length!==1)refuse();
   let next,allowed=false;
   for(let i=0;i<10;i++){
    const page=await get(encodeURIComponent(id)+'/permissions',{pageSize:'100',pageToken:next,supportsAllDrives:'true',
     fields:'nextPageToken,permissions(type,role,emailAddress,deleted,pendingOwner,expirationTime)'},true);
    if(page.permissions?.some(p=>p.type==='user'&&['reader','commenter','writer'].includes(p.role)&&
       p.emailAddress?.toLowerCase()===email&&!p.deleted&&!p.pendingOwner&&
       (!p.expirationTime||Date.parse(p.expirationTime)>clock()))){allowed=true;break;}
    next=page.nextPageToken;if(!next)break;
   }
   if(!allowed)refuse();
   const schema='Listening'.toLowerCase()+'_practice';
   const result=await pool.query("SELECT j.payload->>'url' AS url FROM "+schema+".doc_job j JOIN "+schema+
    ".binding b ON b.id=j.binding_id WHERE b.id=$1 AND b.cta_verified_at IS NOT NULL AND j.sequence=0 AND j.kind='cta'"+
    " AND j.status='verified' AND j.verified_at IS NOT NULL AND b.owner_proof->'homework'=$2::jsonb",[binding.id,JSON.stringify(cached)]);
   const link=result.rows[0]?.url;
   if(result.rows.length!==1||typeof link!=='string'||!link.startsWith('https://'))refuse();
   issuedUrl=link;
  }
  async function owned(documentId,metadata){
   const student=await get(`courses/${course}/students/${encodeURIComponent(source.googleUserId)}`,{fields:'courseId,userId,profile(id,emailAddress)'});
   if(student.courseId!==source.courseId||student.userId!==source.googleUserId||student.profile?.id!==source.googleUserId)
    fail('DOC_IDENTITY_MISMATCH','Hồ sơ học viên không khớp lớp Classroom.');
   const email=student.profile?.emailAddress?.toLowerCase();
   const file=metadata??await get(encodeURIComponent(documentId),{fields:'id,mimeType,trashed,owners(emailAddress)'},true);
   if(file.id!==documentId||file.mimeType!=='application/vnd.google-apps.document'||file.trashed!==false||
      !email||file.owners?.length!==1||!file.owners[0].emailAddress)
    fail('HOMEWORK_OWNER_PROOF_REQUIRED','Chưa xác minh được chủ tài liệu.');
   if(file.owners[0].emailAddress.toLowerCase()!==email){
    if(cached)return verifyTransfer(documentId,email,file.owners[0].emailAddress.toLowerCase());
    transferred.add(documentId);fail('HOMEWORK_TRANSFERRED_REVIEW_REQUIRED','Cần đối chiếu chủ tài liệu và liên kết đã cấp.');
   }
  }
  const guarded={...docs,async read(id){
   if(clock()>=deadline)fail('HOMEWORK_LOOKUP_TIMEOUT','Tìm Homework vượt thời gian; sẽ thử lại.');
   const current=await readOwnerSource({url,key,fetcher,clock},identity);
   if(['courseId','googleUserId','sourceRevision'].some(k=>current[k]!==source[k]))fail('DOCUMENT_OWNER_MISMATCH','Liên kết học viên đã thay đổi.');
   await owned(id);
   if(!documents.has(id)){
    const document=await docs.read(id);
    if(clock()>=deadline)fail('HOMEWORK_LOOKUP_TIMEOUT','Tìm Homework vượt thời gian; sẽ thử lại.');
    if(document?.documentId!==id)fail('DOC_IDENTITY_MISMATCH','Tài liệu không khớp bản sao Classroom.');
    if(issuedUrl)checkLink(document,issuedUrl,cached);
    documents.set(id,document);
   }
   return documents.get(id);
  }};
  async function finish(target){
   return {...identity,...await createOwnerVerifier({url,key,auth,docs:guarded,fetcher,clock})(target)};
  }
  if(cached){
   if(cached.courseId!==source.courseId||cached.googleUserId!==source.googleUserId||
      ['courseWorkId','submissionId','documentId','tabId'].some(k=>typeof cached[k]!=='string'||!cached[k]))
    fail('DOCUMENT_OWNER_MISMATCH','Đích đã lưu không còn khớp với hồ sơ.');
   return finish({...cached,...identity});
  }

  const works=await list(`courses/${course}/courseWork`,'courseWork',{courseWorkStates:'PUBLISHED'});
  const candidates=new Map();
  for(const work of works){
   if(work.state!=='PUBLISHED')continue;
   if(work.courseId!==source.courseId||!work.id)fail('DOC_IDENTITY_MISMATCH','Bài Homework không khớp lớp Classroom.');
   if(work.assigneeMode==='INDIVIDUAL_STUDENTS'&&!work.individualStudentsOptions?.studentIds?.includes(source.googleUserId))continue;
   const templates=(work.materials||[]).filter(m=>m.driveFile?.shareMode==='STUDENT_COPY').map(m=>m.driveFile.driveFile?.id).filter(Boolean);
   if(templates.length)candidates.set(work.id,templates);
  }
  const targets=[];let paused=false;
  if(candidates.size){
   const submissions=await list(`courses/${course}/courseWork/-/studentSubmissions`,'studentSubmissions',{userId:source.googleUserId});
   const seen=new Set();

  const groups=new Map();
  for(const submission of submissions){
   if(submission.userId!==source.googleUserId||submission.courseId!==source.courseId||!submission.courseWorkId||!submission.id)
    fail('DOC_IDENTITY_MISMATCH','Classroom trả bài của người hoặc lớp khác.');
   const templates=candidates.get(submission.courseWorkId);if(!templates)continue;
   if(!groups.has(submission.courseWorkId))groups.set(submission.courseWorkId,[]);
   const group=groups.get(submission.courseWorkId);
   for(const attachment of submission.assignmentSubmission?.attachments||[]){
    const documentId=attachment.driveFile?.id;
    if(!documentId||templates.includes(documentId)||attachment.driveFile.mimeType&&attachment.driveFile.mimeType!=='application/vnd.google-apps.document')continue;
    const sourceKey=JSON.stringify([submission.courseWorkId,submission.id,documentId]);
    if(seen.has(sourceKey))continue;seen.add(sourceKey);
    group.push({...identity,courseId:source.courseId,courseWorkId:submission.courseWorkId,submissionId:submission.id,documentId});
   }
  }
  for(const group of groups.values()){
   let ready=true;const eligible=[];
   for(const candidate of group){
    try{
     const meta=await get(encodeURIComponent(candidate.documentId),{fields:'id,mimeType,trashed,owners(emailAddress)'},true);
     if(meta.id!==candidate.documentId||!meta.mimeType)fail('HOMEWORK_OWNER_PROOF_REQUIRED','Thông tin tệp không khớp.');
     if(meta.mimeType!=='application/vnd.google-apps.document')continue;
     await owned(candidate.documentId,meta);eligible.push(candidate);
    }catch(error){
     if(clock()>=deadline||error.code==='HOMEWORK_LOOKUP_TIMEOUT')throw error;
     if(error.code==='DOC_IDENTITY_MISMATCH'||/^HOMEWORK_HTTP_(429|5\d\d)$/.test(error.code))throw error;
     ready=false;paused=true;
    }
   }
   if(!ready)continue;
   for(const candidate of eligible){
    const document=await guarded.read(candidate.documentId);
    for(const tab of allTabs(document.tabs))if(hasMarker(tab.documentTab?.body?.content,binding.code))
     targets.push({...candidate,tabId:tab.tabProperties?.tabId});
   }
  }

  }
  if(!targets.length&&paused)fail(transferred.size?'HOMEWORK_TRANSFERRED_REVIEW_REQUIRED':'HOMEWORK_OWNER_PROOF_REQUIRED','Chưa xác minh được chủ tài liệu trong bài giao.');
  if(targets.length!==1)fail(targets.length?'DOC_STATUS_AMBIGUOUS':'HOMEWORK_NOT_FOUND',targets.length?'Có nhiều Homework cùng mã; cần kiểm tra.':'Chưa có bản Homework cá nhân đúng mã; sẽ thử lại.');
  return finish(targets[0]);
 };
}
