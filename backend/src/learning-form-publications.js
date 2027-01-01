import {deliveryStage} from './learning-delivery-stage.js';
import {verifyMakeupRecipients} from './learning-makeup-proof.js';
import {makeupWindow} from "./learning-delivery-readiness.js";
import {aiReview} from './learning-ai-review.js';
import { readPortalCommentBindings } from './learning-comment-portal-session.js';
import {readIntradayRosterClassIds} from './learning-intraday-class-roster.js';
import {lockPortalRosterClass} from './learning-portal-roster-provision.js';
// Nhận nháp đã duyệt hoặc bản xuất bản; không tạo bài nộp/điểm danh khi xuất bản hay giao.
// Mỗi đích giao có transaction và mã retry riêng; lỗi một đích không nhân các đích đã thành công.
import {withTransaction} from './db.js';
import {catalogVisible,lockCatalog,assertCatalogSource,lockSharedLibraryDraft} from './learning-catalog-archive.js';
import {assignmentOrigin} from './learning-assignment-origin.js';
import {assertSharedLibraryCurrent,assertSharedPublicationCurrent,sharedLibraryItem} from './learning-shared-library-revisions.js';
import crypto from 'node:crypto';
import {assertSelectionRelease,validateAuthoringPayload,FormAuthoringError} from './learning-form-authoring.js';
import {sha256,stableStringify,gradeLearningSubmission} from './learning-domain.js';
import {parseFormDefinition,parseFormGradingKey} from './learning-contracts.js';
import {decorateSchedule,matchesConfirmedScheduleSlot} from './learning-schedule-plan.js';
import {assignmentPortalSchedule,occupiedPortalTargetsSql,portalAssignmentTargets,isPortalAssignmentOccupied,
  portalAssignmentStorageNumber,reservedPortalStorageNumbersSql} from './learning-portal-assignment-schedule.js';
import {readCourseCurrentRoster,rosterIsVerified} from './learning-course-overview.js';
import {buildLearningClassAccessPredicate,authorizeLearningJourneyPlanAssignmentSql,insertLearningAssignmentSql,insertLearningAssignmentRosterSql,
  insertLearningAssignmentBlockReleaseSql,fetchLearningRosterForClassSql} from './learning-sql.js';

const fail=(code,message,status=409)=>new FormAuthoringError(code,message,[],status);
const publicationDto=row=>({id:row.id,draftId:row.source_draft_id||row.bound_draft_id||null,
  assignmentId:row.source_assignment_id||null,libraryEntryId:row.source_library_id||null,revision:Number(row.source_revision),
  contentHash:row.content_hash,formVersionId:row.form_version_id});
const hasScore=definition=>definition.blocks.some(block=>block.items.some(item=>item.maxScore>0));
function legacyNormalizedDraftMatches(row,snapshotHash){
  // Bản cũ đã trim khi xuất bản nhưng giữ hash nháp. Chỉ nhận lại khi có đủ bằng chứng
  // đúng revision đã duyệt và snapshot đúng bằng kết quả chuẩn hóa; không sửa dữ liệu bất biến.
  if(!row.source_draft_id||row.source_content_hash||row.draft_status!=='approved'
    ||Number(row.source_revision)!==Number(row.draft_revision)
    ||Number(row.draft_approved_revision)!==Number(row.draft_revision)
    ||row.draft_approval_hash!==row.draft_hash||row.draft_hash!==row.content_hash
    ||!row.approved_by_email||!row.draft_definition||!row.draft_key)return false;
  if(sha256(stableStringify({definition:row.draft_definition,gradingKey:row.draft_key}))!==row.draft_hash)return false;
  try{
    return validateAuthoringPayload({definition:row.draft_definition,gradingKey:row.draft_key,
      requireAnswers:true}).contentHash===snapshotHash;
  }catch{return false;}
}
function validatePublishedSource({definition,gradingKey}){
  // Nguồn đã phát được kiểm bằng hợp đồng reader/chấm hiện hành, không áp danh mục tạo câu mới.
  // Giữ nguyên payload/hash lịch sử; không thêm default hoặc chuyển dạng khi giao lại.
  parseFormDefinition(definition);parseFormGradingKey(gradingKey);
  assertSelectionRelease(definition,gradingKey);
  if(definition.formVersionId!==gradingKey.formVersionId)throw fail('PUBLICATION_CONTENT_MISMATCH','Đáp án không thuộc phiên bản nguồn.',500);
  gradeLearningSubmission({definition,gradingKey,responses:{}});
  return {definition:structuredClone(definition),gradingKey:structuredClone(gradingKey),contentHash:sha256(stableStringify({definition,gradingKey}))};
}
function accessSql(email,all){
  const activeEntry=`EXISTS(SELECT 1 FROM learning.form_library_entry entry WHERE
      ((entry.id=publication.source_library_id AND entry.content_hash=publication.source_content_hash)
        OR (entry.source_draft_id=publication.source_draft_id AND entry.source_revision=publication.source_revision AND entry.content_hash=publication.content_hash)
        OR (entry.public_definition->>'formVersionId'=publication.form_version_id::text AND entry.content_hash=publication.content_hash))
      AND ${catalogVisible('entry.source_draft_id','entry.owner_email','entry.sharing_scope')}
      AND (entry.sharing_scope='izone' OR lower(entry.owner_email)=lower(${email})))`;
  return `((${activeEntry} OR (${catalogVisible('publication.source_draft_id','publication.owner_email')} AND NOT EXISTS(
      SELECT 1 FROM learning.form_library_entry archived_entry JOIN learning.form_catalog_archive archived ON
      archived.source_draft_id=archived_entry.source_draft_id AND lower(archived.owner_email)=lower(archived_entry.owner_email) AND archived.sharing_scope=archived_entry.sharing_scope
      WHERE archived_entry.id=publication.source_library_id))) AND ((publication.source_draft_id IS NOT NULL AND lower(publication.owner_email)=lower(${email}))
    OR ${activeEntry}
    OR EXISTS(SELECT 1 FROM learning.form_assignment source_assignment WHERE source_assignment.form_version_id=publication.form_version_id
      AND (${all}::boolean OR ${buildLearningClassAccessPredicate({reviewerEmailSql:email,classIdSql:'source_assignment.erp_course_class_id'})}))))`;
}
function targetOperation(operationId,classId,sessionNumber){
  const h=sha256(operationId+':'+classId+':'+sessionNumber);
  return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
}

