import {recordPreview,recordApplied} from './learning-ai-review.js';
// Nhận nháp của giảng viên đã đăng nhập: kiểm đúng chủ/lớp, revision và danh mục trước mọi lần ghi.
// Key chỉ trả vào phiên của người sở hữu; mọi save/import không tạo phiếu, roster hoặc Portal job.
import crypto from 'node:crypto';
import {selectionWritesPaused,aiImportPaused} from './learning-authoring-policy.js';
import {catalogVisible,assertCatalogSource,lockCatalog} from './learning-catalog-archive.js';
import {sha256,stableStringify} from './learning-domain.js';
import {withTransaction} from './db.js';
import {assertSharedCourse,sharedCourseCapabilities} from './learning-shared-course-policy.js';
import {lockSharedLibraryDraft} from './learning-catalog-archive.js';
import {assertSharedLibraryCurrent} from './learning-shared-library-revisions.js';
import {authorizeLearningClassSql,authorizeLearningJourneyPlanAssignmentSql} from './learning-sql.js';
import {validateAuthoringPayload,copyAuthoringPayload,FormAuthoringError,hasSelectionRule} from './learning-form-authoring.js';
import {previewFormImport} from './learning-form-import.js';
import {createLearningFormPublishingService} from './learning-form-publishing.js';
import {previewAiImport} from './learning-ai-import.js';
import {parseFormDefinition} from './learning-contracts.js';
import {createWorksheetEditing} from './learning-worksheet-editing.js';
import {createSharedDraftActions,sharedBaseState} from './learning-shared-draft-actions.js';

function error(code,message,status=409) {return new FormAuthoringError(code,message,[],status);}
function dto(row,{includeKey=true}={}) {
  return {id:row.id,...(['izone','personal'].includes(row.draft_scope)?{scope:row.draft_scope}:{}),
    classId:row.erp_course_class_id==null?null:String(row.erp_course_class_id),sessionNumber:row.session_number==null?null:Number(row.session_number),
    revision:Number(row.revision),status:row.status,contentHash:row.content_hash,definition:row.public_definition,
    ...(includeKey?{gradingKey:row.private_definition}:{}),approvedRevision:row.approved_revision||null,
    updatedAt:row.updated_at,assignmentId:row.published_assignment_id||null};
}

function preventNewRules(next,old){
  if(!selectionWritesPaused())return;
  const known=new Map((old?.public_definition?.blocks||[]).flatMap(b=>b.items.map(i=>[i.itemVersionId,i])));
  for(const item of next.definition.blocks.flatMap(b=>b.items)){
    if(!hasSelectionRule(item,next.gradingKey))continue;
    const existing=known.get(item.itemVersionId);
    if(!existing||stableStringify(existing.interactionConfig)!==stableStringify(item.interactionConfig))
      throw error('DRAFT_SELECTION_PAUSED','Tạm dừng tạo quy tắc lựa chọn mới. Giữ lại nội dung để kiểm tra.',503);
  }
}
function guardSelectionSave(row,next,selectionVersion){
  preventNewRules(next,row);
  const nextItems=new Map(next.definition.blocks.flatMap(b=>b.items.map(i=>[i.itemVersionId,i])));
  const oldKey=row.private_definition||{};
  for(const previous of row.public_definition.blocks.flatMap(b=>b.items)){
    const id=previous.itemVersionId, current=nextItems.get(id);
    if(!current)continue; // Removing a question deliberately is different from stripping its rule.
    const source=oldKey.selectionSources?.[id],after=next.gradingKey.selectionSources?.[id];
    const oldConfig=previous.interactionConfig||{};
    const protectedSurvey=previous.layoutType==='multiple_choice_cards'&&previous.graderType==='none'
      &&(oldConfig.maxSelections!==undefined||oldConfig.exclusiveOptionId!==undefined);
    if(source&&(!after||stableStringify(source)!==stableStringify(after))||
       oldKey.importReviews?.[id]?.selectionReview&&!next.gradingKey.importReviews?.[id]?.selectionReview){
      throw error('DRAFT_SELECTION_SOURCE_CHANGED','Cần giữ bằng chứng và cảnh báo của câu đã nhập. Hãy tải lại bản đang lưu.');
    }
    if(!source&&!protectedSurvey)continue;
    const config=current.interactionConfig||{};
    if(selectionVersion!==1&&(oldConfig.maxSelections!==config.maxSelections||oldConfig.exclusiveOptionId!==config.exclusiveOptionId||
      previous.layoutType!==current.layoutType||previous.kind!==current.kind||stableStringify(previous.options)!==stableStringify(current.options))){
      throw error('DRAFT_SELECTION_UPGRADE','Tab này chưa hỗ trợ quy tắc chọn. Giữ nội dung đang soạn và mở lại phiếu trong tab mới.');
    }
  }
}

