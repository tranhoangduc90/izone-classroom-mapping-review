import {speakingText} from './learning-speaking-results.js';
import crypto from 'node:crypto';
import {withTransaction} from './db.js';
import {authorizeLearningJourneyPlanClassSql} from './learning-sql.js';
import {readCourseCurrentRoster} from './learning-course-overview.js';

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const object = value => typeof value === 'string' ? JSON.parse(value) : value;
export function commentView(row) {
  if (!row) return null;
  return {studentRef:row.student_ref,sessionNumber:Number(row.session_number),
    noteText:row.note_text,visibility:row.visibility,revision:Number(row.revision),
    ...publicSpeaking(row),
    authorDisplayName:row.author_display_name,updatedAt:row.updated_at || row.occurred_at};
}
// All journey, dashboard and student responses use the public allowlist.
// Only authorized editor, write receipt and revision endpoints include review.
function publicSpeaking(row){
  const data=row?.speaking_feedback;
  return data?{speaking:{strengths:data.strengths,improvements:data.improvements}}:{};
}
function privateReview(row){
  const review=row?.speaking_feedback?.review;
  return review?{review}:{};
}
function teacherCommentView(row){
  return row?{...commentView(row),...privateReview(row)}:null;
}
function draftView(row) {
  return row ? {studentRef:row.student_ref,sessionNumber:Number(row.session_number),
    noteText:row.note_text,revision:Number(row.revision),baseCommentRevision:Number(row.base_comment_revision),
    ...publicSpeaking(row),...privateReview(row),updatedAt:row.updated_at} : null;
}