export function createLearningFormPublications({pool,authorizeClass,owned,authority,assertCourse,erpScheduleReader,portalAssignmentReader,
  portalFirstForClass=()=>false,sharedRevisionCatalog=false,sharedEditingEnabled=sharedRevisionCatalog}){
  async function lockSource(database,key){
    await database.query('INSERT INTO learning.form_publication_lock(source_key) VALUES($1) ON CONFLICT DO NOTHING',[key]);
    await database.query('SELECT source_key FROM learning.form_publication_lock WHERE source_key=$1 FOR UPDATE',[key]);
  }
  async function storeVersion(database,definition,key,owner,approver){
    const template=(await database.query(`INSERT INTO learning.form_template(title,kind,created_by_email) VALUES($1,$2,$3) RETURNING id`,[definition.title,definition.kind,owner])).rows[0];
    await database.query(`INSERT INTO learning.form_version(id,template_id,version,public_definition,definition_hash,status,
      created_by_email,approved_by_email,published_at) VALUES($1::uuid,$2::uuid,1,$3::jsonb,$4,'published',$5,$6,now())`,
      [definition.formVersionId,template.id,JSON.stringify(definition),sha256(stableStringify(definition)),owner,approver]);
    await database.query(`INSERT INTO learning.form_grading_key(form_version_id,schema_version,grader_version,private_definition,content_hash)
      VALUES($1::uuid,'FormGradingKeyV1',$2,$3::jsonb,$4)`,[definition.formVersionId,key.graderVersion,JSON.stringify(key),sha256(stableStringify(key))]);
  }
  async function checkSchedule(database,classId,sessionNumber){
    if(!erpScheduleReader)return;
    const plan=(await database.query('SELECT session_dates FROM learning.class_journey_plan WHERE erp_course_class_id=$1::bigint',[classId])).rows[0];
    const dates=typeof plan?.session_dates==='string'?JSON.parse(plan.session_dates):plan?.session_dates||[];
    const confirmed=dates.find(s=>Number(s.sessionNumber)===sessionNumber);
    if(!confirmed?.erpSessionId)throw fail('ERP_SESSION_NOT_CONFIRMED','Xác nhận mốc ERP trong kế hoạch lớp trước khi giao bài.');
    let schedule;
    try{schedule=decorateSchedule(String(classId),await erpScheduleReader(String(classId),{fresh:true}));}
    catch{throw fail('ERP_SCHEDULE_UNAVAILABLE','Chưa đọc được lịch ERP; bản xuất bản vẫn được giữ.',503);}
    const baseline=(await database.query('SELECT erp_snapshot FROM learning.journey_plan_change WHERE class_id=$1::bigint ORDER BY id DESC LIMIT 1',[classId])).rows[0]?.erp_snapshot;
    if(!matchesConfirmedScheduleSlot(confirmed,schedule,baseline))
      throw fail('ERP_SESSION_REVIEW_REQUIRED','Lịch ERP đã đổi; đối chiếu kế hoạch trước khi giao bài.');
  }
  async function checkPortalTarget(database,{classId,sessionNumber,portalTarget}){
    let schedule;
    const portalFirst=await portalFirstForClass(classId);
    try{schedule=assignmentPortalSchedule(classId,await portalAssignmentReader(classId,{fresh:true,allowEmpty:true}),{portalFirst});}
    catch{throw fail('ERP_SCHEDULE_UNAVAILABLE','Chưa đọc được lịch Portal. Hãy thử lại.',503);}
    const selected=portalAssignmentTargets(schedule).find(row=>row.erpSessionNumber===sessionNumber);
    if(selected?.erpSessionId!==portalTarget.id||selected.startsAt!==portalTarget.startsAt)
      throw fail('ERP_SESSION_REVIEW_REQUIRED','Buổi trên Portal đã đổi. Hãy chọn lại buổi.');
    const booked=(await database.query(occupiedPortalTargetsSql,[classId])).rows;
    if(isPortalAssignmentOccupied(booked,selected,portalFirst))
      throw fail('ASSIGNMENT_SESSION_CONFLICT','Buổi này đã có phiếu. Hãy chọn buổi khác.');
    let storage=sessionNumber;
    if(portalFirst) {
      const bindings=await readPortalCommentBindings(database,classId);
      const held=bindings.find(row=>row.portal_session_id===selected.erpSessionId);
      if(held && booked.some(row=>Number(row.session_number)===Number(held.session_number)))
        throw fail('ASSIGNMENT_SESSION_CONFLICT','Số lưu của buổi đã nối với phiếu khác. Hãy đối chiếu trước khi giao.');
      storage=held ? Number(held.session_number)
        :portalAssignmentStorageNumber(selected,[
          ...(await database.query(reservedPortalStorageNumbersSql,[classId])).rows,...bindings
        ]);
    }
    if(storage===null)throw fail('PORTAL_SESSION_STORAGE_EXHAUSTED','Chưa có vị trí lưu an toàn cho buổi Portal này.');
    return {storage,attendanceFingerprint:schedule.attendanceFingerprint};
  }
  async function publication(database,id,reviewer){
    const row=(await database.query(`SELECT publication.*,version.public_definition,grading.private_definition,
      (to_jsonb(draft)->>'draft_scope'='izone') AS shared_course_draft,
      COALESCE(draft.approved_by_email,version.approved_by_email) AS approved_by_email,
      COALESCE(draft.owner_email,version.created_by_email) AS draft_owner_email,
      draft.content_hash AS draft_hash,draft.public_definition AS draft_definition,draft.private_definition AS draft_key,
      draft.revision AS draft_revision,draft.status AS draft_status,draft.approved_revision AS draft_approved_revision,
      draft.approved_hash AS draft_approval_hash,version.public_definition AS published_definition,
      version.definition_hash,grading.private_definition AS published_key,grading.content_hash AS published_key_hash
      FROM learning.form_publication publication LEFT JOIN learning.form_draft draft ON draft.id=publication.source_draft_id
      JOIN learning.form_version version ON version.id=publication.form_version_id
      JOIN learning.form_grading_key grading ON grading.form_version_id=version.id WHERE publication.id=$1::uuid
      AND ${accessSql('$2','$3')}`,[id,reviewer.email,reviewer.canAccessAllClasses===true])).rows[0];
    if(!row)throw fail('PUBLICATION_NOT_FOUND','Không tìm thấy bản xuất bản trong kho bạn được dùng.',404);
    const snapshotHash=sha256(stableStringify({definition:row.public_definition,gradingKey:row.private_definition}));
    if(sha256(stableStringify(row.published_definition))!==row.definition_hash
      ||row.definition_hash!==sha256(stableStringify(row.public_definition))
      ||sha256(stableStringify(row.published_key))!==row.published_key_hash
      ||row.published_key_hash!==sha256(stableStringify(row.private_definition))
      ||(row.content_hash!==snapshotHash&&!legacyNormalizedDraftMatches(row,snapshotHash))
      ||row.source_draft_id&&row.draft_hash!==row.content_hash)
      throw fail('PUBLICATION_CONTENT_MISMATCH','Nội dung hoặc đáp án của phiên bản xuất bản chưa khớp; đã dừng giao.',500);
    if((row.source_draft_id||hasScore(row.public_definition))&&(!row.approved_by_email
      ||!await authority(database,row.approved_by_email,row.public_definition,row.draft_owner_email,row.shared_course_draft)))
      throw fail('DRAFT_APPROVAL_REVOKED','Quyền duyệt đã thay đổi; chưa thể giao bản này.',403);
    if(row.shared_course_draft)await assertCatalogSource(database,row.source_draft_id,row.draft_owner_email,'izone');
    return row;
  }
  async function readDelivery(database,delivery,displayNumber=Number(delivery.session_number)){
    const row=(await database.query(`SELECT assignment.id::text AS assignment_id,assignment.form_version_id::text,
      assignment.public_token::text,assignment.erp_course_class_id::text,assignment.session_number,
      (SELECT count(*)::integer FROM learning.form_assignment_roster WHERE assignment_id=assignment.id) AS roster_count,
      (SELECT count(*)::integer FROM learning.assignment_block_release WHERE assignment_id=assignment.id) AS block_count
      FROM learning.form_assignment assignment WHERE assignment.id=$1::uuid`,[delivery.assignment_id])).rows[0];
    if(!row||String(row.erp_course_class_id)!==String(delivery.erp_course_class_id)
      ||Number(row.session_number)!==Number(delivery.session_number)||row.roster_count<1)
      throw fail('DELIVERY_READBACK_MISMATCH','Chưa xác nhận được đúng lớp, buổi và danh sách vừa giao.',500);
    return {assignmentId:row.assignment_id,formVersionId:row.form_version_id,publicToken:row.public_token,
      classId:String(row.erp_course_class_id),sessionNumber:displayNumber,
      ...(displayNumber!==Number(row.session_number)?{storageSessionNumber:Number(row.session_number)}:{}),
      rosterCount:row.roster_count,blockCount:row.block_count};
  }
  async function deliverVersion(database,{target,definition,classInfo,reviewer,assertAssignable,prepareVersion}){
    const confirmed=await assertAssignable?.(target.classId);
    await assertCourse(database,{erp_course_class_id:target.classId,public_definition:definition});
    let storage=target.sessionNumber,attendanceFingerprint;
    if(target.portalTarget) ({storage,attendanceFingerprint}=await checkPortalTarget(database,target));
    else{
      if(await portalFirstForClass(target.classId))
        throw fail('ERP_SCHEDULE_CHANGED','Hãy chọn lại mã buổi từ lịch Portal rồi giao bài.');
      await checkSchedule(database,target.classId,target.sessionNumber);
      const existing=await database.query(`SELECT id FROM learning.form_assignment WHERE erp_course_class_id=$1::bigint
        AND session_number=$2 AND status IN ('published','closed') LIMIT 1`,[target.classId,target.sessionNumber]);
      if(existing.rowCount)throw fail('ASSIGNMENT_SESSION_CONFLICT','Buổi này đã có phiếu; hãy thu hồi hoặc thay phiếu có giữ lịch sử.');
    }
    if(confirmed?.sources||readIntradayRosterClassIds().has(String(target.classId)))await lockPortalRosterClass(database,target.classId);
    const current=await readCourseCurrentRoster(database,target.classId,confirmed?.sources);
    if((confirmed?.sources&&(!target.rosterRevision||confirmed.revision!==current.rosterRevision))||
       (current.intraday&&target.rosterRevision&&target.rosterRevision!==current.rosterRevision))
      throw fail('DRAFT_ROSTER_CHANGED','Danh sách học viên vừa đổi. Hãy đọc lại và xác nhận trước khi giao.');
    if(!current.rowCount||!rosterIsVerified(current))throw fail('DRAFT_ROSTER_UNVERIFIED','Đọc lại danh sách ERP trước khi giao bài.');
    const refs=new Set(current.rows.map(s=>s.student_ref)),roster=current.portalSource?current.rows
      :(await database.query(fetchLearningRosterForClassSql,[target.classId])).rows.filter(s=>refs.has(s.student_ref));
    if(roster.length!==refs.size)throw fail('DRAFT_ROSTER_CHANGED','Danh sách học viên cần được đối chiếu lại.');
    const clock=(await database.query("SELECT clock_timestamp() AS stamp")).rows[0].stamp;
    const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Ho_Chi_Minh"}).format(clock);
    const past=target.portalTarget?.startsAt?.slice(0,10)<today;
    let window,makeupEvidence;
    if(past||target.makeupReason){
      if(!past||!target.makeupReason||!deliveryStage().makeup||!confirmed?.verifySession)
        throw fail("MAKEUP_NOT_ALLOWED","Hãy chọn Giao bù buổi trước và ghi lý do cho buổi đủ điều kiện.");
      window=makeupWindow(target.portalTarget.startsAt,clock.getTime());
      if(!window)throw fail("MAKEUP_EXPIRED","Đã hết 72 giờ giao bù tính từ khi buổi học bắt đầu.");
      try{makeupEvidence=await verifyMakeupRecipients(database,target,roster.map(row=>String(row.student_id)),confirmed);}
      catch{throw fail("MAKEUP_ROSTER_UNVERIFIED","Chưa xác minh đủ người nhận của buổi gốc. Hãy đối chiếu trên Portal.");}
    }
    await prepareVersion?.(storage);
    const assignment=(await database.query(window?insertMakeupSql:insertLearningAssignmentSql,[definition.formVersionId,definition.courseCode||null,
      target.classId,classInfo.class_name,storage,definition.title,window?.opensAt??null,window?.closesAt??null,reviewer.email,...(window?[target.makeupReason,makeupEvidence]:[])])).rows[0];
    if(target.portalTarget)await database.query(`INSERT INTO learning.form_assignment_portal_target
      (assignment_id,portal_session_id,starts_at,attendance_fingerprint) VALUES($1::uuid,$2::bigint,$3,$4)`,
      [assignment.assignment_id,target.portalTarget.id,target.portalTarget.startsAt,attendanceFingerprint]);
    for(const student of roster) await database.query(insertLearningAssignmentRosterSql,[assignment.assignment_id,student.student_ref,student.student_id,student.student_name,student.display_discriminator]);
    const first=Math.min(...definition.blocks.map(block=>block.checkpoint));
    for(const block of definition.blocks)await database.query(insertLearningAssignmentBlockReleaseSql,[assignment.assignment_id,block.blockId,block.checkpoint,block.checkpoint===first?'open':'locked',reviewer.email]);
    const result=await readDelivery(database,{...assignment,erp_course_class_id:target.classId,session_number:storage},target.sessionNumber);
    if(result.formVersionId!==definition.formVersionId||result.blockCount!==definition.blocks.length)
      throw fail('DELIVERY_READBACK_MISMATCH','Phiên bản hoặc các phần vừa giao chưa khớp.',500);
    return result;
  }
  async function lockClass(database,classId){
    await database.query('INSERT INTO learning.form_draft_class_lock VALUES($1::bigint) ON CONFLICT DO NOTHING',[classId]);
    await database.query('SELECT erp_course_class_id FROM learning.form_draft_class_lock WHERE erp_course_class_id=$1::bigint FOR UPDATE',[classId]);
  }
  async function deliverTargets(targets,deliver){
    const unique=new Set(targets.map(t=>String(t.classId)+':'+t.sessionNumber));
    if(unique.size!==targets.length)throw fail('DELIVERY_DUPLICATE_TARGET','Không chọn trùng một lớp và buổi.',400);
    const results=[];
    for(const target of targets){
      try{results.push({...target,ok:true,delivery:await deliver(target)});}
      catch(error){
        const known=error instanceof FormAuthoringError||['CLASS_STATUS_UNAVAILABLE','CLASS_NOT_ONGOING'].includes(error.code);
        const answerIssues=known&&['DRAFT_ANSWER_REQUIRED','DRAFT_IMPORT_REVIEW_REQUIRED'].includes(error.code)?error.issues:null;
        results.push({...target,ok:false,error:known?error.code:'DELIVERY_FAILED',
          message:known?error.message:'Chưa giao được đích này. Thử lại sẽ đối chiếu mã thao tác cũ.',status:known?error.httpStatus:500,
          ...(answerIssues?.length?{issues:answerIssues}:{})});
      }
    }
    return {status:results.every(r=>r.ok)?'success':results.some(r=>r.ok)?'partial':'failure',results};
  }
  return {
    async checkAiReview({id,kind,reviewer}){
      const source=kind==='draft'?await owned(pool,id,reviewer):await publication(pool,id,reviewer);
      return aiReview(pool,source,reviewer,{check:true});
    },
    async assignOwnedDraft({id,confirmedHash,expectedRevision,expectedHash,confirmedAnswers,targets,operationId,reviewer,assertAssignable}){
      if(confirmedAnswers!==true)throw fail('DELIVERY_ANSWERS_UNCONFIRMED','Hãy kiểm và xác nhận đáp án trước khi giao.',400);
      await owned(pool,id,reviewer);
      return deliverTargets(targets,target=>withTransaction(pool,async database=>{
        const draft=await owned(database,id,reviewer,{lock:true});
        if(draft.draft_scope==='izone')throw fail('DRAFT_SCOPE_MISMATCH','Bài Kho chung phải được duyệt và xuất bản trước khi giao.');
        const classInfo=await authorizeClass(database,target.classId,reviewer);
        await lockClass(database,target.classId);
        const operation=targetOperation(operationId,target.classId,target.sessionNumber);
        const prior=(await database.query(`SELECT delivery.*,assignment.id AS assignment_id
          FROM learning.class_draft_delivery delivery JOIN learning.form_assignment assignment
            ON assignment.form_version_id=delivery.form_version_id
          WHERE delivery.operation_id=$1::uuid`,[operation])).rows[0];
        if(prior){
          if(prior.draft_id!==id||prior.owner_email.toLowerCase()!==reviewer.email.toLowerCase()
            ||prior.draft_revision!==expectedRevision||prior.draft_hash!==expectedHash
            ||String(prior.portal_session_id)!==target.portalTarget.id||prior.starts_at!==target.portalTarget.startsAt)
            throw fail('DELIVERY_OPERATION_CONFLICT','Mã thao tác đã được dùng cho bản khác hoặc mốc Portal khác.');
          return {...await readDelivery(database,prior,target.sessionNumber),replayed:true};
        }
        if(draft.revision!==expectedRevision||draft.content_hash!==expectedHash)
          throw fail('DRAFT_STALE','Bài đã thay đổi. Mở lại Giao bài để kiểm đáp án bản mới.');
        const frozen=draft.draft_scope==='personal'&&(await database.query(
          'SELECT 1 FROM learning.form_publication WHERE source_draft_id=$1 OR form_version_id::text=$2 LIMIT 1',
          [draft.id,draft.public_definition.formVersionId])).rowCount;
        if(draft.status==='published'||frozen)throw fail('DRAFT_ALREADY_PUBLISHED','Bài đã xuất bản. Mở lại Giao bài để dùng bản đã xuất bản.');
        validateAuthoringPayload({definition:draft.public_definition,gradingKey:draft.private_definition,requireAnswers:true});
        await aiReview(database,draft,reviewer,{confirmedHash});
        const definition=structuredClone(draft.public_definition),gradingKey=structuredClone(draft.private_definition);
        if(sha256(stableStringify({definition,gradingKey}))!==draft.content_hash)
          throw fail('PUBLICATION_CONTENT_MISMATCH','Nội dung nháp chưa khớp bản đã xác nhận; đã dừng giao.',500);
        definition.formVersionId=gradingKey.formVersionId=crypto.randomUUID();
        const result=await deliverVersion(database,{target,definition,classInfo,reviewer,assertAssignable,prepareVersion:async storage=>{
          // The database approval trigger needs this scoped confirmation before publishing a scored version.
          await database.query(`INSERT INTO learning.class_draft_delivery
            (operation_id,draft_id,draft_revision,draft_hash,form_version_id,owner_email,erp_course_class_id,session_number,portal_session_id,starts_at)
            VALUES($1::uuid,$2::uuid,$3,$4,$5::uuid,$6,$7::bigint,$8,$9::bigint,$10)`,
            [operation,id,expectedRevision,expectedHash,definition.formVersionId,draft.owner_email,target.classId,
              storage,target.portalTarget.id,target.portalTarget.startsAt]);
          await storeVersion(database,definition,gradingKey,draft.owner_email,draft.owner_email);
        }});
        await database.query("INSERT INTO learning.form_assignment_origin(assignment_id,source_scope) VALUES($1::uuid,'personal')",[result.assignmentId]);
        return {...result,replayed:false};
      }));
    },
    async listPublications({reviewer}){
      const rows=(await pool.query(`SELECT publication.*,(SELECT draft.id FROM learning.form_draft draft
          WHERE draft.public_definition->>'formVersionId'=publication.form_version_id::text AND draft.content_hash=publication.content_hash
          AND lower(draft.owner_email)=lower($1) LIMIT 1) AS bound_draft_id
        FROM learning.form_publication publication WHERE ${accessSql('$1','$2')}
        ORDER BY created_at DESC,id LIMIT 200`,[reviewer.email,reviewer.canAccessAllClasses===true])).rows;
      return rows.map(publicationDto);
    },
    async publicationFromSource({source,id,operationId,reviewer}){
      return withTransaction(pool,async database=>{
        await lockCatalog(database);
        let row,definition,key,approver,owner,revision,sourceHash;
        if(source==='assignment'){
          const access=await database.query(authorizeLearningJourneyPlanAssignmentSql,[id,reviewer.email,reviewer.canAccessAllClasses]);
          if(access.rowCount!==1)throw fail('PUBLICATION_SOURCE_DENIED','Không được dùng phiếu ngoài phạm vi lớp.',403);
          row=(await database.query(`SELECT version.*,grading.private_definition,grading.content_hash AS grading_hash
            FROM learning.form_assignment assignment JOIN learning.form_version version ON version.id=assignment.form_version_id
            JOIN learning.form_grading_key grading ON grading.form_version_id=version.id
            WHERE assignment.id=$1::uuid AND version.status='published'`,[id])).rows[0];
          if(!row)throw fail('PUBLICATION_SOURCE_NOT_READY','Phiếu nguồn chưa có phiên bản được duyệt.');
          const checked=validatePublishedSource({definition:row.public_definition,gradingKey:row.private_definition});
          if(row.definition_hash!==sha256(stableStringify(checked.definition))||row.grading_hash!==sha256(stableStringify(checked.gradingKey)))
            throw fail('PUBLICATION_CONTENT_MISMATCH','Nội dung hoặc đáp án phiếu nguồn chưa khớp.',500);
          definition=checked.definition;key=checked.gradingKey;owner=row.created_by_email;approver=row.approved_by_email;revision=Number(row.version);sourceHash=checked.contentHash;
        }else if(source==='library'){
          row=(await database.query(`SELECT entry.*
            FROM learning.form_library_entry entry
            WHERE entry.id=$1::uuid AND (entry.sharing_scope='izone' OR lower(entry.owner_email)=lower($2))`,[id,reviewer.email])).rows[0];
          if(!row)throw fail('PUBLICATION_SOURCE_DENIED','Không tìm thấy bản chụp trong kho bạn được dùng.',403);
          if(sharedRevisionCatalog&&row.sharing_scope==='izone')assertSharedLibraryCurrent(id,await sharedLibraryItem(database,id));
          // Cùng thứ tự khóa draft → version như publishLibrary; đợi save đang chạy rồi đọc revision thật.
          // Không dùng hash đọc trước khóa để quyết định giữ ID và vô tình đóng băng nháp mới hơn.
          const currentDraft=(await database.query(`SELECT status AS draft_status,approved_by_email AS draft_approver,
            approved_hash AS draft_approval_hash,approved_revision AS draft_approved_revision,content_hash AS draft_current_hash
            FROM learning.form_draft WHERE id=$1::uuid FOR UPDATE`,[row.source_draft_id])).rows[0];
          Object.assign(row,currentDraft||{});
          const checked=validatePublishedSource({definition:row.public_definition,gradingKey:row.private_definition});
          await assertCatalogSource(database,row.source_draft_id,row.owner_email,row.sharing_scope);
          if(checked.contentHash!==row.content_hash)throw fail('LIBRARY_CONTENT_MISMATCH','Bản chụp trong kho chưa khớp nội dung.',500);
          const approved=row.approval_hash===row.content_hash&&row.approved_by_email
            ||row.draft_approval_hash===row.content_hash&&Number(row.draft_approved_revision)===Number(row.source_revision)&&['approved','published'].includes(row.draft_status);
          if(!approved&&!(row.sharing_scope==='izone'&&!hasScore(checked.definition)))
            throw fail('LIBRARY_APPROVAL_REQUIRED','Bản chụp cần được duyệt đúng phiên bản trước khi giao. Tạo bản riêng để gửi duyệt.');
          definition=checked.definition;key=checked.gradingKey;owner=row.owner_email;
          approver=row.approval_hash===row.content_hash?row.approved_by_email:row.draft_approval_hash===row.content_hash?row.draft_approver:null;
          revision=Number(row.source_revision);sourceHash=row.content_hash;
        }else throw fail('PUBLICATION_SOURCE_INVALID','Nguồn phiếu chưa hợp lệ.',400);
        if(hasScore(definition)&&(!approver||!await authority(database,approver,definition,owner)))
          throw fail('DRAFT_APPROVAL_REVOKED','Chưa xác minh được quyền duyệt của bản nguồn; cần duyệt lại.',403);
        await lockSource(database,source+':'+id);
        const sourceColumn=source==='assignment'?'source_assignment_id':'source_library_id';
        const previous=(await database.query(`SELECT * FROM learning.form_publication WHERE ${sourceColumn}=$1::uuid`,[id])).rows[0];
        if(previous){if(previous.source_content_hash!==sourceHash)throw fail('PUBLICATION_CONTENT_MISMATCH','Bản nguồn đã đổi sau lần xuất bản.');return {...publicationDto(previous),replayed:true};}
        await lockSource(database,'version:'+definition.formVersionId);
        const existingVersion=(await database.query(`SELECT version.public_definition,version.definition_hash,grading.private_definition,
          grading.content_hash AS grading_hash FROM learning.form_version version JOIN learning.form_grading_key grading ON grading.form_version_id=version.id WHERE version.id=$1::uuid`,[definition.formVersionId])).rows[0];
        if(existingVersion&&(existingVersion.definition_hash!==sha256(stableStringify(definition))||existingVersion.grading_hash!==sha256(stableStringify(key)))){
          if(source!=='library')throw fail('PUBLICATION_CONTENT_MISMATCH','Phiên bản nguồn đã đổi.',500);
          // Bản chụp cũ có thể dùng cùng ID nháp với revision mới: pin phiên bản riêng, giữ nguyên câu và key.
          definition=structuredClone(definition);key=structuredClone(key);definition.formVersionId=crypto.randomUUID();key.formVersionId=definition.formVersionId;
          await storeVersion(database,definition,key,owner,approver||owner);
        }else if(!existingVersion){
          if(source==='library'&&row.draft_current_hash&&row.draft_current_hash!==sourceHash){
            definition=structuredClone(definition);key=structuredClone(key);definition.formVersionId=crypto.randomUUID();key.formVersionId=definition.formVersionId;
          }
          await storeVersion(database,definition,key,owner,approver||owner);
        }
        const checked=validatePublishedSource({definition,gradingKey:key});
        const priorVersion=(await database.query('SELECT * FROM learning.form_publication WHERE form_version_id=$1::uuid',[definition.formVersionId])).rows[0];
        if(priorVersion)return {...publicationDto(priorVersion),replayed:true};
        const saved=(await database.query(`INSERT INTO learning.form_publication(operation_id,${sourceColumn},source_revision,source_content_hash,content_hash,form_version_id,owner_email)
          VALUES($1::uuid,$2::uuid,$3,$4,$5,$6::uuid,$7) RETURNING *`,[operationId,id,revision,sourceHash,checked.contentHash,definition.formVersionId,reviewer.email])).rows[0];
        await publication(database,saved.id,reviewer);return {...publicationDto(saved),replayed:false};
      });
    },
    async publishLibrary({id,expectedRevision,operationId,reviewer}){
      return withTransaction(pool,async database=>{
        const revision=await lockSharedLibraryDraft(database,id,sharedRevisionCatalog);
        const draft=await owned(database,id,reviewer,{lock:true});
        const shared=draft.draft_scope==='izone';
        async function publishedResult(row,replayed){
          if(!shared)return {...publicationDto(row),replayed};
          const entry=(await database.query(`SELECT id FROM learning.form_library_entry
            WHERE source_draft_id=$1 AND source_revision=$2 AND content_hash=$3 AND sharing_scope='izone'`,
          [id,draft.revision,draft.content_hash])).rows;
          if(entry.length!==1)throw fail('PUBLICATION_READBACK_MISMATCH','Chưa xác nhận được bài trong Kho chung.',500);
          return {...publicationDto(row),libraryEntryId:entry[0].id,courseCode:draft.public_definition.courseCode,replayed};
        }
        await lockSource(database,'version:'+draft.public_definition.formVersionId);
        if(Number(draft.revision)!==expectedRevision)throw fail('DRAFT_STALE','Nháp đã đổi; đọc lại trước khi xuất bản.');
        const prior=(await database.query('SELECT * FROM learning.form_publication WHERE source_draft_id=$1::uuid OR operation_id=$2::uuid',[id,operationId])).rows;
        if(prior.length){const row=prior[0];if(prior.length!==1||row.source_draft_id!==id||!shared&&row.operation_id!==operationId)
          throw fail('PUBLICATION_OPERATION_CONFLICT','Phiếu đã được xuất bản hoặc mã thao tác đã dùng.');
          return publishedResult(row,true);}
        if(revision){
          if(!sharedEditingEnabled)throw fail('SHARED_EDIT_UNAVAILABLE','Tạm dừng xuất bản bản sửa trong Kho chung.');
          assertSharedLibraryCurrent(revision.base_entry_id,revision.item);
          if(draft.public_definition.courseCode!==revision.item.course_code)throw fail('SHARED_COURSE_MISMATCH','Bản sửa phải giữ khóa của bài trong Kho chung.');
        }
        const existing=(await database.query('SELECT * FROM learning.form_publication WHERE form_version_id=$1::uuid',[draft.public_definition.formVersionId])).rows[0];
        if(existing){if(shared||existing.content_hash!==draft.content_hash)throw fail('PUBLICATION_CONTENT_MISMATCH','Mã phiên bản đã được dùng cho nội dung khác. Tạo bản riêng trước khi xuất bản.');
          return {...publicationDto({...existing,bound_draft_id:id}),replayed:true};}
        if(draft.status!=='approved'||draft.approved_hash!==draft.content_hash||draft.approved_revision!==draft.revision)
          throw fail('DRAFT_APPROVAL_REQUIRED','Cần duyệt đúng phiên bản trước khi xuất bản vào kho.');
        if(!await authority(database,draft.approved_by_email,draft.public_definition,draft.owner_email,shared))
          throw fail('DRAFT_APPROVAL_REVOKED','Quyền duyệt đã thay đổi; cần duyệt lại.',403);
        validateAuthoringPayload({definition:draft.public_definition,gradingKey:draft.private_definition,requireAnswers:true});
        // Kiểm hợp lệ không được âm thầm đổi bản đã duyệt. Snapshot và hash cùng dùng đúng nguồn.
        const definition=structuredClone(draft.public_definition),key=structuredClone(draft.private_definition);
        if(sha256(stableStringify({definition,gradingKey:key}))!==draft.content_hash)
          throw fail('PUBLICATION_CONTENT_MISMATCH','Nội dung nháp chưa khớp bản đã duyệt; đã dừng xuất bản.',500);
        const template=(await database.query(`INSERT INTO learning.form_template(title,kind,created_by_email) VALUES($1,$2,$3) RETURNING id`,
          [definition.title,definition.kind,draft.owner_email])).rows[0];
        await database.query(`INSERT INTO learning.form_version(id,template_id,version,public_definition,definition_hash,status,
          created_by_email,approved_by_email,published_at) VALUES($1::uuid,$2::uuid,1,$3::jsonb,$4,'published',$5,$6,now())`,
          [definition.formVersionId,template.id,JSON.stringify(definition),sha256(stableStringify(definition)),draft.owner_email,draft.approved_by_email]);
        await database.query(`INSERT INTO learning.form_grading_key(form_version_id,schema_version,grader_version,private_definition,content_hash)
          VALUES($1::uuid,'FormGradingKeyV1',$2,$3::jsonb,$4)`,[definition.formVersionId,key.graderVersion,JSON.stringify(key),sha256(stableStringify(key))]);
        const saved=(await database.query(`INSERT INTO learning.form_publication(operation_id,source_draft_id,source_revision,content_hash,form_version_id,owner_email)
          VALUES($1::uuid,$2::uuid,$3,$4,$5::uuid,$6) RETURNING *`,[operationId,id,draft.revision,draft.content_hash,definition.formVersionId,reviewer.email])).rows[0];
        const readback=(await database.query(`SELECT version.definition_hash,grading.content_hash FROM learning.form_version version
          JOIN learning.form_grading_key grading ON grading.form_version_id=version.id WHERE version.id=$1::uuid`,[saved.form_version_id])).rows[0];
        if(!readback||readback.definition_hash!==sha256(stableStringify(definition))||readback.content_hash!==sha256(stableStringify(key)))
          throw fail('PUBLICATION_READBACK_MISMATCH','Chưa xác nhận được phiên bản vừa xuất bản.',500);
        if(shared){
          const entry=(await database.query(`INSERT INTO learning.form_library_entry(operation_id,owner_email,sharing_scope,source_draft_id,source_revision,
          course_code,title,public_definition,private_definition,content_hash,approved_by_email,approval_hash,approved_at)
          VALUES($1,$2,'izone',$3,$4,$5,$6,$7,$8,$9,$10,$9,$11) RETURNING id`,
        [operationId,draft.owner_email,id,draft.revision,definition.courseCode,definition.title,
          JSON.stringify(definition),JSON.stringify(key),draft.content_hash,draft.approved_by_email,draft.approved_at])).rows[0];
          if(revision){
            await database.query('UPDATE learning.form_shared_library_revision SET published_entry_id=$2 WHERE draft_id=$1',[id,entry.id]);
            await database.query('UPDATE learning.form_shared_library_item SET current_entry_id=$2 WHERE id=$1',[revision.item_id,entry.id]);
          }
        }
        return publishedResult(saved,false);
      });
    },
    async assignPublication({id,confirmedHash,targets,operationId,reviewer,origin,assertAssignable}){
      // Kiểm quyền đọc nguồn trước vòng lặp; không trả nội dung private ra caller.
      try{await publication(pool,id,reviewer);}
      catch(error){
        if(!(error instanceof FormAuthoringError)||![403,404,409].includes(error.httpStatus))throw error;
        const operations=targets.map(target=>targetOperation(operationId,target.classId,target.sessionNumber));
        const own=await pool.query(`SELECT 1 FROM learning.form_delivery WHERE operation_id=ANY($1::uuid[])
          AND publication_id=$2::uuid AND lower(owner_email)=lower($3) LIMIT 1`,[operations,id,reviewer.email]);
        if(!own.rowCount)throw error;
      }
      return deliverTargets(targets,target=>withTransaction(pool,async database=>{
        await lockCatalog(database);
        const classInfo=await authorizeClass(database,target.classId,reviewer);
        await lockClass(database,target.classId);
        const operation=targetOperation(operationId,target.classId,target.sessionNumber);
        const prior=(await database.query('SELECT * FROM learning.form_delivery WHERE operation_id=$1::uuid',[operation])).rows[0];
        if(prior){
          if(prior.publication_id!==id||prior.owner_email.toLowerCase()!==reviewer.email.toLowerCase())
            throw fail('DELIVERY_OPERATION_CONFLICT','Mã thao tác đã được dùng cho bản khác.');
          if(origin){
            const recorded=(await database.query('SELECT source_scope,source_library_id FROM learning.form_assignment_origin WHERE assignment_id=$1',[prior.assignment_id])).rows[0];
            if(origin.source==='library'?(recorded?.source_library_id!==origin.id):(recorded?.source_scope!=='personal'||recorded?.source_library_id))
              throw fail('DELIVERY_OPERATION_CONFLICT','Mã thao tác đã được dùng cho một nguồn khác.');
          }
          if(target.portalTarget){
            const pinned=(await database.query('SELECT portal_session_id::text,starts_at FROM learning.form_assignment_portal_target WHERE assignment_id=$1::uuid',[prior.assignment_id])).rows[0];
            if(pinned?.portal_session_id!==target.portalTarget.id||pinned.starts_at!==target.portalTarget.startsAt)
              throw fail('DELIVERY_OPERATION_CONFLICT','Mã thao tác đã được dùng cho một mốc Portal khác.');
          }
          return {...await readDelivery(database,prior,target.sessionNumber),replayed:true};
        }
        const source=await publication(database,id,reviewer);
        await aiReview(database,source,reviewer,{confirmedHash});
        assertSelectionRelease(source.public_definition,source.private_definition);
        const selectedOrigin=origin?await assignmentOrigin(database,source,origin,reviewer):null;
        if(sharedRevisionCatalog&&(!selectedOrigin||selectedOrigin.scope==='izone'))
          await assertSharedPublicationCurrent(database,source,selectedOrigin);
        const result=await deliverVersion(database,{target,definition:source.public_definition,classInfo,reviewer,assertAssignable});
        await database.query(`INSERT INTO learning.form_delivery(operation_id,publication_id,owner_email,erp_course_class_id,session_number,assignment_id)
          VALUES($1::uuid,$2::uuid,$3,$4::bigint,$5,$6::uuid)`,[operation,id,reviewer.email,target.classId,
          result.storageSessionNumber??result.sessionNumber,result.assignmentId]);
        if(selectedOrigin)await database.query('INSERT INTO learning.form_assignment_origin(assignment_id,source_scope,source_library_id) VALUES($1::uuid,$2,$3::uuid)',[result.assignmentId,selectedOrigin.scope,selectedOrigin.libraryId]);
        return {...result,replayed:false};
      }));
    }
  };
}

const insertMakeupSql=`INSERT INTO learning.form_assignment (
  form_version_id,course_code,erp_course_class_id,class_name_snapshot,session_number,title,status,
  opens_at,closes_at,created_by_email,makeup_reason,makeup_evidence)
  VALUES ($1::uuid,$2,$3::bigint,$4,$5,$6,'published',$7::timestamptz,$8::timestamptz,$9,$10,$11)
  RETURNING id::text AS assignment_id,public_token::text AS public_token`;