function checkImportSpace(row,targetBlockId,n=1){
  const blocks=row.public_definition.blocks;
  const target=targetBlockId?blocks.find(b=>b.blockId===targetBlockId):null;
  if(targetBlockId&&!target)throw error('AI_IMPORT_TARGET','Phần đã chọn không còn trong nháp.');
  const remaining=Math.min(100-blocks.reduce((count,b)=>count+b.items.length,0),target?40-target.items.length:100);
  if(n>remaining)throw error('AI_IMPORT_LIMIT','Chỉ còn chỗ cho '+remaining+' câu'+(target?' trong phần này':' trên phiếu')+'. Hãy chia lại nội dung.',422);
}

function validateDraftPreview(definition,gradingKey) {
  // Xem trước cho phép thiếu đáp án, nhưng mỗi phương án hiển thị phải có nội dung.
  const checked=validateAuthoringPayload({definition,gradingKey,allowIncomplete:true});
  for(const [blockIndex,block] of checked.definition.blocks.entries()) {
    for(const item of block.items) {
      const optionIndex=item.options.findIndex(option=>!option.label.trim());
      if(optionIndex<0)continue;
      const section=block.title.trim()?`“${block.title.trim()}”`:blockIndex+1;
      const option=optionIndex<26?String.fromCharCode(65+optionIndex):optionIndex+1;
      throw error('DRAFT_PREVIEW_BLANK_OPTION',`Phần ${section}, câu ${item.position}: phương án ${option} đang để trống. Hãy nhập nội dung hoặc bỏ phương án này.`);
    }
  }
  try{checked.definition=parseFormDefinition(checked.definition);}
  catch{throw error('DRAFT_PREVIEW_INCOMPLETE','Hãy hoàn thiện nội dung và cấu trúc câu hỏi trước khi xem thử; đáp án có thể bổ sung sau.');}
  return checked;
}