// Mã hóa link để GV lấy lại đúng link trên máy khác; khóa chỉ có trong cấu hình server.
export function createProgressLinkCipher({keys={},activeVersion='v1'}={}) {
  const keyMap = new Map(Object.entries(keys).map(([version,value])=>[version,Buffer.from(value,'base64')]));
  if (!keyMap.has(activeVersion) || [...keyMap.values()].some(key=>key.length!==32)) {
    throw new Error('Khóa mã hóa Hành trình phải là 32 byte, có phiên bản hiện hành.');
  }
  const aad = row => Buffer.from(`${row.id}:${row.erp_course_class_id}:${row.student_ref}`);
  return {
    encrypt(token,row) {
      const iv=crypto.randomBytes(12), cipher=crypto.createCipheriv('aes-256-gcm',keyMap.get(activeVersion),iv);
      cipher.setAAD(aad(row));
      const data=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
      return {ciphertext:Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64'),version:activeVersion};
    },
    decrypt(row) {
      const key=keyMap.get(row.token_key_version);
      if (!key) throw new Error('Không tìm thấy phiên bản khóa của link.');
      const raw=Buffer.from(row.token_ciphertext,'base64');
      const decipher=crypto.createDecipheriv('aes-256-gcm',key,raw.subarray(0,12));
      decipher.setAAD(aad(row));decipher.setAuthTag(raw.subarray(12,28));
      const token=Buffer.concat([decipher.update(raw.subarray(28)),decipher.final()]).toString('utf8');
      if(hash(token)!==row.token_hash) throw new Error('Link giải mã không khớp.');
      return token;
    }
  };
}

export function createJourneyCommentService({pool,ErrorType,cipher,
  commentPortalSessionForClass=()=>false,validatePortalSession,resultsForClass=()=>({}),results,logger}) {
  const fail=(code,message,status=409)=>{throw new ErrorType(code,message,status);};
  async function authorize(database,input) {
    const result=await database.query(authorizeLearningJourneyPlanClassSql,
      [input.classId,input.reviewer.email,input.reviewer.canAccessAllClasses]);
    if(result.rowCount!==1) fail('CLASS_ACCESS_DENIED','Lớp không thuộc phạm vi được cấp quyền.',403);
    const roster=await readCourseCurrentRoster(database,input.classId);
    let person=roster.rows.find(row=>row.student_ref===input.studentRef);
    if(!person) {
      const historic=await database.query(`SELECT roster.student_ref::text,roster.student_name_snapshot AS student_name
        FROM learning.form_assignment_roster AS roster JOIN learning.form_assignment AS assignment ON assignment.id=roster.assignment_id
        WHERE assignment.erp_course_class_id=$1::bigint AND roster.student_ref=$2::uuid
        ORDER BY assignment.session_number DESC,assignment.created_at DESC LIMIT 1`,[input.classId,input.studentRef]);
      person=historic.rows[0];
    }
    if(!person) fail('JOURNEY_STUDENT_NOT_FOUND','Không tìm thấy học viên trong lớp hoặc lịch sử lớp.',404);
    return {...result.rows[0],...person};
  }
  async function validateSession(database,input,options) {
    if(await commentPortalSessionForClass(input.classId)) {
      await validatePortalSession(database,input,options);
      return;
    }
    // A tab opened before rollback must not use the legacy numeric validation
    // to write into a Portal-bound lesson. Existing records remain readable.
    if(input.portalSessionId && validatePortalSession) {
      if(options?.reserve)
        fail('COMMENT_PORTAL_SESSION_DISABLED','Nhận xét theo lịch Portal đang tạm dừng. Nội dung đang gõ vẫn được giữ.',503);
      await validatePortalSession(database,input,{historical:true});
      return;
    }
    // Khóa kế hoạch trong lần lưu: thay đổi số buổi phải chờ nhận xét commit/rollback.
    const plan=await database.query(`SELECT total_sessions FROM learning.class_journey_plan
      WHERE erp_course_class_id=$1::bigint FOR SHARE`,[input.classId]);
    if(!plan.rowCount || input.sessionNumber>Number(plan.rows[0].total_sessions))
      fail('COMMENT_SESSION_NOT_CONFIRMED','Buổi nhận xét phải nằm trong kế hoạch lớp đã xác nhận.');
  }
  async function lock(database,key) {
    await database.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[key]);
  }
  function requestHash(input,action) {
    const fields=[action,String(input.classId),input.studentRef,input.sessionNumber??null,
      input.expectedRevision??null,input.expectedAccessId??null,input.noteText??null,input.reviewer.email];
    // Không đổi hash của thao tác cũ đã được ghi trước lần nâng cấp này.
    if(input.expectedDraftRevision!==undefined)fields.push(input.expectedDraftRevision);
    if(input.assignmentId!==undefined||input.portalSessionId!==undefined)
      fields.push([input.assignmentId??null,input.portalSessionId??null]);
    if(input.speaking){
      const {strengths,improvements,review}=input.speaking;
      fields.push(['speaking-v1',strengths,improvements,review
        ?[review.sessionNumber,review.revision,review.digest,review.fixed]:null]);
    }
    return hash(JSON.stringify(fields));
  }
  const draftKey=input=>[String(input.reviewer.email).trim().toLowerCase(),input.classId,input.studentRef,input.sessionNumber];
  async function readDraft(db,input) {
    return (await db.query(`SELECT * FROM learning.teacher_session_comment_draft WHERE teacher_email=$1
      AND erp_course_class_id=$2::bigint AND student_ref=$3::uuid AND session_number=$4`,draftKey(input))).rows[0];
  }
  async function readPublished(db,input) {
    return (await db.query(`SELECT * FROM learning.student_session_comment WHERE erp_course_class_id=$1::bigint
      AND student_ref=$2::uuid AND session_number=$3`,[input.classId,input.studentRef,input.sessionNumber])).rows[0];
  }
  function commentText(value) {
    const text=String(value??'').trim();
    if(!text || [...text].length>1000 || text.includes('\0'))
      fail('INVALID_SESSION_COMMENT','Nhận xét cần từ 1 đến 1.000 ký tự.',400);
    return text;
  }
  function ensureCompatible(input,published,draft){
    if(!input.speaking&&(published?.speaking_feedback||draft?.speaking_feedback))
      fail('COMMENT_RELOAD_REQUIRED','Nhận xét đã có hai phần. Hãy giữ nội dung đang gõ và tải lại trang để sửa.');
  }
  async function prepareSpeaking(db,input){
    if(!input.speaking)return null;
    if(!(await resultsForClass(String(input.classId))).speaking)
      fail('SPEAKING_DISABLED','Lớp tạm dừng lưu nhận xét hai phần. Nội dung đang gõ vẫn được giữ.',503);
    const {strengths,improvements,review}=input.speaking;
    if(typeof strengths!=='string'||typeof improvements!=='string'||strengths!==strengths.trim()||
        improvements!==improvements.trim()||input.noteText!==speakingText({strengths,improvements}))
      fail('INVALID_SESSION_COMMENT','Hai phần nhận xét chưa khớp với nội dung công bố.',400);
    if(!review)return {strengths,improvements};
    let previous;
    try{[previous]=await results.previous(db,input);}
    catch{fail('COMMENT_REVIEW_UNAVAILABLE','Chưa xác minh được góp ý cũ. Hãy tải lại phần đối chiếu.',503);}
    if(!previous?.quote||previous.sessionNumber!==review.sessionNumber||previous.revision!==review.revision||
      previous.digest!==review.digest)
      fail('COMMENT_REVIEW_STALE','Góp ý cũ đã thay đổi hoặc bị ẩn. Hãy xem lại trước khi xác nhận.');
    return {strengths,improvements,review:{sessionNumber:previous.sessionNumber,
      displaySessionNumber:previous.displaySessionNumber,revision:previous.revision,digest:previous.digest,
      source:previous.source,quote:previous.quote,fixed:review.fixed}};
  }
  function logWrite(input,action,replayed,revision){
    try{logger?.info?.(JSON.stringify({type:'progress_log_operation',operation:'session_comment_receipt',
      classId:input.classId,sessionNumber:input.sessionNumber,action,revision,replayed,
      serverOccurredAt:new Date().toISOString()}));}catch{/* The receipt is authoritative. */}
  }
  async function getPreviousSessionComments(input){
    await authorize(pool,input);
    await validateSession(pool,input);
    if(!(await resultsForClass(String(input.classId))).speaking)
      fail('SPEAKING_DISABLED','Lớp đang tạm dừng xem đối chiếu.',503);
    try{return await results.previous(pool,input,100);}
    catch{fail('COMMENT_REVIEW_UNAVAILABLE','Chưa tải được góp ý các buổi trước.',503);}
  }
  async function getSessionCommentEditor(input) {
    const editor=await withTransaction(pool,async db=>{
      await authorize(db,input);
      await lock(db,`speaking:${input.classId}:${input.studentRef}`);
      await lock(db,`comment:${input.classId}:${input.studentRef}:${input.sessionNumber}`);
      await validateSession(db,input);
      return {classId:String(input.classId),studentRef:input.studentRef,sessionNumber:input.sessionNumber,
        comment:teacherCommentView(await readPublished(db,input)),draft:draftView(await readDraft(db,input))};
    });
    if(!(await resultsForClass(String(input.classId))).speaking)return editor;
    try{
      const matches=await results.previous(pool,input,2);
      return {...editor,speakingEnabled:true,previous:matches[0]||null,hasMore:matches.length>1};
    }catch{return {...editor,speakingEnabled:true,previousUnavailable:true};}
  }
  // A read-only check, under the same locks as the writer. A newer revision or
  // coincidentally identical text is never proof that this operation ran.
  async function checkSessionCommentOperation(input) {
    const action = input.action==='delete' ? 'hide' : input.action==='send' ? 'save' : 'draft';
    const fingerprint=requestHash({...input,noteText:action==='hide'?null:commentText(input.noteText)},action);
    return withTransaction(pool,async db=>{
      await authorize(db,input);
      await lock(db,`speaking:${input.classId}:${input.studentRef}`);
      await lock(db,`comment:${input.classId}:${input.studentRef}:${input.sessionNumber}`);
      await lock(db,`comment-operation:${input.operationId}`);
      await validateSession(db,input,{historical:true});
      const result=await db.query(action==='draft'
        ? 'SELECT request_hash,revision FROM learning.teacher_session_comment_draft_operation WHERE operation_id=$1::uuid'
        : 'SELECT request_hash,revision FROM learning.student_session_comment_revision WHERE operation_id=$1::uuid',
        [input.operationId]);
      const row=result.rows[0];
      if(row && row.request_hash!==fingerprint) {
        fail('COMMENT_OPERATION_CONFLICT','Lượt này thuộc nội dung hoặc buổi khác. Hãy đối chiếu lịch sử.');
      }
      return {
        classId:String(input.classId),studentRef:input.studentRef,sessionNumber:input.sessionNumber,
        assignmentId:input.assignmentId,portalSessionId:input.portalSessionId,operationId:input.operationId,
        operationStatus:row?'accepted':'not_recorded',operationRevision:row?Number(row.revision):null,
        comment:teacherCommentView(await readPublished(db,input)),draft:draftView(await readDraft(db,input))
      };
    });
  }
  async function saveSessionCommentDraft(input) {
    input={...input,noteText:commentText(input.noteText)};
    const fingerprint=requestHash(input,'draft');
    return withTransaction(pool,async db=>{
      await authorize(db,input);
      await lock(db,`speaking:${input.classId}:${input.studentRef}`);
      await lock(db,`comment:${input.classId}:${input.studentRef}:${input.sessionNumber}`);
      await lock(db,`comment-operation:${input.operationId}`);
      const replay=(await db.query('SELECT * FROM learning.teacher_session_comment_draft_operation WHERE operation_id=$1::uuid',[input.operationId])).rows[0];
      if(replay){
        if(replay.request_hash!==fingerprint)fail('COMMENT_OPERATION_CONFLICT','Mã thao tác đã được dùng cho nội dung khác.');
        logWrite(input,'draft',true,replay.revision);
        return {...draftView(replay),replayed:true};
      }
      await validateSession(db,input,{fresh:true,reserve:true});
      const prior=await readDraft(db,input),published=await readPublished(db,input);
      if(Number(prior?.revision||0)!==input.expectedDraftRevision)
        fail('COMMENT_DRAFT_STALE','Nháp đã được cập nhật trên thiết bị khác. Giữ bản đang gõ và tải bản hiện hành trước khi lưu.');
      if(Number(published?.revision||0)!==input.expectedRevision)
        fail('COMMENT_STALE','Nhận xét đã gửi đã thay đổi. Giữ bản đang gõ và tải bản hiện hành trước khi lưu.');
      ensureCompatible(input,published,prior);
      const data=await prepareSpeaking(db,input);
      const key=draftKey(input);
      const row=(await db.query(`INSERT INTO learning.teacher_session_comment_draft
        (teacher_email,erp_course_class_id,student_ref,session_number,note_text,revision,base_comment_revision${data?',speaking_feedback':''})
        VALUES($1,$2::bigint,$3::uuid,$4,$5,$6,$7${data?',$8::jsonb':''})
        ON CONFLICT(teacher_email,erp_course_class_id,student_ref,session_number) DO UPDATE
        SET note_text=EXCLUDED.note_text,revision=EXCLUDED.revision,base_comment_revision=EXCLUDED.base_comment_revision,
          ${data?'speaking_feedback=EXCLUDED.speaking_feedback,':''}updated_at=now()
        RETURNING *`,[...key,input.noteText,Number(prior?.revision||0)+1,input.expectedRevision,...(data?[data]:[])])).rows[0];
      const result=(await db.query(`INSERT INTO learning.teacher_session_comment_draft_operation
        (operation_id,teacher_email,erp_course_class_id,student_ref,session_number,note_text,revision,base_comment_revision,request_hash${data?',speaking_feedback':''})
        VALUES($1::uuid,$2,$3::bigint,$4::uuid,$5,$6,$7,$8,$9${data?',$10::jsonb':''}) RETURNING *`,
        [input.operationId,...key,row.note_text,row.revision,row.base_comment_revision,fingerprint,...(data?[row.speaking_feedback]:[])])).rows[0];
      if(!result || result.request_hash!==fingerprint || Number(result.revision)!==Number(row.revision))
        fail('COMMENT_READBACK_FAILED','Chưa xác nhận được nháp vừa lưu.',500);
      logWrite(input,'draft',false,result.revision);
      return {...draftView(result),replayed:false};
    });
  }
  async function readComments(classId,studentRef=null,{visibleOnly=false}={}) {
    const result=await pool.query(`SELECT * FROM learning.student_session_comment WHERE erp_course_class_id=$1::bigint
      AND ($2::uuid IS NULL OR student_ref=$2::uuid) ${visibleOnly?"AND visibility='visible'":''}
      ORDER BY session_number`,[classId,studentRef]);
    return result.rows.map(commentView);
  }
  async function writeComment(input,hide=false) {
    const text=hide?'':commentText(input.noteText);
    input={...input,noteText:hide?null:text};
    const fingerprint=requestHash(input,hide?'hide':'save');
    return withTransaction(pool,async db=>{
      await authorize(db,input);
      await lock(db,`speaking:${input.classId}:${input.studentRef}`);
      await lock(db,`comment:${input.classId}:${input.studentRef}:${input.sessionNumber}`);
      await lock(db,`comment-operation:${input.operationId}`);
      const replay=await db.query('SELECT * FROM learning.student_session_comment_revision WHERE operation_id=$1::uuid',[input.operationId]);
      if(replay.rowCount) {
        if(replay.rows[0].request_hash!==fingerprint) fail('COMMENT_OPERATION_CONFLICT','Mã thao tác đã được dùng cho nội dung khác.');
        logWrite(input,hide?'hide':'save',true,replay.rows[0].revision);
        return {...teacherCommentView(replay.rows[0]),replayed:true,...(input.expectedDraftRevision!==undefined?
          {draftRevision:input.expectedDraftRevision?input.expectedDraftRevision+1:0}:{})};
      }
      await validateSession(db,input,hide?{historical:true}:{fresh:true,reserve:true});
      const key=[input.classId,input.studentRef,input.sessionNumber];
      const prior=(await db.query(`SELECT * FROM learning.student_session_comment WHERE erp_course_class_id=$1::bigint
        AND student_ref=$2::uuid AND session_number=$3`,key)).rows[0];
      if(Number(prior?.revision||0)!==input.expectedRevision) fail('COMMENT_STALE',
        'Nhận xét đã được cập nhật. Bản bạn đang gõ vẫn được giữ; tải bản hiện hành trước khi lưu.');
      if(hide && !prior) fail('COMMENT_NOT_FOUND','Chưa có nhận xét để ẩn.',404);
      // Chỉ route gửi mới đọc nháp; client cũ vẫn dùng hợp đồng đã phát hành.
      let draft;
      if(!hide && input.expectedDraftRevision!==undefined){
        draft=await readDraft(db,input);
        if(Number(draft?.revision||0)!==input.expectedDraftRevision)
          fail('COMMENT_DRAFT_STALE','Nháp đã được cập nhật trên thiết bị khác. Giữ nội dung đang gõ và tải bản hiện hành trước khi gửi.');
      }
      if(!hide)ensureCompatible(input,prior,draft);
      const data=hide?prior.speaking_feedback:await prepareSpeaking(db,input);
      const name=String(input.reviewer.displayName||'Giáo viên').trim();
      const displayName=name.includes('@')?'Giáo viên':name.slice(0,200);
      const row=(await db.query(`INSERT INTO learning.student_session_comment
        (erp_course_class_id,student_ref,session_number,note_text,visibility,revision,author_display_name,updated_by_email${data?',speaking_feedback':''})
        VALUES ($1::bigint,$2::uuid,$3,$4,$5,$6,$7,$8${data?',$9::jsonb':''})
        ON CONFLICT (erp_course_class_id,student_ref,session_number) DO UPDATE SET note_text=EXCLUDED.note_text,
          visibility=EXCLUDED.visibility,revision=EXCLUDED.revision,author_display_name=EXCLUDED.author_display_name,
          ${data?'speaking_feedback=EXCLUDED.speaking_feedback,':''}
          updated_by_email=EXCLUDED.updated_by_email,updated_at=now() RETURNING *`,
        [...key,hide?prior.note_text:text,hide?'hidden':'visible',Number(prior?.revision||0)+1,displayName,input.reviewer.email,...(data?[data]:[])])).rows[0];
      await db.query(`INSERT INTO learning.student_session_comment_revision
        (operation_id,erp_course_class_id,student_ref,session_number,revision,action,note_text,visibility,
          author_display_name,actor_email,request_hash${data?',speaking_feedback':''})
        VALUES ($1::uuid,$2::bigint,$3::uuid,$4,$5,$6,$7,$8,$9,$10,$11${data?',$12::jsonb':''})`,
        [input.operationId,...key,row.revision,hide?'hide':prior?'edit':'publish',row.note_text,row.visibility,
          row.author_display_name,input.reviewer.email,fingerprint,...(data?[row.speaking_feedback]:[])]);
      const readback=(await db.query('SELECT * FROM learning.student_session_comment_revision WHERE operation_id=$1::uuid',[input.operationId])).rows[0];
      if(!readback || readback.request_hash!==fingerprint || Number(readback.revision)!==Number(row.revision))
        fail('COMMENT_READBACK_FAILED','Chưa xác nhận được nhận xét vừa lưu.',500);
      if(draft)await db.query(`UPDATE learning.teacher_session_comment_draft
        SET note_text=NULL,${data?'speaking_feedback=NULL,':''}revision=revision+1,base_comment_revision=$5,updated_at=now()
        WHERE teacher_email=$1 AND erp_course_class_id=$2::bigint AND student_ref=$3::uuid AND session_number=$4`,
        [...draftKey(input),row.revision]);
      logWrite(input,hide?'hide':'save',false,row.revision);
      return {...teacherCommentView(readback),replayed:false,...(input.expectedDraftRevision!==undefined?
        {draftRevision:draft?Number(draft.revision)+1:0}:{})};
    });
  }
  async function progressLink(input,action='resolve') {
    const fingerprint=requestHash(input,action);
    return withTransaction(pool,async db=>{
      const person=await authorize(db,input);
      await lock(db,`progress-link:${input.classId}:${input.studentRef}`);
      await lock(db,`progress-link-operation:${input.operationId}`);
      const operation=(await db.query('SELECT * FROM learning.student_progress_link_operation WHERE operation_id=$1::uuid',[input.operationId])).rows[0];
      if(operation && operation.request_hash!==fingerprint) fail('PROGRESS_LINK_OPERATION_CONFLICT','Mã thao tác đã được dùng cho link khác.');
      const rows=(await db.query(`SELECT * FROM learning.student_progress_access WHERE erp_course_class_id=$1::bigint
        AND student_ref=$2::uuid ORDER BY created_at DESC,id DESC`,[input.classId,input.studentRef])).rows;
      let current=rows.find(row=>row.status==='active')||rows[0];
      if(operation) {
        if(!current || current.id!==operation.access_id || (action!=='revoke' && current.status!=='active'))
          fail('PROGRESS_LINK_STALE','Link đã thay đổi sau thao tác này. Hãy lấy trạng thái hiện hành.');
      } else if(action!=='resolve') {
        if((current?.id||null)!==input.expectedAccessId) fail('PROGRESS_LINK_STALE','Link đã được thay đổi bởi giáo viên khác. Hãy tải lại.');
        if(action==='revoke' && !current) fail('PROGRESS_LINK_NOT_FOUND','Chưa có link để thu hồi.',404);
        if(current) await db.query(`UPDATE learning.student_progress_access SET status='revoked',revoked_at=now(),updated_at=now()
          WHERE id=$1::uuid`,[current.id]);
        if(action==='revoke') current={...current,status:'revoked'};
        else current=null;
      }
      if(!current) {
        if(!cipher) fail('PROGRESS_LINK_KEY_UNAVAILABLE','Chưa có khóa lưu link Hành trình.',503);
        const token=crypto.randomBytes(32).toString('base64url');
        const row={id:crypto.randomUUID(),erp_course_class_id:String(input.classId),student_ref:input.studentRef};
        const sealed=cipher.encrypt(token,row);
        current=(await db.query(`INSERT INTO learning.student_progress_access
          (id,erp_course_class_id,student_ref,token_hash,token_ciphertext,token_key_version,status,expires_at,
            created_by_email,operation_key,idempotency_key)
          VALUES ($1::uuid,$2::bigint,$3::uuid,$4,$5,$6,'active',NULL,$7,$8,$9) RETURNING *`,
          [row.id,input.classId,input.studentRef,hash(token),sealed.ciphertext,sealed.version,input.reviewer.email,
            `progress-link:${input.operationId}`,`progress-link:${input.operationId}:write`])).rows[0];
      }
      if(!operation) await db.query(`INSERT INTO learning.student_progress_link_operation
        (operation_id,erp_course_class_id,student_ref,actor_email,request_hash,action,access_id)
        VALUES ($1::uuid,$2::bigint,$3::uuid,$4,$5,$6,$7::uuid)`,
        [input.operationId,input.classId,input.studentRef,input.reviewer.email,fingerprint,action,current.id]);
      const valid=current.status==='active' && (!current.expires_at || Date.parse(current.expires_at)>Date.now());
      let token=null;
      if(valid && current.token_ciphertext) {
        try {token=cipher.decrypt(current);} catch {fail('PROGRESS_LINK_KEY_UNAVAILABLE','Chưa đọc lại được link; không thay link cũ. Hãy kiểm tra khóa server.',503);}
      }
      return {accessId:current.id,classId:String(input.classId),className:person.class_name,studentRef:input.studentRef,
        studentName:person.student_name,status:!valid?current.status==='revoked'?'revoked':'expired':token?'active':'legacy',
        accessToken:token,expiresAt:current.expires_at||null,replayed:Boolean(operation)};
    });
  }
  return {
    readComments,
    getSessionCommentEditor,getPreviousSessionComments,
    checkSessionCommentOperation,
    saveSessionCommentDraft,
    saveSessionComment:input=>writeComment(input),
    sendSessionComment:input=>writeComment(input),
    deleteSessionComment:input=>writeComment(input,true),
    hideSessionComment:input=>writeComment(input,true),
    resolveStudentProgressLink:input=>progressLink(input),
    rotateStudentProgressLink:input=>progressLink(input,'rotate'),
    revokeStudentProgressLink:input=>progressLink(input,'revoke'),
    async getSessionCommentHistory(input) {
      await authorize(pool,input);
      await validateSession(pool,input,{historical:true});
      const rows=await pool.query(`SELECT * FROM learning.student_session_comment_revision WHERE erp_course_class_id=$1::bigint
        AND student_ref=$2::uuid AND session_number=$3 ORDER BY revision DESC`,[input.classId,input.studentRef,input.sessionNumber]);
      return rows.rows.map(row=>({...teacherCommentView(row),action:row.action}));
    },
    async studentCommentIdentity(input) {
      let result;
      if(input.attemptToken) result=await pool.query(`SELECT assignment.erp_course_class_id::text AS class_id,attempt.student_ref::text
        FROM learning.attempt JOIN learning.form_assignment AS assignment ON assignment.id=attempt.assignment_id
        WHERE attempt.attempt_token=$1::uuid`,[input.attemptToken]);
      else if(input.accessToken) result=await pool.query(`SELECT erp_course_class_id::text AS class_id,student_ref::text
        FROM learning.student_progress_access WHERE token_hash=$1 AND status='active' AND (expires_at IS NULL OR expires_at>now())`,[hash(input.accessToken)]);
      else if(input.identityConfirmed===true) result=await pool.query(`SELECT assignment.erp_course_class_id::text AS class_id,roster.student_ref::text
        FROM learning.form_assignment AS assignment JOIN learning.form_assignment_roster AS roster ON roster.assignment_id=assignment.id
        WHERE assignment.public_token=$1::uuid AND roster.student_ref=$2::uuid AND assignment.status IN ('published','closed')`,[input.publicToken,input.studentRef]);
      if(result?.rowCount!==1) fail('PROGRESS_LINK_INVALID','Không tìm thấy hành trình cho người học đã xác nhận.',404);
      return result.rows[0];
    },
    async getStudentSessionComments(input) {
      const identity=await this.studentCommentIdentity(input);
      return {classId:identity.class_id,studentRef:identity.student_ref,
        comments:await readComments(identity.class_id,identity.student_ref,{visibleOnly:true})};
    }
  };
}
