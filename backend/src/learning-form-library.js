// Nhận phiếu do GV chọn lưu; giữ kho cá nhân và kho chuẩn có phân quyền riêng.
// Chỉ bản đã duyệt và người có quyền chuyên môn/quản trị được đưa vào Kho IZONE.
// Dùng lại tạo nháp với ID mới; không tự giao lớp hoặc sửa phiên bản đã phát hành.
import {copyAuthoringPayload,validateAuthoringPayload,FormAuthoringError} from './learning-form-authoring.js';
import {sha256,stableStringify} from './learning-domain.js';
import {createHash} from 'node:crypto';
import {withTransaction} from './db.js';
import {catalogVisible,isCatalogAdmin,assertCatalogSource,lockCatalog,sharedArchiveCourses,sharedArchiveCourse} from './learning-catalog-archive.js';
import {assertSharedCourse,sharedCourseCapabilities} from './learning-shared-course-policy.js';
import {assertSharedLibraryCurrent,sharedLibraryCurrent,sharedLibraryItem} from './learning-shared-library-revisions.js';
const fail=(code,message,status=409)=>new FormAuthoringError(code,message,[],status);
const dto=row=>({id:row.id,title:row.title,courseCode:row.course_code,scope:row.sharing_scope,createdAt:row.created_at,
  sourceDraftId:row.source_draft_id,
  sourceRevision:Number(row.source_revision),contentHash:row.content_hash,skills:[...new Set(row.public_definition.blocks.flatMap(b=>b.items.flatMap(i=>i.skillCodes||[])))],
  itemCount:row.public_definition.blocks.reduce((n,b)=>n+b.items.length,0),
  ...(row.worksheet_id?{worksheetId:row.worksheet_id}:{}),
  ...(row.current_draft_id?{editableDraftId:row.current_draft_id,editableDraftRevision:Number(row.current_revision),editableDraftStatus:row.current_status}:{}),
  ...(row.current_title?{savedTitle:row.title,title:row.current_title}:{})});