export function createLearningFormDraftService({pool,erpScheduleReader=null,portalAssignmentReader=null,
  portalFirstForClass=()=>false,portalWindowForClass=()=>false,sharedRevisionCatalog=false,sharedEditingEnabled=sharedRevisionCatalog}) {
  async function authorizeClass(database,classId,reviewer) {
    const result=await database.query(authorizeLearningClassSql,[reviewer.email,reviewer.canAccessAllClasses,classId]);
    if(result.rowCount!==1) throw error('DRAFT_CLASS_ACCESS_DENIED','Bạn chưa được cấp quyền soạn phiếu cho lớp này.',403);
    return result.rows[0];
  }
  async function owned(database,id,reviewer,{lock=false}={}) {
    if(lock)await lockCatalog(database);
    const result=await database.query(`SELECT * FROM learning.form_draft WHERE id=$1::uuid
      AND lower(owner_email)=lower($2)${lock?' FOR UPDATE':''};`,[id,reviewer.email]);
    if(result.rowCount!==1) throw error('DRAFT_NOT_FOUND','Không tìm thấy nháp thuộc phiên của bạn.',404);
    const row=result.rows[0];
    await assertCatalogSource(database,id,reviewer.email,row.draft_scope==='izone'?'izone':'personal');
    if(row.draft_scope==='izone')await assertSharedCourse(database,reviewer.email,row.public_definition.courseCode);
    else if(row.draft_scope!=='personal')await authorizeClass(database,row.erp_course_class_id,reviewer);
    return row;
  }
  async function create({scope='class',classId=null,sessionNumber=null,definition,gradingKey,operationId,sourceAssignmentId=null,reviewer}) {
    if(!['class','personal','izone'].includes(scope)||scope==='class'&&(classId===null||sessionNumber===null)
      ||scope!=='class'&&(classId!==null||sessionNumber!==null||sourceAssignmentId!==null))
      throw error('DRAFT_SCOPE_MISMATCH','Lớp và buổi chỉ được lưu với nháp theo lớp.',400);
    const checked=validateAuthoringPayload({definition,gradingKey,allowIncomplete:true});
    preventNewRules(checked);
    return withTransaction(pool,async client=>{
      if(scope==='izone')await assertSharedCourse(client,reviewer.email,checked.definition.courseCode);
      else if(scope==='class')await authorizeClass(client,classId,reviewer);
      const id=crypto.randomUUID(),scoped=scope!=='class';
      await client.query(`INSERT INTO learning.form_draft (id,create_operation_id,owner_email,erp_course_class_id,
        session_number,public_definition,private_definition,content_hash,source_assignment_id${scoped?',draft_scope':''})
        VALUES ($1::uuid,$2::uuid,$3,$4::bigint,$5,$6::jsonb,$7::jsonb,$8,$9::uuid${scoped?',$10':''})
        ON CONFLICT (create_operation_id) DO NOTHING;`,[id,operationId,reviewer.email,classId,sessionNumber,
        JSON.stringify(checked.definition),JSON.stringify(checked.gradingKey),checked.contentHash,sourceAssignmentId,
        ...(scoped?[scope]:[])]);
      const saved=await client.query('SELECT * FROM learning.form_draft WHERE create_operation_id=$1::uuid;',[operationId]);
      const row=saved.rows[0];
      if(!row||row.owner_email.toLowerCase()!==reviewer.email.toLowerCase()||(row.draft_scope||'class')!==scope||String(row.erp_course_class_id)!==String(classId)
        ||(row.session_number==null?null:Number(row.session_number))!==sessionNumber||row.source_assignment_id!==sourceAssignmentId
        ||(!sourceAssignmentId&&row.content_hash!==checked.contentHash)) {
        throw error('DRAFT_OPERATION_CONFLICT','Mã thao tác đã dùng cho một nháp khác.');
      }
      return {...dto(row),missingAnswers:checked.missingAnswers,replayed:row.id!==id};
    });
  }
  const editWorksheet=createWorksheetEditing({pool,owned,dto});
  return {
    ...createSharedDraftActions({pool,owned,dto,sharedRevisionCatalog}),
    ...createLearningFormPublishingService({pool,authorizeClass,owned,dto,erpScheduleReader,portalAssignmentReader,
      portalFirstForClass,portalWindowForClass,sharedRevisionCatalog,sharedEditingEnabled}),
    editWorksheet,
    async editAssignedWorksheet({assignmentId,operationId,reviewer}){
      const access=await pool.query(authorizeLearningJourneyPlanAssignmentSql,[assignmentId,reviewer.email,reviewer.canAccessAllClasses]);
      if(access.rowCount!==1)throw error('DRAFT_CLASS_ACCESS_DENIED','Bạn chưa được cấp quyền mở phiếu của lớp này.',403);
      const row=(await pool.query(`SELECT draft.id FROM learning.form_delivery delivery
        JOIN learning.form_publication p ON p.id=delivery.publication_id
        LEFT JOIN learning.form_library_entry e ON e.id=p.source_library_id
        JOIN learning.form_draft draft ON draft.id=COALESCE(p.source_draft_id,e.source_draft_id)
        WHERE delivery.assignment_id=$1::uuid AND lower(draft.owner_email)=lower($2)
        UNION ALL SELECT id FROM learning.form_draft WHERE published_assignment_id=$1::uuid AND lower(owner_email)=lower($2) LIMIT 1`,[assignmentId,reviewer.email])).rows[0];
      if(!row)throw error('WORKSHEET_SOURCE_NOT_OWNED','Phiếu nguồn thuộc người khác; chỉ có thể tạo bản riêng để chỉnh sửa.');
      return editWorksheet({id:row.id,operationId,reviewer});
    },
    create,
    async copyDraft({id,classId,sessionNumber,operationId,reviewer}){
      const source=await owned(pool,id,reviewer);
      const token=sha256(id+':'+operationId);
      operationId=token.slice(0,8)+'-'+token.slice(8,12)+'-4'+token.slice(13,16)+'-a'+token.slice(17,20)+'-'+token.slice(20,32);
      const prior=(await pool.query('SELECT id,erp_course_class_id,session_number,owner_email FROM learning.form_draft WHERE create_operation_id=$1::uuid',[operationId])).rows[0];
      if(prior){if(String(prior.erp_course_class_id)!==String(classId)||Number(prior.session_number)!==sessionNumber||prior.owner_email.toLowerCase()!==reviewer.email.toLowerCase())
        throw error('DRAFT_OPERATION_CONFLICT','Mã sao chép đã dùng cho đích khác.');return dto(await owned(pool,prior.id,reviewer));}
      const payload=copyAuthoringPayload({definition:source.public_definition,gradingKey:source.private_definition});
      return create({...payload,classId,sessionNumber,operationId,reviewer});
    },
    async getPreview({id,expectedRevision,reviewer}) {
      const draft=dto(await owned(pool,id,reviewer));
      if(draft.revision!==expectedRevision) throw error('DRAFT_STALE','Nháp đã đổi; tải và đối chiếu lại.');
      validateDraftPreview(draft.definition,draft.gradingKey);
      return draft;
    },
    async demoSource({grant}) {
      const active=await pool.query(`SELECT account.email,
        EXISTS(SELECT 1 FROM learning.progress_log_admin AS admin WHERE lower(admin.reviewer_email)=lower(account.email)
          AND admin.status='active') AS progress_log_admin
        FROM mapping.reviewer_account AS account WHERE lower(account.email)=lower($1) AND account.status='active';`,[grant.ownerEmail]);
      if(active.rowCount!==1) throw error('DRAFT_PREVIEW_DENIED','Quyền xem thử đã thay đổi.',403);
      const account=active.rows[0],reviewer={email:account.email,canAccessAllClasses:account.progress_log_admin===true};
      const row=await owned(pool,grant.draftId,reviewer);
      if(Number(row.revision)!==grant.revision||row.content_hash!==grant.contentHash) throw error('DRAFT_PREVIEW_STALE','Nháp đã đổi; hãy mở lại bản xem thử.');
      const checked=validateDraftPreview(row.public_definition,row.private_definition);
      const shared=row.draft_scope==='izone';
      const target=shared||row.draft_scope==='personal'?null:await authorizeClass(pool,row.erp_course_class_id,reviewer);
      return {sourceDraftId:row.id,sourceRevision:Number(row.revision),contentHash:row.content_hash,
        sourceAssignmentId:null,className:target?.class_name||(shared?'Kho chung':'Kho cá nhân'),courseCode:checked.definition.courseCode||null,
        sessionNumber:Number(row.session_number||1),title:checked.definition.title,definitionHash:sha256(stableStringify(checked.definition)),
        definition:checked.definition,gradingKey:checked.gradingKey,blockReleases:[],answerReleaseOverride:null};
    },
    async list({classId,scope,reviewer,worksheetHeads=false}) {
      if(scope==='izone'){
        const {createCourses}=await sharedCourseCapabilities(pool,reviewer.email);
        if(!createCourses.length)return [];
        const {rows}=await pool.query(`SELECT d.*${sharedRevisionCatalog?',r.base_entry_id,i.current_entry_id,i.archived_at AS base_archived_at':''}
          FROM learning.form_draft d ${sharedRevisionCatalog?`LEFT JOIN learning.form_shared_library_revision r ON r.draft_id=d.id
          LEFT JOIN learning.form_shared_library_item i ON i.id=r.item_id`:''} WHERE d.draft_scope='izone'
          AND lower(d.owner_email)=lower($1) AND d.public_definition->>'courseCode'=ANY($2::text[])
          AND ${catalogVisible('d.id','d.owner_email',"'izone'")}
          AND NOT EXISTS(SELECT 1 FROM learning.form_publication p WHERE p.source_draft_id=d.id)
          ORDER BY d.updated_at DESC,d.id LIMIT 100`,[reviewer.email,createCourses]);
        return rows.map(row=>({...dto(row,{includeKey:false}),canUseSharedDraftActions:true,sharedBaseState:sharedBaseState(row)}));
      }
      await authorizeClass(pool,classId,reviewer);
      const result=await pool.query(`SELECT d.id,d.erp_course_class_id,d.session_number,d.revision,d.status,d.content_hash,
        d.public_definition->>'title' AS title,d.updated_at${worksheetHeads?',COALESCE(r.worksheet_id,d.id) AS worksheet_id':''} FROM learning.form_draft d
        ${worksheetHeads?'LEFT JOIN learning.form_worksheet_revision r ON r.draft_id=d.id LEFT JOIN learning.form_worksheet w ON w.id=r.worksheet_id':''}
        WHERE d.erp_course_class_id=$1::bigint AND lower(d.owner_email)=lower($2) AND ${catalogVisible('d.id','d.owner_email')}
        ${worksheetHeads?'AND (w.id IS NULL OR w.current_draft_id=d.id)':''} ORDER BY d.updated_at DESC,d.id LIMIT 100;`,[classId,reviewer.email]);
      return result.rows.map(row=>({id:row.id,classId:String(row.erp_course_class_id),sessionNumber:Number(row.session_number),
        revision:Number(row.revision),status:row.status,title:row.title,updatedAt:row.updated_at,...(worksheetHeads?{worksheetId:row.worksheet_id}:{})}));
    },
    async listPersonal({reviewer,afterUpdatedAt=null,afterId=null}){
      const limit=100;
      const {rows}=await pool.query(`SELECT d.id,d.revision,d.status,d.content_hash,d.updated_at,
        d.public_definition->>'title' AS title,COALESCE(r.worksheet_id,d.id) AS worksheet_id,
        to_char(d.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
        p.id AS publication_id,p.form_version_id AS publication_version,p.source_library_id
        FROM learning.form_draft d
        LEFT JOIN learning.form_worksheet_revision r ON r.draft_id=d.id
        LEFT JOIN learning.form_worksheet w ON w.id=r.worksheet_id
        LEFT JOIN learning.form_publication p ON p.form_version_id::text=d.public_definition->>'formVersionId'
          AND p.content_hash=d.content_hash AND lower(p.owner_email)=lower(d.owner_email)
        WHERE d.draft_scope='personal' AND lower(d.owner_email)=lower($1)
          AND ${catalogVisible('d.id','d.owner_email')} AND (w.id IS NULL OR w.current_draft_id=d.id)
          AND ($2::timestamptz IS NULL OR (d.updated_at,d.id)<($2::timestamptz,$3::uuid))
        ORDER BY d.updated_at DESC,d.id DESC LIMIT $4`,[reviewer.email,afterUpdatedAt,afterId,limit+1]);
      const page=rows.slice(0,limit),last=page.at(-1);
      return {drafts:page.map(row=>({id:row.id,scope:'personal',classId:null,sessionNumber:null,revision:Number(row.revision),
        status:row.publication_id?'published':row.status,contentHash:row.content_hash,title:row.title,updatedAt:row.updated_at,worksheetId:row.worksheet_id,
        ...(row.publication_id?{publication:{id:row.publication_id,draftId:row.id,revision:Number(row.revision),
          contentHash:row.content_hash,formVersionId:row.publication_version,libraryEntryId:row.source_library_id}}:{})})),
        next:rows.length>limit?{afterUpdatedAt:last.cursor_time,afterId:last.id}:null};
    },
    async get({id,reviewer}) {
      const row=await owned(pool,id,reviewer),value=dto(row);
      if(sharedRevisionCatalog&&row.draft_scope==='izone'){
        const linked=await pool.query('SELECT 1 FROM learning.form_shared_library_revision WHERE draft_id=$1',[id]);
        if(linked.rowCount)value.sharedLibraryEdit=true;
      }
      if(row.status==='published') {
        const assignment=await pool.query('SELECT public_token::text FROM learning.form_assignment WHERE id=$1::uuid;',[row.published_assignment_id]);
        value.publicToken=assignment.rows[0]?.public_token||null;
      }
      return value;
    },
    async save({id,operationId,expectedRevision,sessionNumber=null,definition,gradingKey,reviewer,selectionVersion}) {
      const checked=validateAuthoringPayload({definition,gradingKey,allowIncomplete:true});
      return withTransaction(pool,async client=>{
        const revision=await lockSharedLibraryDraft(client,id,sharedRevisionCatalog);
        const row=await owned(client,id,reviewer,{lock:true});
        const shared=row.draft_scope==='izone';
        if(revision){
          if(revision.item.archived_at)assertSharedLibraryCurrent(revision.base_entry_id,revision.item);
          if(checked.definition.courseCode!==revision.item.course_code)
            throw error('SHARED_COURSE_MISMATCH','Bản sửa phải giữ khóa của bài trong Kho chung.',409);
        }
        if(row.draft_scope==='personal'&&sessionNumber!==null)
          throw error('DRAFT_STALE','Nháp đã chuyển về Kho cá nhân. Hãy đối chiếu nội dung với bản mới trên máy chủ.');
        if(shared!==(sessionNumber===null)&&row.draft_scope!=='personal')
          throw error('DRAFT_SCOPE_MISMATCH','Đích lưu nháp không khớp.',400);
        if(shared)await assertSharedCourse(client,reviewer.email,checked.definition.courseCode);
        if((shared||row.draft_scope==='personal')&&(await client.query(
          'SELECT 1 FROM learning.form_publication WHERE source_draft_id=$1 OR form_version_id::text=$2 LIMIT 1',
          [id,row.public_definition.formVersionId])).rowCount)
          throw error('DRAFT_ALREADY_PUBLISHED','Bài đã xuất bản.',409);
        const storedSession=value=>value==null?null:Number(value);
        if(row.status==='published') throw error('DRAFT_ALREADY_PUBLISHED','Phiếu đã phát hành; hãy sao chép thành nháp mới.');
        if(definition.formVersionId!==row.public_definition.formVersionId) throw error('DRAFT_VERSION_CHANGED','Không đổi ID phiên bản của nháp đang sửa.');
        if(Number(row.revision)===expectedRevision+1&&row.content_hash===checked.contentHash&&storedSession(row.session_number)===sessionNumber) {
          return {...dto(row),...(revision?{sharedLibraryEdit:true}:{}),missingAnswers:checked.missingAnswers,replayed:true};
        }
        if(Number(row.revision)!==expectedRevision) throw error('DRAFT_STALE','Nháp đã được lưu ở tab khác. Bản đang soạn chưa được ghi đè; hãy đối chiếu phiên bản mới.');
        guardSelectionSave(row,checked,selectionVersion);
        const saved=await client.query(`UPDATE learning.form_draft SET public_definition=$2::jsonb,
          private_definition=$3::jsonb,content_hash=$4,session_number=$5,revision=revision+1,status='draft',
          approved_hash=NULL,approved_revision=NULL,approved_by_email=NULL,approved_at=NULL,updated_at=now()
          WHERE id=$1::uuid AND revision=$6 RETURNING *;`,[id,JSON.stringify(checked.definition),JSON.stringify(checked.gradingKey),
          checked.contentHash,sessionNumber,expectedRevision]);
        if(saved.rowCount!==1) throw error('DRAFT_STALE','Nháp đã đổi trong lúc lưu.');
        const readback=await client.query('SELECT * FROM learning.form_draft WHERE id=$1::uuid;',[id]);
        const current=readback.rows[0];
        if(!current||Number(current.revision)!==expectedRevision+1||current.content_hash!==checked.contentHash
          ||storedSession(current.session_number)!==sessionNumber) throw error('DRAFT_READBACK_MISMATCH','Chưa xác nhận được nháp vừa lưu.',500);
        await recordApplied(client,current,operationId);
        return {...dto(current),...(revision?{sharedLibraryEdit:true}:{}),missingAnswers:checked.missingAnswers,replayed:false};
      });
    },
    async copyAssignment({assignmentId,classId,sessionNumber,operationId,reviewer}) {
      const access=await pool.query(authorizeLearningJourneyPlanAssignmentSql,[assignmentId,reviewer.email,reviewer.canAccessAllClasses]);
      if(access.rowCount!==1) throw error('DRAFT_SOURCE_ACCESS_DENIED','Không được sao chép phiếu ngoài phạm vi lớp.',403);
      await authorizeClass(pool,classId,reviewer);
      const source=await pool.query(`SELECT version.public_definition,grading.private_definition FROM learning.form_assignment AS assignment
        JOIN learning.form_version AS version ON version.id=assignment.form_version_id
        JOIN learning.form_grading_key AS grading ON grading.form_version_id=version.id
        WHERE assignment.id=$1::uuid AND assignment.status IN ('published','closed');`,[assignmentId]);
      if(source.rowCount!==1) throw error('DRAFT_SOURCE_NOT_FOUND','Phiếu nguồn chưa sẵn sàng để sao chép.',404);
      // Retry copy phải phục hồi nháp cũ, không remap thêm ID rồi báo xung đột giả.
      const prior=await pool.query('SELECT * FROM learning.form_draft WHERE create_operation_id=$1::uuid;',[operationId]);
      if(prior.rowCount) {
        const row=await owned(pool,prior.rows[0].id,reviewer);
        if(String(row.erp_course_class_id)!==String(classId)||Number(row.session_number)!==sessionNumber
          ||row.source_assignment_id!==assignmentId) throw error('DRAFT_OPERATION_CONFLICT','Mã thao tác đã dùng cho nguồn hoặc đích khác.');
        return {...dto(row),replayed:true};
      }
      const copied=copyAuthoringPayload({definition:source.rows[0].public_definition,gradingKey:source.rows[0].private_definition});
      return create({classId,sessionNumber,definition:copied.definition,gradingKey:copied.gradingKey,operationId,sourceAssignmentId:assignmentId,reviewer});
    },
    async previewAiImport({id,text,expectedRevision,reviewer,operationId,targetBlockId,selectionVersion}) {
      const row=await owned(pool,id,reviewer);
      if(Number(row.revision)!==expectedRevision)throw error('DRAFT_STALE','Nháp đã đổi; đối chiếu trước khi nhập AI.');
      if(row.status==='published')throw error('DRAFT_ALREADY_PUBLISHED','Tạo bản sao trước khi nhập thêm câu.');
      checkImportSpace(row,targetBlockId);
      if(aiImportPaused())throw error('AI_IMPORT_PAUSED','Tạm dừng tạo bài bằng AI. Hãy giữ lại nguồn và đối chiếu thủ công.',503);
      if(operationId&&Object.values(row.private_definition.selectionSources||{}).some(s=>s.requestId===operationId))
        throw error('AI_IMPORT_ALREADY_APPLIED','Lượt nhập này đã có trong bản lưu. Hãy mở lại nháp để kiểm tra.');
      const preview=await previewAiImport({text,definition:row.public_definition,gradingKey:row.private_definition,
        ...(operationId?{requestId:operationId}:{}),targetBlockId});
      if(aiImportPaused())throw error('AI_IMPORT_PAUSED','Đã dừng nhập AI. Giữ đề để đối chiếu, chưa thêm câu nào.',503);
      checkImportSpace(row,targetBlockId,preview.rows.length);
      const sources=Object.values(preview.payload.gradingKey.selectionSources||{}).filter(s=>s.requestId===preview.requestId);
      if(sources.length&&selectionVersion!==1)
        throw error('AI_IMPORT_UPGRADE','Cần mở bộ soạn mới để kiểm quy tắc chọn. Hãy giữ đề và tải lại trang trước khi nhập.');
      if(sources.length&&selectionWritesPaused())
        throw error('AI_IMPORT_PAUSED','Tạm dừng thêm quy tắc lựa chọn. Giữ đề để đối chiếu trước khi nhập.',503);
      const after=await owned(pool,id,reviewer);
      if(after.revision!==row.revision||after.content_hash!==row.content_hash)throw error('DRAFT_STALE','Nháp đổi trong khi AI xử lý; chưa thêm câu, hãy xem trước lại.');
      await recordPreview(pool,row,preview);
      return {...preview,baseRevision:Number(row.revision)};
    },
    async previewImport({id,text,expectedRevision,reviewer}) {
      const row=await owned(pool,id,reviewer);
      if(Number(row.revision)!==expectedRevision) throw error('DRAFT_STALE','Nháp đã đổi; hãy đối chiếu trước khi nhập.');
      if(row.status==='published') throw error('DRAFT_ALREADY_PUBLISHED','Hãy tạo bản sao trước khi nhập thêm câu.');
      return {baseRevision:Number(row.revision),...previewFormImport(text,{definition:row.public_definition,gradingKey:row.private_definition})};
    }
  };
}
