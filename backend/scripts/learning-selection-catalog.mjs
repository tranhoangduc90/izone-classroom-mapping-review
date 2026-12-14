// Chỉ nhận danh sách phiên bản, câu và nhãn đã đối chiếu. Không suy luật từ nội dung.
// Một giao dịch trên mỗi mẫu. Không cập nhật bài đã giao, nháp cũ hay dữ liệu người học.
import {createLearningFormDraftService} from '../src/learning-form-drafts.js';
import {createLearningFormLibrary} from '../src/learning-form-library.js';
import {copyAuthoringPayload,validateAuthoringPayload,importReviewContent} from '../src/learning-form-authoring.js';
import {lockCatalog} from '../src/learning-catalog-archive.js';
import {sharedLibraryItem,assertSharedLibraryCurrent} from '../src/learning-shared-library-revisions.js';
import {sharedCourseCapabilities} from '../src/learning-shared-course-policy.js';
import {sha256,stableStringify} from '../src/learning-domain.js';
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
const same=(a,b)=>stableStringify(a)===stableStringify(b);
const pack=({definition,gradingKey})=>({definition,gradingKey});
const entries=def=>def.blocks.flatMap(b=>b.items);
const stamp=x=>sha256(stableStringify(x));
function canonical(payload){
 let seq=0;
 const data=pack(copyAuthoringPayload(payload,{uuid:()=>'10000000-0000-4000-8000-'+String(++seq).padStart(12,'0')}));
 // JSONB đổi thứ tự các khóa. Phân biệt hàng bằng câu, ô và vị trí sau khi đã kiểm mã duy nhất.
 for(const [item,meta] of Object.entries(data.gradingKey.authoringState||{})){
   for(const [blank,rows] of Object.entries(meta.answerRows||{})){
     for(const [index,row] of rows.entries())row.id=[item,blank,index].join('/');
   }
 }
 return data;
}
function selectionPlan(source,record){
 const {definition,gradingKey}=source;
 check(record.id&&record.title===definition.title&&record.course===definition.courseCode,'CATALOG_FORM_MISMATCH');
 check(record.hash===stamp(pack(source)),'CATALOG_SOURCE_HASH');
 check(record.changes?.length&&new Set(record.changes.map(x=>x.id)).size===record.changes.length,'CATALOG_CHANGES_INVALID');
 validateAuthoringPayload({...source,requireAnswers:true});
 const list=entries(definition);
 const expected=record.changes.map(change=>{
   const idx=list.findIndex(q=>q.itemVersionId===change.id),q=list[idx];
   check(q&&q.position===change.position&&q.graderType==='none'&&q.maxScore===0&&q.kind==='survey'
     &&!gradingKey.items[change.id]&&q.interactionType==='multi_choice_group'&&q.layoutType==='multiple_choice_cards','CATALOG_NOT_SURVEY');
   check(!q.interactionConfig?.exclusiveOptionId&&q.interactionConfig?.maxSelections===undefined,'CATALOG_ALREADY_CONFIGURED');
   check(change.cap===null||Number.isInteger(change.cap)&&change.cap>=1&&change.cap<q.options.length,'CATALOG_BAD_CAP');
   const at=q.options.findIndex(o=>o.id===change.exclusive);
   check(at>=0&&q.options.length===change.n&&q.options[at].label===change.label&&String.fromCharCode(65+at)===change.symbol,'CATALOG_WRONG_OPTION');
   return {idx,at,cap:change.cap,position:q.position};
 });
 return {expected,original:stamp(canonical(source))};
}
function adjusted(draft,plan){
 const next=structuredClone(pack(draft)),list=entries(next.definition);
 check(stamp(canonical(next))===plan.original,'CATALOG_COPY_CHANGED');
 for(const {idx,at,cap,position} of plan.expected){
   const q=list[idx];
   check(q.position===position&&!next.gradingKey.items[q.itemVersionId],'CATALOG_COPY_POSITION');
   q.interactionConfig={...q.interactionConfig,...(cap===null?{}:{maxSelections:cap}),exclusiveOptionId:q.options[at].id};
 }
 // Chỉ chuyển xác nhận cũ khi nội dung, đáp án và tham chiếu đã được kiểm là như nhau.
 for(const q of list){
   const review=next.gradingKey.importReviews?.[q.itemVersionId];
   if(!review)continue;
   check(!plan.expected.some(e=>e.position===q.position),'CATALOG_REVIEW_NEEDED');
   review.reviewedContent=importReviewContent(q,next.gradingKey);
 }
 validateAuthoringPayload({...next,requireAnswers:true});
 return validateAuthoringPayload({...next,allowIncomplete:true});
}
function verify(payload,plan){
 const normalized=structuredClone(pack(payload)),items=entries(normalized.definition);
 for(const {idx,at,cap,position} of plan.expected){
   const q=items[idx];
   check(q.position===position&&q.maxScore===0&&q.graderType==='none'&&!normalized.gradingKey.items[q.itemVersionId],'CATALOG_GRADING_CHANGED');
   check((q.interactionConfig.maxSelections??null)===cap&&q.interactionConfig.exclusiveOptionId===q.options[at].id,'CATALOG_RULE_MISSING');
   delete q.interactionConfig.maxSelections;delete q.interactionConfig.exclusiveOptionId;
 }
 check(stamp(canonical(normalized))===plan.original,'CATALOG_CONTENT_CHANGED');
}
export function verifySnapshot(payload,record){
 const plan=selectionPlan(payload,record);
 const clone=copyAuthoringPayload(payload);
 const candidate=adjusted(clone,plan);
 verify(candidate,plan);
 return {title:record.title,original:plan.original,changes:plan.expected.length,fields:Object.keys(payload.gradingKey.importReviews||{}).length};
}

