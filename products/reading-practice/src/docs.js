import {readDocsBinding,createDocsObserver} from './docs-journal-observer.js';
import {CODE,fail,uuid} from './domain.js';
import {lessonFor} from './lessons.js';
import {transaction} from './service.js';
import {planDocsStatus} from './docs-status-format.js';

export const STATUS_HEADING='TÌNH TRẠNG NỘP BÀI THỰC CHIẾN';
export const READING_STATUS_HEADING='TÌNH TRẠNG NỘP BÀI READING';
export const CTA='NHẤN VÀO ĐÂY ĐỂ LUYỆN TẬP READING';
const LINK='nhấn vào đây';
const SHARED_STATUS_PREFIX='Reading thực chiến (tự động): ';
const runs=content=>(content||[]).flatMap(e=>e.paragraph?.elements||[]).filter(e=>e.textRun).map(e=>({start:e.startIndex,end:e.endIndex,text:e.textRun.content,style:e.textRun.textStyle||{}}));
const text=cell=>runs(cell?.content).map(r=>r.text).join('').replace(/\n$/,'');
function tabs(list){return(list||[]).flatMap(t=>[t,...tabs(t.childTabs)]);}
function walk(content,visitor){for(const e of content||[]){visitor(e);for(const row of e.table?.tableRows||[])for(const cell of row.tableCells||[])walk(cell.content,visitor);}}
function checkedTab(document,binding){
 if(document.documentId!==binding.document_id)fail('DOC_IDENTITY_MISMATCH','Docs không đúng bản đã gắn.');
 const tab=tabs(document.tabs).find(t=>t.tabProperties?.tabId===binding.tab_id);
 if(!tab)fail('DOC_TAB_NOT_FOUND','Không còn tab bài tập đã đăng ký.');
 const code=lessonFor(binding.code||CODE).code;
 let codeCount=0;walk(tab.documentTab?.body?.content,e=>{codeCount+=runs([e]).map(r=>r.text).join('').split(code).length-1;});
 if(codeCount!==1)fail('DOC_CODE_MISMATCH','Không tìm thấy đúng một mã bài trong tab.');
 return tab;
}
function statusCell(tab,binding){
 const code=lessonFor(binding.code||CODE).code;
 if(lessonFor(code).authored){
  // Bài Reading mới chỉ ghi ô dưới nhãn READING trong bảng nhỏ nhất chứa mã bài.
  // Bảng bọc có cả Reading/Listening không được coi là đích đủ rõ.
  const containsCode=table=>{
   let found=false;walk([{table}],e=>{if(runs([e]).map(r=>r.text).join('').includes(code))found=true;});return found;
  };
  const tables=[];walk(tab.documentTab?.body?.content,e=>{if(e.table&&containsCode(e.table))tables.push(e.table);});
  const direct=tables.filter(table=>!table.tableRows.some(row=>row.tableCells.some(cell=>{
   let nested=false;walk(cell.content,e=>{if(e.table&&containsCode(e.table))nested=true;});return nested;
  })));
  if(direct.length!==1)fail('DOC_STATUS_AMBIGUOUS','Không xác định duy nhất bảng Reading bao quanh mã bài.');
  const matches=[],rows=direct[0].tableRows;
  for(let i=0;i<rows.length-1;i++)for(let c=0;c<(rows[i].tableCells||[]).length;c++){
   if(text(rows[i].tableCells[c]).trim()===READING_STATUS_HEADING&&rows[i+1].tableCells?.[c])matches.push(rows[i+1].tableCells[c]);
  }
  if(matches.length!==1)fail('DOC_STATUS_AMBIGUOUS','Thiếu hoặc trùng ô TÌNH TRẠNG NỘP BÀI READING trong bảng mã bài.');
  return matches[0];
 }
 const matches=[];walk(tab.documentTab?.body?.content,e=>{
  const rows=e.table?.tableRows||[];
  for(let i=0;i<rows.length-1;i++)if(text(rows[i].tableCells?.[0]).trim()===STATUS_HEADING&&rows[i+1].tableCells?.[0])matches.push(rows[i+1].tableCells[0]);
 });
 if(matches.length!==1)fail('DOC_STATUS_AMBIGUOUS','Ô tình trạng nộp bài bị thiếu hoặc trùng.');return matches[0];
}
const normalizeCtaLabel=value=>value.normalize('NFKC').trim().replace(/\s+/gu,' ');

