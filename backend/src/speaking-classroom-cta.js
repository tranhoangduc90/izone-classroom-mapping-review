import { createHash } from 'node:crypto';
import { withTransaction } from './db.js';
import { SpeakingHomeworkError } from './speaking-homework.js';
import { classroomSpeakingCard } from './speaking-independent-documents.js';

const styleKeys=['link','foregroundColor','underline'];
const ctaStyle=url=>({link:{url},foregroundColor:{color:{rgbColor:{red:1,green:1,blue:1}}},underline:false});
const fail=(code,message,status=409)=>{throw new SpeakingHomeworkError(code,message,status);};

export function classroomSpeakingUrl({documentId,assignmentCode,version,lesson}) {
  if(!Number.isInteger(lesson) || lesson<2 || lesson>15)
    fail('SPEAKING_VERSION_UNAVAILABLE','Chưa xác minh được trang Speaking của phiên bản đã giao.');
  const page=lesson===2?'':'lesson-'+lesson+'.html';
  const url=new URL('https://tranhoangduc90.github.io/izone-ai-team-pages/speaking-homework/'+page);
  url.search=new URLSearchParams({documentId,assignmentCode,contentVersion:version,classroomHomework:'1'}).toString();
  return url.href;
}

function plan(document,target,url) {
  const range=classroomSpeakingCard(document,target);
  const {fragments}=range;
  if(range.tabId!==target.tabId || !fragments.length ||
      fragments.some(f=>!Number.isSafeInteger(f.startIndex) || (f.url&&f.url!==url)))
    fail('CLASSROOM_CTA_NEEDS_REVIEW','Vùng nút hoặc link sẵn có trên Docs cần được đối soát.');
  const indices=new Set();
  for(const {startIndex,endIndex} of fragments)for(let index=startIndex;index<endIndex;index++)indices.add(index);
  const terminators=new Map();
  const following=new Set(fragments.map(f=>f.endIndex));

  // Google can split or merge text runs when applying style. Canonicalize by position
  // and disregard only the three properties inside the identified CTA.
  function paragraphElements(elements,tabId) {
    const result=[];
    for(const element of elements) {
      const run=element.textRun;
      if(!run?.content || !Number.isInteger(element.startIndex)){result.push(normalize(element,tabId));continue;}
      const {content,textStyle={},...other}=run;
      const metadata=normalize(other,tabId);
      for(let offset=0;offset<content.length;offset++){
        const index=element.startIndex+offset;
        if(tabId===target.tabId&&following.has(index)&&content[offset]==='\n')terminators.set(index,textStyle);
        const style=tabId===target.tabId&&indices.has(index)
          ?Object.fromEntries(Object.entries(textStyle).filter(([key])=>!styleKeys.includes(key))):textStyle;
        const signature=JSON.stringify([normalize(style,tabId),metadata]);
        const previous=result.at(-1);
        if(previous?.end===index&&previous.signature===signature){
          previous.text+=content[offset];
          previous.end++;
        }else result.push({start:index,end:index+1,text:content[offset],signature});
      }
    }
    return result;
  }

  function normalize(value,tabId) {
    if(Array.isArray(value))return value.map(child=>normalize(child,tabId));
    if(!value||typeof value!=='object')return value;
    const ownTab=value.tabProperties?.tabId||tabId;
    return Object.fromEntries(Object.keys(value).sort().map(key=>[
      key,key==='paragraph'&&Array.isArray(value[key].elements)
        ?{...normalize(Object.fromEntries(Object.entries(value[key]).filter(([name])=>name!=='elements')),ownTab),
          elements:paragraphElements(value[key].elements,ownTab)}
        :normalize(value[key],ownTab),
    ]));
  }

  const {revisionId,...body}=document;
  const digest=createHash('sha256').update(JSON.stringify(normalize(body))).digest('hex');
  const requests=[];
  const restore=[];
  function change(startIndex,endIndex,textStyle,fields) {
    return {updateTextStyle:{range:{startIndex,endIndex,tabId:range.tabId},textStyle,fields}};
  }
  for(const fragment of fragments) {
    const {startIndex,endIndex,style}=fragment;
    const color=style?.foregroundColor?.color?.rgbColor;
    if(fragment.url===url&&style?.underline!==true&&color?.red===1&&color?.green===1&&color?.blue===1)continue;
    requests.push(change(startIndex,endIndex,ctaStyle(url),styleKeys.join(',')));
    if(!terminators.has(endIndex))continue;
    const {foregroundColor,underline}=terminators.get(endIndex);
    const textStyle={...(foregroundColor?{foregroundColor}:{}),...(underline!==undefined?{underline}:{})};
    restore.push(change(endIndex,endIndex+1,textStyle,'foregroundColor,underline'));
  }
  return {digest,revisionId,requests:[...requests,...restore]};
}