// Giữ từng thao tác trong cùng một giao dịch. Lỗi đọc lại sẽ hủy toàn bộ phiên bản vừa tạo.
function borrowed(db){
 let index=0;
 return {query:db.query.bind(db),connect:async()=>{
  const sp='catalog_stage_'+(++index);
  return {release(){},query:(sql,...args)=>{
    if(sql==='BEGIN')return db.query('SAVEPOINT '+sp);
    if(sql==='COMMIT')return db.query('RELEASE SAVEPOINT '+sp);
    if(sql==='ROLLBACK')return db.query('ROLLBACK TO SAVEPOINT '+sp);
    return db.query(sql,...args);
  }};
 }};
}
async function activeDrafts(db,base){
 return (await db.query(`SELECT d.id,d.owner_email,d.status,d.revision,d.updated_at,d.content_hash,md5(row_to_json(d)::text) digest
   FROM learning.form_shared_library_revision r JOIN learning.form_draft d ON d.id=r.draft_id
   WHERE r.base_entry_id=$1 AND r.published_entry_id IS NULL
   AND NOT EXISTS(SELECT 1 FROM learning.form_catalog_archive c WHERE c.sharing_scope='izone'
     AND c.source_draft_id=d.id AND lower(c.owner_email)=lower(d.owner_email)) ORDER BY d.id FOR UPDATE OF d`,[base])).rows;
}
export async function reviseSurvey({db,reviewer,record,apply=false,confirm,operationId,newDraftId}){
 check(!!operationId&&!!newDraftId&&operationId!==newDraftId,'CATALOG_OPERATIONS_REQUIRED');
 check(!apply||confirm===stamp(record),'CATALOG_CONFIRM_HASH');
 const pool=borrowed(db);
 const settings={pool,sharedRevisionCatalog:true,sharedEditingEnabled:true};
 const drafts=createLearningFormDraftService(settings);
 const library=createLearningFormLibrary({...settings,drafts});
 await db.query('BEGIN');
 try{
   await db.query("SET LOCAL lock_timeout = '800ms'");
   await db.query("SET LOCAL statement_timeout = '5s'");
   await db.query("SET LOCAL idle_in_transaction_session_timeout = '12s'");
   await lockCatalog(db);
   const rights=await sharedCourseCapabilities(db,reviewer.email);
   check(rights.selfApproveCourses.includes(record.course)&&rights.createCourses.includes(record.course),'CATALOG_AUTHORITY_REQUIRED');
   const original=(await db.query(`SELECT e.*,md5(row_to_json(e)::text) AS digest
     FROM learning.form_library_entry e WHERE e.id=$1 AND e.sharing_scope='izone' AND e.approval_hash=e.content_hash
     AND e.approved_at IS NOT NULL`,[record.id])).rows[0];
   check(original?.content_hash===record.hash&&Number(original.source_revision)===record.revision,'CATALOG_SOURCE_STALE');
   const origin={definition:original.public_definition,gradingKey:original.private_definition};
   const plan=selectionPlan(origin,record);
   const checked=await sharedLibraryItem(db,record.id);
   const replay=(await db.query(`SELECT e.id,e.content_hash,e.source_draft_id,e.public_definition,e.private_definition,d.create_operation_id,d.owner_email,r.base_entry_id
     FROM learning.form_library_entry e JOIN learning.form_draft d ON d.id=e.source_draft_id
     JOIN learning.form_shared_library_revision r ON r.published_entry_id=e.id AND r.draft_id=d.id
     WHERE e.operation_id=$1 AND e.sharing_scope='izone'`,[operationId])).rows[0];
   if(replay){
     check(checked?.current_entry_id===replay.id&&replay.base_entry_id===record.id&&replay.create_operation_id===newDraftId
       &&replay.owner_email.toLowerCase()===reviewer.email.toLowerCase(),'CATALOG_REPLAY_CONFLICT');
     const data={definition:replay.public_definition,gradingKey:replay.private_definition};
     check(stamp(data)===replay.content_hash,'CATALOG_REPLAY_HASH');
     verify(data,plan);
     await db.query('ROLLBACK');
     return {title:record.title,base:record.id,id:replay.id,hash:replay.content_hash,draft:replay.source_draft_id,replayed:true,changed:plan.expected.length};
   }
   assertSharedLibraryCurrent(record.id,checked);
   const visible=await library.get({id:record.id,reviewer});
   check(visible.contentHash===record.hash,'CATALOG_HEAD_HASH');
   const before=await activeDrafts(db,record.id);
   check(before.length===record.requireExisting.length&&before.every((row,i)=>{
     const r=record.requireExisting[i];
     return r.id===row.id&&Number(row.revision)===r.revision&&row.status==='draft'&&r.status===row.status&&
       row.owner_email.toLowerCase()===reviewer.email.toLowerCase()&&Date.parse(r.updated)===+row.updated_at;
   }),'CATALOG_LIVE_DRAFT_CHANGED');
   let draft;
   if(!before.length){
     draft=await library.editShared({id:record.id,expectedRevision:record.revision,expectedHash:record.hash,operationId:newDraftId,reviewer});
   }else{
     // editShared tiếp tục nháp của chủ phiên. Ở đây chỉ tạo bản độc lập từ ảnh đã phát.
     check(checked?.current_entry_id===record.id&&before.length===1,'CATALOG_DO_NOT_TOUCH_DRAFT');
     const payload=copyAuthoringPayload(origin);
     draft=await drafts.create({...pack(payload),scope:'izone',operationId:newDraftId,reviewer});
     check(!draft.replayed&&draft.id!==before[0].id,'CATALOG_DRAFT_CONFLICT');
     await db.query(`INSERT INTO learning.form_shared_library_revision(draft_id,item_id,base_entry_id)
       VALUES($1,$2,$3)`,[draft.id,checked.id,record.id]);
   }
   check(draft.revision===1&&draft.scope==='izone'&&draft.status==='draft','CATALOG_NONEMPTY_DRAFT');
   const prepared=adjusted(draft,plan);
   verify(prepared,plan);
   const saved=await drafts.save({id:draft.id,expectedRevision:draft.revision,selectionVersion:1,reviewer,...pack(prepared)});
   const read=await drafts.get({id:draft.id,reviewer});
   check(read.contentHash===prepared.contentHash&&saved.contentHash===read.contentHash&&read.revision===2,'CATALOG_DRAFT_READBACK');
   verify(read,plan);
   const approved=await drafts.approve({id:draft.id,reviewer,expectedRevision:read.revision,expectedHash:read.contentHash});
   check(approved.status==='approved'&&approved.contentHash===read.contentHash&&approved.approvedRevision===read.revision,'CATALOG_APPROVE');
   const publication=await drafts.publishLibrary({id:draft.id,expectedRevision:read.revision,reviewer,operationId});
   const current=await library.get({id:publication.libraryEntryId,reviewer});
   check(current.contentHash===prepared.contentHash&&current.sourceDraftId===draft.id&&same(current.definition,read.definition),'CATALOG_HEAD_READBACK');
   const persisted=(await db.query(`SELECT e.content_hash,e.public_definition,e.private_definition, v.public_definition AS served,k.private_definition AS key
      FROM learning.form_library_entry e JOIN learning.form_publication p ON p.source_draft_id=e.source_draft_id
      JOIN learning.form_version v ON v.id=p.form_version_id JOIN learning.form_grading_key k ON k.form_version_id=v.id
      JOIN learning.form_shared_library_item s ON s.current_entry_id=e.id AND s.archived_at IS NULL
      WHERE e.id=$1 AND e.content_hash=e.approval_hash`,[current.id])).rows[0];
   check(persisted?.content_hash===stamp(pack(read))&&same(persisted.public_definition,persisted.served)
     &&same(persisted.key,persisted.private_definition)&&same(persisted.key,read.gradingKey),'CATALOG_DATABASE_READBACK');
   verify({definition:persisted.served,gradingKey:persisted.key},plan);
   const after=await activeDrafts(db,record.id);
   check(same(before,after),'CATALOG_LIVE_DRAFT_TOUCHED');
   const old=(await db.query('SELECT md5(row_to_json(e)::text) digest FROM learning.form_library_entry e WHERE id=$1',[record.id])).rows[0];
   check(old?.digest===original.digest,'CATALOG_OLD_CHANGED');
   check(+(await db.query('SELECT count(*) n FROM learning.form_assignment WHERE form_version_id=$1',[read.definition.formVersionId])).rows[0].n===0,'CATALOG_UNPLANNED_ASSIGNMENT');
   const proof={title:record.title,base:record.id,id:current.id,revision:current.sourceRevision,draft:draft.id,hash:current.contentHash,
     publication:publication.id,version:read.definition.formVersionId,changed:plan.expected.length,preserved:before.length,apply,original:plan.original};
   await db.query(apply?'COMMIT':'ROLLBACK');
   return proof;
 }catch(error){await db.query('ROLLBACK').catch(()=>{});throw error;}
}