export function ctaParagraphs(content){
 const paragraphs=[];
 function scan(items,oneCellTable){
  let flow={};
  for(const element of items||[]){
   if(element.paragraph){
    const parts=element.paragraph.elements||[],rs=runs([element]);
    const textOnly=parts.every(part=>part.textRun);
    paragraphs.push({runs:rs,text:rs.map(run=>run.text).join(''),flow:textOnly?flow:null,series:items,element,oneCellTable});
    if(!textOnly)flow={};
    continue;
   }
   flow={};
   const rows=element.table?.tableRows||[];
   const single=rows.length===1&&rows[0].tableCells?.length===1;
   for(const row of rows)for(const cell of row.tableCells||[])
    scan(cell.content,single?{parent:items,element}:undefined);
  }
 }
 scan(content);
 return paragraphs;
}

function visibleCtaSpans(paragraphs){
 return paragraphs.flatMap(paragraph=>
  [...paragraph.text.matchAll(/[^\r\n\v\u2028\u2029]+/gu)].flatMap(span=>{
   const visible=span[0].trim();
   if(!visible)return [];
   const offset=span.index+span[0].length-span[0].trimStart().length;
   return [{paragraph,offset,length:visible.length}];
  })
 );
}

function styledButton(paragraph){
 if(paragraph.element.paragraph.paragraphStyle?.alignment!=='CENTER')return false;
 return paragraph.runs.filter(run=>run.text.trim()).every(({style})=>{
  const color=style.foregroundColor?.color?.rgbColor;
  return style.bold===true&&color?.red===1&&color.green===1&&color.blue===1;
 });
}

// Match complete logical labels within one body or cell. Keep original text offsets for Docs writes.
export function findCtaLabels(paragraphs,{legacyInline=false,code}={}){
 const matches=[],nonempty=paragraphs.filter(p=>p.text.trim()||!p.flow);
 for(let end=0;end<nonempty.length;end++){
  const last=nonempty[end];
  if(!last.flow)continue;
  let label='',matched=false;
  for(let start=end;start>=0&&nonempty[start].flow===last.flow;start--){
   const part=normalizeCtaLabel(nonempty[start].text);
   label=label?part+' '+label:part;
   if(label===CTA){
    const spans=visibleCtaSpans(nonempty.slice(start,end+1));
    matches.push({last,spans,requiresPair:start!==end||!last.text.includes(CTA)});
    matched=true;
    break;
   }
   if(!CTA.endsWith(' '+label))break;
  }
  if(!matched&&code&&styledButton(last)&&ctaCodeAfter(paragraphs,{last})===code){
   const onlyChild=!last.oneCellTable||nonempty.filter(p=>p.series===last.series).length===1;
   if(onlyChild){
    matches.push({last,spans:visibleCtaSpans([last]),requiresPair:true});
    matched=true;
   }
  }
  if(legacyInline&&!matched){
   for(let offset=last.text.indexOf(CTA);offset>=0;offset=last.text.indexOf(CTA,offset+CTA.length)){
    matches.push({last,spans:[{paragraph:last,offset,length:CTA.length}],requiresPair:false});
   }
  }
 }
 return matches;
}

export function ctaCodeAfter(paragraphs,match){
 const last=match.last;
 const next=paragraphs.slice(paragraphs.indexOf(last)+1).find(p=>p.text.trim()||!p.flow);
 if(!next?.flow||next.tabId!==last.tabId)return;
 if(next.flow===last.flow)return next.text.trim();
 if(last.oneCellTable?.parent!==next.series)return;
 const previous=next.series.slice(0,next.series.indexOf(next.element)).findLast(element=>
  !element.paragraph?.elements?.every(part=>part.textRun&&!part.textRun.content.trim()));
 if(previous===last.oneCellTable.element)return next.text.trim();
}

function ctaRanges(match){
 return match.spans.map(({paragraph,offset,length})=>{
  const rs=paragraph.runs;
  if(!rs.length||rs.some((run,index)=>!Number.isInteger(run.start)||run.end!==run.start+run.text.length||
    (index>0&&rs[index-1].end!==run.start)))fail('DOC_CTA_AMBIGUOUS','Phạm vi nút mở bài không rõ.');
  const start=rs[0].start+offset,end=start+length;
  return{start,end,runs:rs.filter(run=>run.end>start&&run.start<end)};
 });
}