export function createSpeakingClassroomCtaWriter({pool,copyBoundary,registry,gateway,fallbackGateway,log=()=>{}}) {
  async function selectWriter(documentId) {
    let document;
    try {
      document=await gateway.get(documentId);
    } catch(error) {
      if(!fallbackGateway || !['DOC_HTTP_403','DOC_HTTP_404'].includes(error.message))throw error;
    }
    if(document && document.documentId!==documentId)
      fail('DOC_IDENTITY_MISMATCH','Nội dung Docs chưa khớp file đang mở.');
    if(!fallbackGateway || document?.revisionId)return {writer:gateway,document};
    return {writer:fallbackGateway,document:await fallbackGateway.get(documentId)};
  }

  async function readState(copy,db) {
    const {rows:[row]}=await db.query('SELECT cta_verified_at,cta_url FROM speaking_independent.classroom_copy '+
      'WHERE document_id=$1 AND assignment_code=$2',[copy.documentId,copy.assignmentCode]);
    return row;
  }

  async function write(input) {
    const {document,lesson,...copy}=await registry.verifyRegisteredCopy(input,{includeDocument:true,requireUnmapped:true});
    const url=classroomSpeakingUrl({...input,lesson});
    const original=plan(document,copy,url);
    if(!original.revisionId)fail('CLASSROOM_CTA_REVISION_REQUIRED','Chưa xác minh được revision hiện hành của Docs.');
    await copyBoundary.reserveVerifiedCopy(copy,input.version);
    const result=await withTransaction(pool,async db=>{
      await copyBoundary.lockDocument(db,copy.documentId);
      const row=await readState(copy,db);
      if(!row)fail('CLASSROOM_COPY_SCOPE_CONFLICT','Chưa giữ được đúng bản sao và mã bài.');
      const {writer,document:currentDocument}=await selectWriter(copy.documentId);
      if(writer!==gateway)log({event:'speaking_classroom_cta_write_account_fallback',
        courseId:input.courseId,courseWorkId:input.courseWorkId,assignmentCode:input.assignmentCode});
      const current=plan(currentDocument,copy,url);
      if(row.cta_verified_at) {
        if(row.cta_url!==url || current.requests.length)
          fail('CLASSROOM_CTA_NEEDS_REVIEW','Nút đã có biên nhận nhưng link hiện hành đã thay đổi.');
        return {wrote:false,revisionId:current.revisionId};
      }
      // Re-baseline after each proved read. Another valid card may have changed
      // between attempts. The revision guard and immediate outside-card digest
      // still protect this batch and prevent a repeated write after a lost reply.
      let observed=current;
      let wrote=false;
      if(current.requests.length) {
        try {
          await writer.write(copy.documentId,{requests:current.requests,writeControl:{requiredRevisionId:current.revisionId}});
          wrote=true;
        } catch (error) {
          if (['DOC_HTTP_403_QUOTA','DOC_HTTP_403_PERMISSION'].includes(error.code)) throw error;
          log({event:'speaking_classroom_cta_write_response_unknown',courseId:input.courseId,
            courseWorkId:input.courseWorkId,assignmentCode:input.assignmentCode,
            errorCode:/^DOC_HTTP_[0-9]{3}$/.test(error.message)?error.message:'DOC_WRITE_UNCERTAIN'});
        }
        observed=plan(await writer.get(copy.documentId),copy,url);
        if(observed.digest!==current.digest)
          fail('CLASSROOM_CTA_BOUNDARY_CHANGED','Cần đối soát phần ngoài nút trên Docs sau lần ghi.');
        if(observed.requests.length)
          fail('CLASSROOM_CTA_RETRY','Chưa xác minh được link sau lần ghi. Lượt quét sau sẽ đọc lại.',503);
      }
      await db.query('UPDATE speaking_independent.classroom_copy SET cta_url=$2,cta_verified_revision=$3,cta_verified_at=now() '+
        'WHERE document_id=$1 AND assignment_code=$4 AND cta_verified_at IS NULL',[copy.documentId,url,observed.revisionId,copy.assignmentCode]);
      return {wrote:wrote||current.revisionId!==observed.revisionId,revisionId:observed.revisionId};
    });
    log({event:'speaking_classroom_cta_verified',courseId:input.courseId,courseWorkId:input.courseWorkId,
      assignmentCode:input.assignmentCode,version:input.version,documentId:copy.documentId,wrote:result.wrote});
    return {...result,url,status:'verified',assignmentCode:input.assignmentCode,version:input.version,documentId:copy.documentId};
  }
  async function verify(input) {
    const copy=await registry.verifyRegisteredCopy(input);
    const row=await readState(copy,pool);
    if(!row?.cta_verified_at)
      fail('CTA_PENDING','Nút Speaking chưa có biên nhận gắn link.',409);
    if(row.cta_url!==copy.ctaUrl)
      fail('CLASSROOM_CTA_NEEDS_REVIEW','Nút Speaking không còn khớp biên nhận đã gắn.');
    return {wrote:false,revisionId:copy.revisionId,url:row.cta_url,status:'verified',
      assignmentCode:input.assignmentCode,version:input.version,documentId:copy.documentId};
  }
  return {write,verify};
}