// Phải xác minh đúng bộ hồ sơ thay thế trước từng lần phát.
// Nếu hết thời gian sau khi ghi, dùng lại cùng định danh để chỉ đọc đến khi biết kết quả.
export function catalogOperations(record){
 const op=kind=>{
  const h=stamp(['selection-rules-v1',record.course,record.id,record.hash,kind]);
  return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'9'+h.slice(17,20),h.slice(20,32)].join('-');
 };
 return {operationId:op('publish'),newDraftId:op('copy')};
}

export async function catalogReceipt({db,reviewer,record}){
 const {operationId,newDraftId}=catalogOperations(record);
 const pool=borrowed(db),options={pool,sharedRevisionCatalog:true,sharedEditingEnabled:true};
 const drafts=createLearningFormDraftService(options);
 const library=createLearningFormLibrary({...options,drafts});
 await db.query('BEGIN READ ONLY');
 try{
  await db.query("SET LOCAL lock_timeout='800ms'");
  await db.query("SET LOCAL statement_timeout='5s'");
  const {rows:[old]}=await db.query('SELECT public_definition,private_definition,content_hash FROM learning.form_library_entry WHERE id=$1',[record.id]);
  check(old?.content_hash===record.hash,'CATALOG_UNKNOWN_SOURCE');
  const plan=selectionPlan({definition:old.public_definition,gradingKey:old.private_definition},record);
  const rows=(await db.query(`SELECT e.*,r.base_entry_id,d.create_operation_id
    FROM learning.form_library_entry e
    JOIN learning.form_draft d ON d.id=e.source_draft_id
    JOIN learning.form_shared_library_revision r ON r.published_entry_id=e.id AND r.draft_id=d.id
    WHERE e.operation_id=$1 AND e.sharing_scope='izone' AND e.approval_hash=e.content_hash
      AND lower(d.owner_email)=lower($2) AND e.approved_at IS NOT NULL`,[operationId,reviewer.email])).rows;
  check(rows.length===1&&rows[0].base_entry_id===record.id&&rows[0].create_operation_id===newDraftId,'CATALOG_RECEIPT_MISSING');
  const target=rows[0];
  const item=await sharedLibraryItem(db,record.id);
  check(item?.current_entry_id===target.id&&!item.archived_at,'CATALOG_NOT_CURRENT');
  const snapshot=await library.get({id:target.id,reviewer});
  const grant=await library.previewInfo({id:target.id,reviewer});
  const demo=await library.demoSource({grant:{...grant,ownerEmail:reviewer.email,entryId:target.id}});
  // Kho hiển thị bản đã kiểm theo schema như từ trước. DB giữ nguyên từng ký tự cả
  // khoảng trắng cuối lời dẫn. So từng cặp (bản lưu và bản xem), không bỏ khoảng trắng khi kiểm DB.
  const next={definition:target.public_definition,gradingKey:target.private_definition};
  verify(next,plan);
  const oldForDisplay=validateAuthoringPayload({definition:old.public_definition,gradingKey:old.private_definition});
  const expectedDisplay=pack(validateAuthoringPayload(next));
  verify(pack(demo),{...plan,original:stamp(canonical(oldForDisplay))});
  check(stamp(next)===target.content_hash&&grant.contentHash===target.content_hash
    &&snapshot.contentHash===target.content_hash&&same(snapshot.definition,next.definition)
    &&demo.definitionHash===stamp(expectedDisplay.definition)&&demo.contentHash===target.content_hash
    &&same(expectedDisplay,pack(demo)),'CATALOG_DEMO_MISMATCH');
  const existing=record.requireExisting;
  if(existing.length){
   const {rows}=await db.query(`SELECT id,revision,status,updated_at FROM learning.form_draft
      WHERE id=ANY($1::uuid[]) AND lower(owner_email)=lower($2) ORDER BY id`,[existing.map(r=>r.id),reviewer.email]);
   check(rows.length===existing.length&&rows.every((r,i)=>r.id===existing[i].id
     &&Number(r.revision)===existing[i].revision&&r.status===existing[i].status
     &&+r.updated_at===Date.parse(existing[i].updated)),'CATALOG_PRIOR_DRAFT_CHANGED');
  }
  return {title:record.title,base:record.id,previous:record.hash,id:target.id,revision:grant.revision,
    hash:grant.contentHash,version:next.definition.formVersionId,definitionHash:demo.definitionHash,
    before:plan.original,changed:plan.expected.length,preserved:existing.length,verified:true};
 }finally{await db.query('ROLLBACK')}
}