function linkAt(runs,start,end,url){
 let covered=start;
 for(const r of runs.filter(r=>r.end>start&&r.start<end).sort((a,b)=>a.start-b.start)){
  if(r.start>covered||r.style.link?.url!==url)return false;covered=Math.max(covered,Math.min(r.end,end));
 }
 return covered>=end;
}
// Chỉ thay ô do Reading quản lý. Revision khóa việc ghi; ô người dùng sửa tay được giữ nguyên.
export function planDocWrite(document,binding,job){
  if(job.kind==='status'&&binding.verifiedSharedUrl){
   const cta=planDocWrite(document,binding,{kind:'cta',payload:{url:binding.verifiedSharedUrl}});
   if(!cta.verified)fail('DOC_LINK_UNVERIFIED','Liên kết trên tài liệu đã thay đổi.');
  }
 const tab=checkedTab(document,binding),tabId=binding.tab_id;
 if(job.kind==='cta'){
  const paragraphs=ctaParagraphs(tab.documentTab?.body?.content);
  const labels=findCtaLabels(paragraphs,{legacyInline:true,code:lessonFor(binding.code||CODE).code});
  const matches=labels.length>1?labels.filter(match=>ctaCodeAfter(paragraphs,match)===lessonFor(binding.code||CODE).code):labels;
  if(matches.length!==1)fail('DOC_CTA_AMBIGUOUS','Nút mở bài bị thiếu hoặc trùng.');
  const match=matches[0];
  if(match.requiresPair||paragraphs.some(p=>/^67-(?:practice-)?reading[-_]/.test(p.text.trim()))){
   if(ctaCodeAfter(paragraphs,match)!==lessonFor(binding.code||CODE).code)fail('DOC_CODE_MISMATCH','Mã bài phải nằm ngay dưới đúng nút mở bài.');
  }
  const ranges=ctaRanges(match);
  const urls=new Set(ranges.flatMap(range=>range.runs.map(run=>run.style.link?.url).filter(Boolean)));
  if(urls.size>1)fail('DOC_CTA_AMBIGUOUS','Các phần của nút mở bài có đường dẫn khác nhau.');
  const requests=ranges.filter(range=>!linkAt(range.runs,range.start,range.end,job.payload.url)).map(({start,end})=>({
   updateTextStyle:{range:{startIndex:start,endIndex:end,tabId},
    textStyle:{link:{url:job.payload.url},underline:false,foregroundColor:{color:{rgbColor:{red:1,green:1,blue:1}}}},
    fields:'link,underline,foregroundColor'}
  }));
  return{revisionId:document.revisionId,requests,verified:requests.length===0};
 }
 const prefix=binding.owner_proof?.mode==='shared'||lessonFor(binding.code||CODE).authored?SHARED_STATUS_PREFIX:'';
 const cell=statusCell(tab,binding);
 return planDocsStatus({
  revisionId:document.revisionId,tabId,runs:runs(cell.content),existing:text(cell),
  previous:binding.last_doc_text,text:job.payload.text,link:job.payload.link,prefix,fail,
 });
}
function requireDocsRevision(plan){
 if(typeof plan.revisionId!=='string'||!plan.revisionId.trim())fail('DOC_WRITE_UNAVAILABLE','Google Docs chưa cho phép ghi bản này.');
}
export function createDocsAdapter(auth){
 async function call(documentId,suffix,body){
  const access=await auth.getAccessToken();
  const response=await fetch(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}${suffix}`,{
   method:body?'POST':'GET',headers:{Authorization:`Bearer ${typeof access==='string'?access:access.token}`,'Content-Type':'application/json'},
   ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(10000)});
  if(!response.ok){const e=new Error('Google Docs request failed');e.code=[401,403,404,429].includes(response.status)||response.status>=500?`DOC_HTTP_${response.status}`:'DOC_RETRY';throw e;}
  return response.json();
 }
 return{read:id=>call(id,'?includeTabsContent=true'),write:(id,plan)=>{
  requireDocsRevision(plan);
  return call(id,':batchUpdate',{requests:plan.requests,writeControl:{requiredRevisionId:plan.revisionId}});
 }};
}
// Hàng xử lý có thứ tự theo học viên. Ghi xong phải đọc lại chữ và link trước khi báo verified.
export function createDocsWorker({pool,docs,resolveSharedHomework,journal=null,clock=Date.now,sharedDocs=null,verifyClassroomDocument}){
 async function once(){
  const job=await transaction(pool,async db=>{
   const row=(await db.query(`SELECT j.* FROM reading_practice.doc_job j WHERE
    ((j.status='pending' AND j.available_at<=now()) OR (j.status='processing' AND j.lease_until<now()))
    AND NOT EXISTS(SELECT 1 FROM reading_practice.doc_job old WHERE old.binding_id=j.binding_id AND old.sequence<j.sequence AND old.status<>'verified')
    ORDER BY j.created_at,j.sequence LIMIT 1 FOR UPDATE OF j SKIP LOCKED`)).rows[0];
   if(!row)return null;
   const leaseId=uuid();await db.query("UPDATE reading_practice.doc_job SET status='processing',lease_id=$2,lease_until=now()+interval '180 seconds',attempts=attempts+1 WHERE id=$1",[row.id,leaseId]);
   return{...row,leaseId,attempts:row.attempts+1};
  });
  if(!job)return false;
  let observer;
  try{
   let b=await readDocsBinding(pool,'reading_practice',job,journal);
   observer=createDocsObserver({journal,job,binding:b,clock});observer.emit('started');
   if(b.classroom_delivery_id){
    if(!verifyClassroomDocument||!b.cta_verified_at)fail('OWNER_SOURCE_UNAVAILABLE','Chưa đối chiếu được chủ Docs Classroom.');
    await verifyClassroomDocument({
     courseId:b.classroom_course_id,courseWorkId:b.classroom_coursework_id,code:b.code,version:b.version,
     templateDocumentId:b.template_document_id,submissionId:b.classroom_submission_id,documentId:b.document_id,
     tabId:b.tab_id,googleUserId:b.classroom_google_user_id,verifiedEntry:true,
    });
   }
   if(!b.document_id){
    if(b.owner_proof?.mode!=='shared'||!resolveSharedHomework)fail('DOC_OWNER_UNAVAILABLE','Chưa cấu hình đối chiếu Homework cho link chung.');
    let issued;
    const checkLink=(doc,url,target)=>{
     const checked=planDocWrite(doc,{...b,document_id:target.documentId,tab_id:target.tabId},
      {kind:'cta',payload:{url}});
     if(!checked.verified)fail('DOC_LINK_UNVERIFIED','Liên kết trên tài liệu đã thay đổi.');
     issued=url;
    };
    const target=await resolveSharedHomework(b,{pool,job,checkLink});
    if(!target?.documentId||!target.tabId||target.classId!==b.class_id||target.studentRef!==b.student_ref||target.code!==b.code)fail('DOC_IDENTITY_MISMATCH','Homework tìm được không khớp hồ sơ Reading.');
    await pool.query("UPDATE reading_practice.binding SET owner_proof=jsonb_set(owner_proof,'{homework}',$2::jsonb) WHERE id=$1 AND document_id IS NULL AND owner_proof->>'mode'='shared'",[b.id,JSON.stringify(target)]);
    b={...b,document_id:target.documentId,tab_id:target.tabId,...(issued?{verifiedSharedUrl:issued}:{})};
   }
   // Làm mới có phạm vi giữ sequence cũ: không được vượt một trạng thái đã ghi mới hơn.
   const refresh=job.payload.scoreRefresh;
   if(refresh&&(job.kind!=='status'||refresh.version!==1||refresh.sequence!==job.sequence
    ||typeof refresh.previousText!=='string'||b.last_doc_sequence!==job.sequence
    ||![refresh.previousText,job.payload.text].includes(b.last_doc_text)||b.last_doc_link!==job.payload.link))
    fail('DOC_STATUS_REFRESH_CONFLICT','Hồ sơ đã đổi; dừng làm mới trước khi ghi Docs.');
   observer.target(b);
   const useShared=job.kind==='status'&&sharedDocs?.applies(b.class_id);
   if(job.shared_docs_attempt&&!useShared)
    fail('DOC_NEEDS_RECONCILIATION','Lượt ghi trước đang chờ đối soát.');
   const acknowledge=shared=>transaction(pool,async db=>{
    const verified=(await db.query(`UPDATE reading_practice.doc_job SET status='verified',verified_at=now(),error_code=NULL,lease_until=NULL${shared?',shared_docs_attempt=NULL':''}
     WHERE id=$1 AND lease_id=$2 AND status='processing'${shared?' AND lease_until>now()':''} RETURNING id`,[job.id,job.leaseId])).rows.length;
    if(!verified)return;
    if(job.kind==='cta')await db.query('UPDATE reading_practice.binding SET cta_verified_at=now() WHERE id=$1',[b.id]);
    else if(refresh){
     // Chỉ xác nhận cùng sequence sau readback; ghi Google xong nhưng mất ACK vẫn tiếp tục an toàn.
     const stored=await db.query(`UPDATE reading_practice.binding SET last_doc_text=$3,last_doc_link=$4
      WHERE id=$1 AND last_doc_sequence=$2 AND (last_doc_text=$5 OR last_doc_text=$3)
      AND last_doc_link=$4 RETURNING id`,[b.id,job.sequence,job.payload.text,job.payload.link,refresh.previousText]);
     if(stored.rows.length!==1)fail('DOC_STATUS_REFRESH_CONFLICT','Không xác nhận được dấu vết làm mới.');
    }
    else await db.query('UPDATE reading_practice.binding SET last_doc_sequence=$2,last_doc_text=$3,last_doc_link=$4 WHERE id=$1 AND last_doc_sequence<$2',[b.id,job.sequence,job.payload.text,job.payload.link]);
    return true;
   });
   let committed;
   if(useShared){
    committed=await sharedDocs.write({job,binding:b,plan:document=>planDocWrite(document,b,job),observe:observer,
     acknowledge:()=>acknowledge(true)});
   }else{
    let plan=planDocWrite(await observer.read(docs,b.document_id),b,job);
    if(!plan.verified){requireDocsRevision(plan);await observer.write(docs,b.document_id,plan);plan=planDocWrite(await observer.read(docs,b.document_id),{...b,last_doc_text:job.kind==='status'?job.payload.text:b.last_doc_text},job);}
    if(!plan.verified)fail('DOC_READBACK_FAILED','Google Docs chưa khớp chữ và link.');
    committed=await acknowledge(false);
   }
   observer.emit(committed?'verified':'outcome_unknown',committed?{}:{errorCode:'DOC_LEASE_LOST'});
  }catch(error){
   const code=error.name==='TimeoutError'?'DOC_TIMEOUT':typeof error.code==='string'?error.code:'DOC_RETRY';
   const missing=code==='HOMEWORK_NOT_FOUND';
   const recoverable=/^(?:DOC_(?:WRITE_UNAVAILABLE|TIMEOUT|NO_WRITABLE_ACCOUNT|NEEDS_RECONCILIATION|TRANSPORT_UNAVAILABLE|GOOGLE_AUTH_UNAVAILABLE|DOCUMENT_BUSY)|OWNER_SOURCE_UNAVAILABLE|(?:DOC|HOMEWORK)_HTTP_(?:429|5\d\d)|HOMEWORK_LOOKUP_TIMEOUT)$/.test(code);
   const hard=/^DOC_(?:IDENTITY|TAB|CODE|STATUS|CTA|MANUAL|LINK|HTTP_40[134])/.test(code);
   const blocked=!missing&&!recoverable&&(hard||job.attempts>=8);
   const delay=missing?300:recoverable?([60,300,900][job.attempts-1]||3600):Math.min(300,2**Math.min(job.attempts,9));
   const updated=await pool.query("UPDATE reading_practice.doc_job SET status=$3,error_code=$4,available_at=now()+$5*interval '1 second',lease_until=NULL WHERE id=$1 AND lease_id=$2 AND status='processing' RETURNING id",[job.id,job.leaseId,blocked?'blocked':'pending',code,delay]);
   observer?.failure(code,blocked,delay,updated.rows.length>0);
   if(recoverable&&job.attempts===4&&updated.rows.length)console.warn(JSON.stringify({event:'reading_practice_docs_recovery_delayed',code,jobId:job.id}));
  }
  return true;
 }
 return{once};
}