export function createLearningFormLibrary({pool,drafts,sharedRevisionCatalog=false,sharedEditingEnabled=sharedRevisionCatalog}){
 async function get(id,reviewer,database=pool,{checkCurrent=true}={}){
  const row=(await database.query(`SELECT e.* FROM learning.form_library_entry e WHERE e.id=$1::uuid
    AND (e.sharing_scope='izone' OR lower(e.owner_email)=lower($2)) AND ${catalogVisible('e.source_draft_id','e.owner_email','e.sharing_scope')}`, [id,reviewer.email])).rows[0];
  if(!row)throw fail('LIBRARY_ENTRY_NOT_FOUND','Không tìm thấy phiếu trong kho bạn được mở.',404);
  if(checkCurrent&&sharedRevisionCatalog&&row.sharing_scope==='izone')
   assertSharedLibraryCurrent(id,await sharedLibraryItem(database,id));
  return row;
 }
 function checkedSnapshot(row,{normalized=false}={}){
  const checked=validateAuthoringPayload({definition:row.public_definition,gradingKey:row.private_definition});
  // Kho giữ nguyên bản chụp; parser chỉ kiểm hợp lệ, hash phải đối chiếu dữ liệu thực lưu.
  if(sha256(stableStringify({definition:row.public_definition,gradingKey:row.private_definition}))!==row.content_hash)
    throw fail('LIBRARY_CONTENT_MISMATCH','Nội dung bản chụp trong kho chưa khớp.',500);
  return normalized?checked:{definition:row.public_definition,gradingKey:row.private_definition};
 }
 return {
  async previewInfo({id,reviewer}){
   const row=await get(id,reviewer);checkedSnapshot(row);
   return {id:row.id,revision:Number(row.source_revision),contentHash:row.content_hash};
  },
  async demoSource({grant}){
   const active=await pool.query(`SELECT email FROM mapping.reviewer_account WHERE lower(email)=lower($1) AND status='active'`,[grant.ownerEmail]);
   if(active.rowCount!==1)throw fail('LIBRARY_PREVIEW_DENIED','Quyền xem kho đã thay đổi.',403);
   const row=await get(grant.entryId,{email:active.rows[0].email});
   if(row.content_hash!==grant.contentHash||Number(row.source_revision)!==grant.revision)throw fail('LIBRARY_PREVIEW_STALE','Bản nguồn đã đổi; mở lại bản xem trước.');
   // Dịch vụ demo đối chiếu hash sau khi phân tích định nghĩa.
   const checked=checkedSnapshot(row,{normalized:true});
   return {sourceLibraryId:row.id,sourceRevision:Number(row.source_revision),contentHash:row.content_hash,
    sourceAssignmentId:null,className:'Lớp mẫu',courseCode:row.course_code||null,sessionNumber:1,title:checked.definition.title,
    definitionHash:sha256(stableStringify(checked.definition)),definition:checked.definition,gradingKey:checked.gradingKey,
    blockReleases:[],answerReleaseOverride:null};
  },
  async list({scope='personal',skill='',reviewer,worksheetHeads=false,canManageShared=false}){
   if(!['personal','izone'].includes(scope))throw fail('LIBRARY_SCOPE_INVALID','Nguồn kho chưa hợp lệ.',400);
   const heads=worksheetHeads&&scope==='personal';
   const shared=sharedRevisionCatalog&&scope==='izone';
   const {createCourses} = shared&&sharedEditingEnabled?await sharedCourseCapabilities(pool,reviewer.email):{createCourses:[]};
   const rows=(await pool.query(`SELECT e.*${heads?',w.id AS worksheet_id,w.current_draft_id,d.revision AS current_revision,d.status AS current_status,d.public_definition->>\'title\' AS current_title':''}
     ${shared?',i.course_code AS revision_course':''}
     FROM learning.form_library_entry e ${heads?'LEFT JOIN learning.form_worksheet_revision r ON r.draft_id=e.source_draft_id LEFT JOIN learning.form_worksheet w ON w.id=r.worksheet_id AND lower(w.owner_email)=lower(e.owner_email) LEFT JOIN learning.form_draft d ON d.id=w.current_draft_id':''}
     ${shared?`LEFT JOIN learning.form_shared_library_revision rev ON rev.published_entry_id=e.id
       LEFT JOIN learning.form_shared_library_item i ON i.id=COALESCE(rev.item_id,e.id)`:''}
     WHERE e.sharing_scope=$1 AND ($1='izone' OR lower(e.owner_email)=lower($2)) AND ${catalogVisible('e.source_draft_id','e.owner_email','e.sharing_scope')}
     ${shared?'AND '+sharedLibraryCurrent('e.id'):''} ORDER BY e.created_at DESC,e.id LIMIT 200`,[scope,reviewer.email])).rows;
   const archiveCourses=shared&&!canManageShared?await sharedArchiveCourses(pool,reviewer.email):[];
   return rows.map(row=>{
    const entry=dto(row);
    if(scope==='izone')entry.canArchive=canManageShared||archiveCourses.includes(sharedArchiveCourse(
      {...row,definition_course:row.public_definition.courseCode},row.revision_course?{course_code:row.revision_course}:null));
    if(shared)entry.canEditShared=createCourses.includes(row.course_code);
    return entry;
   }).filter(r=>!skill||r.skills.includes(skill));
  },
  async get({id,reviewer}){const row=await get(id,reviewer);return {...dto(row),definition:row.public_definition};},
  async editShared({id,expectedRevision,expectedHash,operationId,reviewer}){
   if(!sharedRevisionCatalog||!sharedEditingEnabled)throw fail('SHARED_EDIT_UNAVAILABLE','Sửa bài trong Kho chung hiện chưa mở.',409);
   const draftId=await withTransaction(pool,async database=>{
    await lockCatalog(database);
    const row=await get(id,reviewer,database,{checkCurrent:false});
    if(row.sharing_scope!=='izone')throw fail('LIBRARY_SCOPE_INVALID','Chọn một bài đã xuất bản trong Kho chung.',400);
    await assertSharedCourse(database,reviewer.email,row.course_code);
    if(Number(row.source_revision)!==expectedRevision||row.content_hash!==expectedHash)
     throw fail('LIBRARY_SOURCE_STALE','Bài đã đổi. Hãy mở lại từ Kho chung.');
    let item=await sharedLibraryItem(database,id);
    assertSharedLibraryCurrent(id,item);
    if(!item)item=(await database.query(`INSERT INTO learning.form_shared_library_item(id,current_entry_id,course_code)
      VALUES($1,$1,$2) RETURNING *`,[id,row.course_code])).rows[0];
    const prior=(await database.query(`SELECT d.id,d.owner_email,r.base_entry_id FROM learning.form_draft d
      LEFT JOIN learning.form_shared_library_revision r ON r.draft_id=d.id WHERE d.create_operation_id=$1`,[operationId])).rows[0];
    if(prior){
     if(prior.base_entry_id!==id||prior.owner_email.toLowerCase()!==reviewer.email.toLowerCase())
      throw fail('LIBRARY_OPERATION_CONFLICT','Mã thao tác đã dùng cho yêu cầu khác.');
     return prior.id;
    }
    const existing=(await database.query(`SELECT d.id FROM learning.form_shared_library_revision r JOIN learning.form_draft d ON d.id=r.draft_id
      WHERE r.item_id=$1 AND r.base_entry_id=$2 AND r.published_entry_id IS NULL AND lower(d.owner_email)=lower($3)`,[item.id,id,reviewer.email])).rows[0];
    if(existing)return existing.id;
    const source=checkedSnapshot(row);
    if(source.definition.courseCode!==item.course_code)throw fail('SHARED_COURSE_MISMATCH','Khóa trong bản chụp chưa khớp Kho chung.');
    const payload=copyAuthoringPayload(source);
    const draft=(await database.query(`INSERT INTO learning.form_draft(create_operation_id,owner_email,draft_scope,
      public_definition,private_definition,content_hash) VALUES($1,$2,'izone',$3,$4,$5) RETURNING id`,
    [operationId,reviewer.email,JSON.stringify(payload.definition),JSON.stringify(payload.gradingKey),payload.contentHash])).rows[0];
    await database.query(`INSERT INTO learning.form_shared_library_revision(draft_id,item_id,base_entry_id)
      VALUES($1,$2,$3)`,[draft.id,item.id,id]);
    return draft.id;
   });
   return drafts.get({id:draftId,reviewer});
  },
  async store({draftId,expectedRevision,expectedHash,scope,operationId,reviewer}){
   if(!['personal','izone'].includes(scope))throw fail('LIBRARY_SCOPE_INVALID','Nguồn kho chưa hợp lệ.',400);
   const draft=await drafts.get({id:draftId,reviewer});
   if(draft.scope==='izone')throw fail('DRAFT_SCOPE_MISMATCH','Dùng Xuất bản trong Kho chung để lưu bài.');
   if(draft.revision!==expectedRevision||draft.contentHash!==expectedHash)throw fail('DRAFT_STALE','Nháp đã đổi; đọc lại trước khi lưu vào kho.');
   if(scope==='personal'&&draft.scope==='personal'){
    validateAuthoringPayload({definition:draft.definition,gradingKey:draft.gradingKey,requireAnswers:true});
   }
   if(scope==='izone'){
    if(!['approved','published'].includes(draft.status)||draft.approvedRevision!==draft.revision||!draft.definition.courseCode)
      throw fail('LIBRARY_APPROVAL_REQUIRED','Kho IZONE chỉ nhận đúng bản đã duyệt và có mã khóa học.');
    if(!(await sharedCourseCapabilities(pool,reviewer.email)).reviewCourses.includes(draft.definition.courseCode))throw fail('LIBRARY_APPROVAL_DENIED','Cần quyền chuyên môn đúng khóa để đưa bài vào Kho chung.',403);
   }
   return withTransaction(pool,async database=>{
   await lockCatalog(database);await assertCatalogSource(database,draft.id,reviewer.email,scope);
   if(scope==='izone'&&!(await sharedCourseCapabilities(database,reviewer.email)).reviewCourses.includes(draft.definition.courseCode))throw fail('LIBRARY_APPROVAL_DENIED','Quyền chuyên môn đã thay đổi.',403);
   const current=(await database.query('SELECT revision,content_hash,status,approved_by_email,approved_hash,approved_at FROM learning.form_draft WHERE id=$1::uuid FOR UPDATE',[draft.id])).rows[0];
   if(!current||Number(current.revision)!==expectedRevision||current.content_hash!==expectedHash
     ||(scope==='izone'&&!['approved','published'].includes(current.status)))throw fail('DRAFT_STALE','Nháp đã đổi; đọc lại trước khi lưu vào kho.');
   if(scope==='personal'&&draft.scope==='personal'){
     const prior=await database.query("SELECT * FROM learning.form_library_entry WHERE source_draft_id=$1 AND source_revision=$2 AND content_hash=$3 AND sharing_scope='personal' AND lower(owner_email)=lower($4) LIMIT 1",[draft.id,draft.revision,draft.contentHash,reviewer.email]);
     if(prior.rows.length)return dto(prior.rows[0]);
   }
   await database.query(`INSERT INTO learning.form_library_entry(operation_id,owner_email,sharing_scope,source_draft_id,source_revision,
     course_code,title,public_definition,private_definition,content_hash,approved_by_email,approval_hash,approved_at) VALUES($1::uuid,$2,$3,$4::uuid,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13)
     ON CONFLICT(operation_id) DO NOTHING`,[operationId,reviewer.email,scope,draft.id,draft.revision,draft.definition.courseCode||null,
     draft.definition.title,JSON.stringify(draft.definition),JSON.stringify(draft.gradingKey),draft.contentHash,
     current.approved_by_email,current.approved_hash,current.approved_at]);
   const row=(await database.query('SELECT * FROM learning.form_library_entry WHERE operation_id=$1::uuid',[operationId])).rows[0];
   if(!row||row.owner_email!==reviewer.email||row.sharing_scope!==scope||row.source_draft_id!==draft.id||Number(row.source_revision)!==expectedRevision||row.content_hash!==draft.contentHash)
     throw fail('LIBRARY_OPERATION_CONFLICT','Mã lưu đã dùng cho phiếu hoặc nguồn khác.');
   return dto(row);
   });
  },
  async copyToPersonal({id,expectedRevision,expectedHash,title,operationId,reviewer}){
   const draftId=await withTransaction(pool,async database=>{
    await lockCatalog(database);
    const prior=(await database.query('SELECT * FROM learning.form_draft WHERE create_operation_id=$1::uuid',[operationId])).rows[0];
    if(prior){
     if(prior.owner_email.toLowerCase()!==reviewer.email.toLowerCase()||prior.draft_scope!=='personal'||
        prior.copied_library_entry_id!==id||prior.copied_library_revision!==expectedRevision||
        prior.copied_library_hash!==expectedHash||prior.copied_library_title!==title)
       throw fail('LIBRARY_OPERATION_CONFLICT','Mã sao chép đã dùng cho yêu cầu khác.');
     return prior.id;
    }
    const source=await get(id,reviewer,database);
    if(source.sharing_scope!=='izone'&&!(source.sharing_scope==='personal'&&source.owner_email.toLowerCase()===reviewer.email.toLowerCase()))throw fail('LIBRARY_SCOPE_INVALID','Chọn một bài đã xuất bản trong Kho chung.',400);
    if(Number(source.source_revision)!==expectedRevision||source.content_hash!==expectedHash)
      throw fail('LIBRARY_SOURCE_STALE','Bài nguồn đã đổi. Hãy mở lại bài trước khi nhân bản.');
    const payload=copyAuthoringPayload(checkedSnapshot(source));payload.definition.title=title;
    const checked=validateAuthoringPayload({...payload,allowIncomplete:true});
    const definition=JSON.stringify(checked.definition),key=JSON.stringify(checked.gradingKey);
    const draft=(await database.query(`INSERT INTO learning.form_draft
      (create_operation_id,owner_email,draft_scope,public_definition,private_definition,content_hash,
       copied_library_entry_id,copied_library_revision,copied_library_hash,copied_library_title)
      VALUES($1,$2,'personal',$3,$4,$5,$6,$7,$8,$9) RETURNING id,revision`,
      [operationId,reviewer.email,definition,key,checked.contentHash,id,expectedRevision,expectedHash,title])).rows[0];
    await database.query(`INSERT INTO learning.form_library_entry
      (operation_id,owner_email,sharing_scope,source_draft_id,source_revision,course_code,title,public_definition,private_definition,content_hash)
      VALUES($1,$2,'personal',$3,$4,$5,$6,$7,$8,$9)`,
      [operationId,reviewer.email,draft.id,draft.revision,checked.definition.courseCode||null,title,definition,key,checked.contentHash]);
    await database.query('INSERT INTO learning.form_worksheet(id,owner_email,current_draft_id) VALUES($1,$2,$1)',[draft.id,reviewer.email]);
    await database.query('INSERT INTO learning.form_worksheet_revision(draft_id,worksheet_id) VALUES($1,$1)',[draft.id]);
    return draft.id;
   });
   return drafts.get({id:draftId,reviewer});
  },
  async copy({id,classId,sessionNumber,operationId,reviewer}){
   const token=createHash('sha256').update(id+':'+operationId).digest('hex');
   operationId=token.slice(0,8)+'-'+token.slice(8,12)+'-4'+token.slice(13,16)+'-a'+token.slice(17,20)+'-'+token.slice(20,32);
   const row=await get(id,reviewer),payload=copyAuthoringPayload({definition:row.public_definition,gradingKey:row.private_definition});
   // create giữ idempotency theo operation; dùng lại payload của nháp trước khi remap nếu đây là retry.
   const prior=(await pool.query('SELECT id,owner_email,erp_course_class_id,session_number FROM learning.form_draft WHERE create_operation_id=$1::uuid',[operationId])).rows[0];
   if(prior){if(prior.owner_email!==reviewer.email||String(prior.erp_course_class_id)!==String(classId)||Number(prior.session_number)!==sessionNumber)
     throw fail('LIBRARY_OPERATION_CONFLICT','Mã sao chép đã dùng cho đích khác.');return drafts.get({id:prior.id,reviewer});}
   return drafts.create({classId,sessionNumber,operationId,...payload,reviewer});
  }
 };
}