// Gọi từ tiến trình vận hành riêng đã xác minh tài khoản. Các chế độ ghi đều cần dấu kiểm
// của cả danh sách, ngoài dấu kiểm từng phiên bản. Mỗi lần phát chỉ chốt một bản.
export async function runCatalogRevision({db,reviewer,records,expected,mode,firstId,onReceipt=()=>{}}){
 check(Array.isArray(records)&&records.length>0&&records.length<=40&&expected===stamp(records),'CATALOG_MANIFEST_CHANGED');
 check(records[0].id===firstId&&new Set(records.map(r=>r.id)).size===records.length,'CATALOG_GROUP_CHANGED');
 check(['exercise','pilot','verify-pilot','rest','verify'].includes(mode),'CATALOG_MODE_REQUIRED');
 const checkRead=(record)=>catalogReceipt({db,reviewer,record});
 let results=[];
 if(mode==='rest')await checkRead(records[0]);
 const members=mode==='pilot'||mode==='verify-pilot'?records.slice(0,1):mode==='rest'?records.slice(1):records;
 for(const record of members){
   let proof;
   if(mode==='verify'||mode==='verify-pilot'){
     proof=await checkRead(record);
   }else{
     const apply=mode==='pilot'||mode==='rest';
     const run=await reviseSurvey({db,reviewer,record,...catalogOperations(record),apply,confirm:stamp(record)});
     if(apply){
       proof=await checkRead(record);
       check(proof.id===run.id&&proof.hash===run.hash,'CATALOG_WRONG_RECEIPT');
       proof.replayed=Boolean(run.replayed);
     }else{
       proof={title:record.title,base:record.id,changed:run.changed,previous:record.hash,applied:false,
         alreadyPublished:Boolean(run.replayed),verified:true};
     }
   }
   results.push(proof);
   await onReceipt(proof);
 }
 return results;
}
