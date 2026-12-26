import {samePrefix} from './speaking-handoff.js';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { requireSpeakingOwner } from './speaking-selected-identity.js';
import { withTransaction } from './db.js';
import { parseSpeakingShareUrl, SpeakingHomeworkError } from './speaking-homework.js';
import { createPendingRoster } from './pending-roster.js';
import { hasChatbotCompletion } from './speaking-completion-policy.js';
import { enqueueSpeakingProgress as enqueueProgress,restoreSpeakingDocsProgress as readDocsProgress } from './speaking-progress-docs.js';
import {existingSpeakingDocsProgress,enqueueExistingSpeakingProgress} from './speaking-progress-docs.js';
import {
  saveConversationSnapshot,readConversationSnapshot,saveSpeakingReviewSnapshot,
  readSpeakingReviewSnapshot,purgeSpeakingReviewSnapshots,conversationSnapshot
} from './speaking-conversation-snapshot.js';
import { canRetrySpeakingCheck, speakingCheckView } from './speaking-check-retry.js';
import {applyDoctorPromptDelivery,readIndependentDoctorPromptDelivery} from './speaking-doctor-prompt-delivery.js';

const checkRevision='speaking-20261208-share-evidence-v1';
const hash = s => createHash('sha256').update(s).digest('hex');
const fail = (code,message,status=409) => { throw new SpeakingHomeworkError(code,message,status); };
const latestSql = `SELECT DISTINCT ON(kind,part) * FROM speaking_independent.link
  WHERE work_unit_id=$1 ORDER BY kind,part,revision DESC`;

// Đầu vào: danh tính đã đối soát và mẫu bài từ nguồn sở hữu, không cần bài giao.
// Lưu bài/biên nhận/hàng xử lý riêng; phần kiểm hội thoại tiếp tục dùng bộ kiểm Speaking.
// Lỗi trả mã rõ ràng, transaction giữ bài cũ khi không thể chốt bài mới.
export function createIndependentSpeaking({pool,accessSecret,source,documents,classroomCopyBoundary,classroomEntry,classroomTeacher,readShareForRevision,progressDocsEnabled=process.env.SPEAKING_PROGRESS_DOCS_ENABLED==='true'}) {
  const enqueueSpeakingProgress=progressDocsEnabled?enqueueProgress:enqueueExistingSpeakingProgress;
  const readSpeakingDocsProgress=progressDocsEnabled?readDocsProgress:existingSpeakingDocsProgress;
  if (String(accessSecret).length < 32) throw new Error('INDEPENDENT_ACCESS_SECRET_REQUIRED');
  const token = u => createHmac('sha256',accessSecret).update(`${u.id}:${u.identity_ref}`).digest('base64url');
  async function context(input) { return source.context(input); }
  // Chỉ gộp dữ liệu chọn lớp/tên còn đang đọc. Mở bài và thao tác với bài làm
  // tiếp tục gọi context trực tiếp để kiểm nguồn mới; không giữ quyền sang lượt sau.
  const readPendingLogin = createPendingRoster();
  const loginContext = input => readPendingLogin(
    JSON.stringify([input.assignmentCode,input.classCode||'',input.studentRef||'']),
    () => context({...input,...(!input.documentId?{webEntry:true}:{})}));
  async function unitContext(u) {
    if(u.context_key?.startsWith('classroom-copy:')) {
      if(!classroomEntry) fail('CLASSROOM_ENTRY_UNAVAILABLE','Chưa mở được phiên Speaking Classroom. Hãy thử lại.',503);
      return classroomEntry.context(u);
    }
    // Tên tự chọn chỉ thuộc hồ sơ Docs; chưa nhập lịch sử của hồ sơ đã duyệt.
    const selected=u.profile_kind==='document' && !u.course_id && u.student_ref;
    const c=await context({assignmentCode:u.assignment_code,...(u.student_ref?{
      classCode:u.class_code,...(selected?{}:{studentRef:u.student_ref}),...(u.profile_kind==='member'&&u.origin==='web'?{webEntry:true}:{})}:{})});
    if(selected && !c.selectionStudents?.some(s=>s.student_ref===u.student_ref))
      fail('STUDENT_NOT_ACTIVE','Học viên không còn trong danh sách đang học của lớp.',403);
    return c;
  }
  async function loginClasses({assignmentCode},includeStudents=false) {
    const c=await loginContext({assignmentCode});
    return Promise.all(c.classes.map(async s=>{
      const scoped=c.template.lesson<6||includeStudents
        ?await loginContext({assignmentCode,classCode:s.class_code}):null;
      const status=c.template.lesson<6 ? scoped.template.assignmentStatus||'open':'open';
      return {value:{classCode:s.class_code,classRef:String(s.class_id),ready:status==='open',assignmentStatus:status},
        students:scoped?.students||[]};
    }));
  }
  async function classes(input) { return (await loginClasses(input)).map(item=>item.value); }
  async function roster(input) {
    if(input.documentId) {
      await classroomCopyBoundary?.requireLegacyDocument(input.documentId);
      const old=await source.legacyOpen?.(input);if(old)return old;
      if(documents)return documents.open(input);
      fail('DOCUMENT_INTAKE_PENDING','Chưa đọc được bản Docs; bạn có thể mở link web trực tiếp.');
    }
    const c=await loginContext(input);
    return {...c.template,classCode:c.scope.class_code,students:c.students.map(s=>({student_ref:s.student_ref,name:s.name})),assignmentStatus:c.template.assignmentStatus||'open'};
  }
  async function resolveIdentity({assignmentCode,studentRef}) {
    // Đọc các lớp độc lập song song và dùng ngay danh sách đã đọc để kiểm UUID.
    // Vẫn kiểm hết các lớp: nhiều nơi cùng khớp phải trả ambiguous, không chọn bản đầu.
    const list=await loginClasses({assignmentCode},true);
    const matches=list.filter(c=>c.students.some(s=>s.student_ref===studentRef)).map(c=>c.value.classCode);
    return matches.length===1 ? {status:'unique',classCode:matches[0]} : {status:matches.length?'ambiguous':'missing'};
  }
  async function startSelected(input) {
    await classroomCopyBoundary?.requireLegacyDocument(input.documentId);
    if (input.selfMatchToken) {
      if (!input.documentId || !documents) fail('SELF_MATCH_UNAVAILABLE','Hãy mở đúng link Homework để xác nhận.');
      return documents.start(input);
    }
    // Một bài web đã mở phải tiếp tục là bài đó, kể cả Docs cũ đến sau.
    // Truy vấn chỉ đọc; chưa có bài web mới hỏi cầu nối lịch sử.
    let hasWeb=false;
    if(source.legacySession && !input.documentId) {
      const existing=await pool.query(`SELECT u.id FROM speaking_independent.work_unit u
        JOIN speaking_independent.profile p ON p.id=u.profile_id
        WHERE p.class_code=$1 AND p.student_ref=$2 AND u.assignment_code=$3
          AND u.context_key='web' AND u.revoked_at IS NULL`,
        [input.classCode,input.studentRef,input.assignmentCode]);
      if(existing.rows.length>1)fail('SOURCE_CONFLICT','Có nhiều bài cá nhân cùng mã; cần giảng viên kiểm tra.');
      hasWeb=existing.rows.length===1;
    }
    const old=hasWeb?null:await source.legacySession?.(input);
    if(old)return old;
    if(input.documentId && documents) return documents.start(input);
    if (input.documentId) fail('DOCUMENT_INTAKE_PENDING','Chưa đọc được nội dung Docs. Bạn vẫn có thể mở link web trực tiếp.');
    const c=await context({...input,webEntry:true});
    if (!c.member) fail('STUDENT_NOT_ACTIVE','Chọn đúng tên học viên trong lớp.',403);
    if(!hasWeb && c.template.assignmentStatus && c.template.assignmentStatus!=='open')
      fail(c.template.assignmentStatus==='closed'?'HOMEWORK_CLOSED':'HOMEWORK_DRAFT','Bài này chưa nhận lượt nộp mới.',403);
    return withTransaction(pool,async db=>{
      const key=`member:${c.scope.class_id}:${c.member.student_ref}`;
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[key]);
      const {rows:[p]}=await db.query(`INSERT INTO speaking_independent.profile
        (identity_ref,profile_key,kind,class_id,class_code,student_ref,student_name,course_id)
        VALUES($1,$2,'member',$3,$4,$1,$5,$6) ON CONFLICT(profile_key) DO UPDATE
        SET student_name=EXCLUDED.student_name,class_code=EXCLUDED.class_code RETURNING *`,
      [c.member.student_ref,key,c.scope.class_id,c.scope.class_code,c.member.name,c.scope.course_id]);
      const id=randomUUID();
      const accessToken=token({id,identity_ref:p.identity_ref});
      const bound=(await db.query(`SELECT u.* FROM speaking_independent.source_binding b
        JOIN speaking_independent.work_unit u ON u.id=b.work_unit_id
        WHERE b.student_ref=$1 AND b.assignment_code=$2 AND b.course_id=$3 AND b.status='linked'`,
      [c.member.student_ref,input.assignmentCode,c.scope.course_id])).rows;
      if(new Set(bound.map(u=>u.id)).size>1) fail('SOURCE_CONFLICT','Có nhiều bài cá nhân cùng mã; cần giảng viên kiểm tra.');
      const {rows:[u]}=bound.length ? {rows:[bound[0]]} : await db.query(`INSERT INTO speaking_independent.work_unit
        (id,profile_id,assignment_code,context_key,template,template_digest,origin,token_hash)
        VALUES($1,$2,$3,'web',$4,$5,'web',$6)
        ON CONFLICT(profile_id,assignment_code,context_key) DO UPDATE SET profile_id=EXCLUDED.profile_id RETURNING *`,
      [id,p.id,input.assignmentCode,JSON.stringify(c.template),c.template.digest,hash(accessToken)]);
      // Chỉ lấy dữ liệu cá nhân cũ khi khởi tạo; không ghi ngược vào Doctor của bài cũ.
      if (u.id===id) for (const r of c.recommendations) await db.query(`INSERT INTO speaking_independent.doctor_recommendation
        (profile_id,exercise_id,recommendation_count,practice_count,waiting,proposed_at,last_practiced_at)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,[p.id,r.exercise_id,r.recommendation_count,r.practice_count,r.waiting,r.proposed_at,r.last_practiced_at]);
      const actualProfile=(await db.query('SELECT identity_ref FROM speaking_independent.profile WHERE id=$1',[u.profile_id])).rows[0];
      return {accessToken:token({...u,identity_ref:actualProfile.identity_ref}),studentRef:p.identity_ref,
        classCode:p.class_code,documentId:u.document_id,workUnitId:u.id};
    });
  }
  async function grant(identity,db=pool,lock=false) {
    const classroomUnit=await classroomEntry?.sessionUnit(identity,db,lock);
    const u=classroomUnit || (await db.query(`SELECT u.*,p.identity_ref,p.kind AS profile_kind,p.class_id,p.class_code,p.student_ref,
      p.student_name,p.course_id FROM speaking_independent.work_unit u
      JOIN speaking_independent.profile p ON p.id=u.profile_id
      WHERE u.token_hash=$1 AND (p.identity_ref=$2 OR p.student_ref=$2) AND u.revoked_at IS NULL ${lock?'FOR UPDATE OF u':''}`,
    [hash(identity.accessToken),identity.studentRef])).rows[0];
    if (!u) fail('SESSION_INVALID','Phiên làm bài không còn hợp lệ. Hãy mở lại bài.',403);
    if (!classroomUnit && u.document_id) await requireSpeakingOwner(db,u.document_id,u.assignment_code);
    // Danh sách đã nhớ không cấp quyền: kiểm đăng ký hiện hành ở mỗi lượt.
    const currentContext=await unitContext(u);
    return classroomUnit ? {...u,currentContext} : u;
  }
  async function links(id,db=pool) { return (await db.query(latestSql,[id])).rows.map(l=>({...l,linkId:l.id})); }
  async function queue(db,u,kind,key,link=null) {
    await db.query(`INSERT INTO speaking_independent.job(work_unit_id,kind,dedupe_key,link_id)
      VALUES($1,$2,$3,$4) ON CONFLICT(dedupe_key) DO NOTHING`,[u,kind,key,link]);
  }
  async function open(identity) {
    const u=await grant(identity);
    const all=await links(u.id);
    const {rows:jobs}=await pool.query('SELECT kind,status,link_id,attempts,last_error FROM speaking_independent.job WHERE work_unit_id=$1',[u.id]);
    const {rows:[receipt]}=await pool.query('SELECT id,created_at FROM speaking_independent.receipt WHERE work_unit_id=$1',[u.id]);
    return {status:u.status,receipt:receipt||null,workUnitId:u.id,documentId:u.document_id,
      docsProgress:await readSpeakingDocsProgress(pool,'speaking_independent',u.id),
      links:all.filter(l=>l.kind==='main').map(l=>speakingCheckView({...l,check_status:l.status},jobs.find(j=>j.link_id===l.id&&j.kind==='check_main'),'check_status')),
      practiceLinks:all.filter(l=>l.kind==='practice').map(l=>({...speakingCheckView(l,jobs.find(j=>j.link_id===l.id&&j.kind==='check_practice')),analysis_status:jobs.find(j=>j.link_id===l.id&&j.kind==='analyze_practice')?.status||null})),
      processing:Object.fromEntries(jobs.filter(j=>!j.link_id).map(j=>[j.kind,{status:j.status}]))};
  }
  async function inspectPreviousLink(identity,{previousLinkId,kind,part,slot,exerciseId,share}) {
    if(!previousLinkId||!readShareForRevision)return null;
    const u=await grant(identity);
    const previous=(await links(u.id)).find(l=>l.id===previousLinkId
      && l.kind===kind && l.share_url===share.url && l.exercise_id===exerciseId
      && (kind==='main'?l.part===part:slot===null?l.slot>=3:l.slot===slot));
    if(!previous)fail('CHECK_REVISION_CHANGED','Phần bài đã có link mới. Hãy mở lại bài trước khi kiểm tra.');
    if(previous.check_code==='SHARE_CONTINUATION_INVALID' && share.url.includes(' ') && !previous.evidence.handoffVersion)return null;
    if(previous.status!=='rejected'||!previous.fingerprint||previous.evidence.checkerRevision!==checkRevision)return null;
    try {
      return conversationSnapshot(await readShareForRevision(share.url)).fingerprint;
    } catch {
      fail('SHARE_RECHECK_UNAVAILABLE','Chưa đọc được nội dung hiện tại. Kết quả đã kiểm vẫn được giữ.',422);
    }
  }
  async function request(identity,{part,slot=null,exerciseId=null,rawUrl,kind,previousLinkId}) {
    const share=parseSpeakingShareUrl(rawUrl);
    const observed=await inspectPreviousLink(identity,{previousLinkId,kind,part,slot,exerciseId,share});
    return withTransaction(pool,async db=>{
      const u=await grant(identity,db,true);
      if (kind==='practice' && u.assignment_code==='67-speaking-ta_vat_gioi_thieu_mieu_ta-clone')
        fail('PRACTICE_NOT_AVAILABLE','Lượt Homework này chỉ có các phần Speaking chính.',400);
      if (u.status==='submitted' && (kind==='main'||slot!==null)) fail('HOMEWORK_SUBMITTED','Bài đã nộp được giữ nguyên; bạn có thể chọn Luyện thêm.');
      let title=null,min=null;
      if (kind==='main') {
        const p=u.template.parts.find(p=>p.part_key===part);
        if (!p) fail('INVALID_PART','Phần bài chưa hợp lệ.',400);
        min=Number(p.min_questions);
      } else {
        const c=u.currentContext || await unitContext(u);
        const e=c.exercises.find(e=>e.id===exerciseId);
        if (!e) fail('EXERCISE_NOT_FOUND','Bài luyện chưa có trong danh mục.',404);
        title=e.title;
        if (slot===null) {
          if (u.status!=='submitted') fail('HOMEWORK_REQUIRED','Nộp Homework trước khi luyện thêm.');
          const existing=await links(u.id,db);
          const prior=existing.find(l=>l.kind==='practice'&&l.slot>=3&&l.share_id===share.shareId&&l.exercise_id===exerciseId);
          slot=prior?Number(prior.slot):Math.max(2,...existing.filter(l=>l.kind==='practice').map(l=>l.slot))+1;
        }
        part=`practice_${slot}`;
      }
      const all=await links(u.id,db);
      const old=all.find(l=>l.kind===kind&&l.part===part);
      if(previousLinkId && old?.id!==previousLinkId)
        fail('CHECK_REVISION_CHANGED','Phần bài đã có link mới. Hãy mở lại bài trước khi kiểm tra.');
      if(observed && old?.fingerprint===observed)return {id:old.id,status:old.status};
      if (old?.share_url===share.url && old.exercise_id===exerciseId && old.status!=='rejected') {
        const job=old.status==='accepted'?null:(await db.query('SELECT status,attempts FROM speaking_independent.job WHERE link_id=$1 AND kind=$2',[old.id,kind==='main'?'check_main':'check_practice'])).rows[0];
        if(!canRetrySpeakingCheck(old,job))return {id:old.id,status:old.status};
      }
      if (all.some(l=>l.part!==part && (l.share_id.split(",").some(id=>share.shareId.split(",").includes(id)) || (kind==='practice'&&l.kind==='practice'&&l.slot<=2&&slot<=2&&l.exercise_id===exerciseId))))
        fail('SAME_CONVERSATION','Mỗi phần cần một hội thoại riêng và hai bài bổ trợ khác nhau.');
      const linkOnly=kind==='main'&&min===0;
      const {rows:[l]}=await db.query(`INSERT INTO speaking_independent.link
        (work_unit_id,kind,part,slot,exercise_id,exercise_title,revision,share_url,share_id,status,fingerprint,question_count,checked_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,CASE WHEN $10='accepted' THEN now() END) RETURNING *`,
      [u.id,kind,part,slot,exerciseId,title,(old?.revision||0)+1,share.url,share.shareId,linkOnly?'accepted':'pending',linkOnly?hash(`link-only:${share.shareId}`):null,linkOnly?0:null]);
      if (!linkOnly) await queue(db,u.id,kind==='main'?'check_main':'check_practice',`check:${l.id}`,l.id);
      await enqueueSpeakingProgress(db,'speaking_independent',u.id);
      return {id:l.id,status:l.status};
    });
  }
  async function requestReviewRetry(identity) {
    return withTransaction(pool,async db=>{
      const u=await grant(identity,db,true);
      const link=(await links(u.id,db)).find(candidate=>candidate.id===identity.linkId);
      if(!link)fail('CHECK_REVISION_CHANGED','Phần bài đã có link mới. Hãy mở lại trước khi kiểm tra.');
      if(u.status==='submitted'&&(link.kind==='main'||link.slot<=2))
        fail('HOMEWORK_SUBMITTED','Bài đã nộp được giữ nguyên.');
      const prior=(await db.query(`SELECT 1 FROM speaking_independent.review_retry
        WHERE link_id=$1 AND request_id=$2`,[link.id,identity.requestId])).rows[0];
      if(prior)return {id:link.id,status:link.status};
      const job=(await db.query(`SELECT id,status,attempts,last_error FROM speaking_independent.job
        WHERE link_id=$1 AND kind=$2`,[link.id,link.kind==='main'?'check_main':'check_practice'])).rows[0];
      if(job?.status==='pending'||job?.status==='processing'||(job?.status==='failed'&&job.attempts<5)) {
        return {id:link.id,status:'pending'};
      }
      if(!job||!canRetrySpeakingCheck(link,job))
        fail('CHECK_RETRY_UNAVAILABLE','Phần này không chờ kiểm lại từ bản hội thoại đã lưu.');
      if(!await readSpeakingReviewSnapshot(db,link.id,link.fingerprint))
        fail('CHECK_REVIEW_SNAPSHOT_UNAVAILABLE','Bản hội thoại đã lưu không còn. Hãy cập nhật link Share để kiểm lại.');
      await db.query(`INSERT INTO speaking_independent.review_retry(link_id,request_id,previous_code)
        VALUES($1,$2,$3)`,[link.id,identity.requestId,job.last_error||link.check_code]);
      await db.query(`UPDATE speaking_independent.job SET status='pending',attempts=0,owner=NULL,lease_until=NULL,
        last_error=NULL,result=NULL,updated_at=now(),available_at=now() WHERE id=$1`,[job.id]);
      await db.query(`UPDATE speaking_independent.link SET status='pending',check_code=NULL WHERE id=$1`,[link.id]);
      await enqueueSpeakingProgress(db,'speaking_independent',u.id);
      return {id:link.id,status:'pending'};
    });
  }
  async function finish(identity) {
    return withTransaction(pool,async db=>{
      const u=await grant(identity,db,true);
      return finishLocked(db,u);
    });
  }

  // Both entry points hold the work unit lock before checking the latest revisions.
  async function finishLocked(db,u){
      if (u.status==='submitted') return (await db.query('SELECT id,created_at FROM speaking_independent.receipt WHERE work_unit_id=$1',[u.id])).rows[0];
      const all=await links(u.id,db);
      // Phần đã công nhận lại được tự nộp như các phần đạt khác.
      // Khóa work_unit và receipt duy nhất vẫn chống nộp lặp từ nhiều tab/retry.
      const main=u.template.parts.map(p=>all.find(l=>l.kind==='main'&&l.part===p.part_key));
      if (main.some(l=>!l||l.status!=='accepted')) fail('ALL_LINKS_REQUIRED','Cần xác nhận đủ các phần Speaking trước khi nộp.');
      const required=Array.from({length:u.template.requiredPracticeCount},(_,i)=>all.find(l=>l.kind==='practice'&&l.slot===i+1));
      if (required.some(l=>!l||l.status!=='accepted') || new Set(required.map(l=>l?.exercise_id)).size!==required.length)
        fail('PRACTICE_LINKS_REQUIRED','Cần xác nhận hai bài bổ trợ khác nhau.');
      const total=[...main,...required];
      if (new Set(total.map(l=>l.share_id)).size!==total.length || new Set(total.map(l=>l.fingerprint)).size!==total.length)
        fail('SAME_CONVERSATION','Mỗi phần cần hội thoại riêng.');
      try { for (const l of total) await db.query('SELECT speaking_independent.reserve_claim($1)',[l.id]); }
      catch(e) { if(e.code==='23505') fail('REUSED_CONVERSATION','Một hội thoại đã được nộp ở bài khác trong khóa. Hãy dùng hội thoại mới.'); throw e; }
      const {rows:[r]}=await db.query('INSERT INTO speaking_independent.receipt(work_unit_id) VALUES($1) RETURNING id,created_at',[u.id]);
      await db.query("UPDATE speaking_independent.work_unit SET status='submitted',submitted_at=now() WHERE id=$1",[u.id]);
      await queue(db,u.id,'analyze_homework',`doctor:${r.id}`);
      if (u.document_id) await queue(db,u.id,'write_doc',`doc:${r.id}:${u.document_id}`);
      await enqueueSpeakingProgress(db,'speaking_independent',u.id);
      return r;
  }

  async function finishRecheck(db,j) {
    const {rows}=await db.query(`SELECT u.*,p.identity_ref,p.kind AS profile_kind,p.class_id,p.class_code,
        p.student_ref,p.student_name,p.course_id,b.google_user_id
      FROM speaking_independent.work_unit u
      JOIN speaking_independent.profile p ON p.id=u.profile_id AND p.kind='document'
      JOIN speaking_independent.source_binding b ON b.work_unit_id=u.id AND b.student_ref=p.student_ref
        AND b.course_id=p.course_id AND b.document_id=u.document_id AND b.assignment_code=u.assignment_code
      JOIN speaking_independent.source_assignment a ON a.course_id=b.course_id AND a.course_work_id=b.course_work_id
        AND a.assignment_code=b.assignment_code AND a.class_id=p.class_id AND a.class_code=p.class_code
      JOIN speaking_independent.document_binding d ON d.work_unit_id=u.id AND d.document_id=u.document_id
        AND d.tab_id=u.tab_id AND d.assignment_code=u.assignment_code
      WHERE u.id=$1 AND u.origin='document' AND u.context_key LIKE 'document:%'
        AND u.status='draft' AND u.revoked_at IS NULL AND u.submitted_at IS NULL
        AND b.status='linked' AND b.cta_verified_at IS NOT NULL AND a.state='PUBLISHED'
      FOR UPDATE OF u FOR SHARE OF p,b,a,d`,[j.work_unit_id]);
    if(rows.length!==1) return 'ineligible';
    const [u]=rows;
    const all=await links(u.id,db);
    const required=[...u.template.parts.map(p=>all.find(l=>l.kind==='main'&&l.part===p.part_key)),
      ...Array.from({length:u.template.requiredPracticeCount},(_,i)=>all.find(l=>l.kind==='practice'&&l.slot===i+1))];
    if(!required.some(l=>l?.id===j.link_id)) return 'superseded';
    if(required.some(l=>l?.status!=='accepted'||!l.share_id||!l.fingerprint)) return 'incomplete';
    await requireSpeakingOwner(db,u.document_id,u.assignment_code,u.student_ref);
    const {scope,member,template}=await unitContext(u);
    if(!member?.google_user_id || member.google_user_id!==u.google_user_id || member.student_ref!==u.student_ref ||
       scope?.class_code!==u.class_code || String(scope.class_id)!==String(u.class_id) ||
       String(scope.course_id)!==String(u.course_id)) return 'owner_changed';
    if(template?.assignmentCode!==u.assignment_code || (template.assignmentStatus??'open')!=='open' ||
       template.requiredPracticeCount!==u.template.requiredPracticeCount ||
       JSON.stringify(template.parts.map(p=>p.part_key))!==JSON.stringify(u.template.parts.map(p=>p.part_key)))
      return 'assignment_changed';
    await finishLocked(db,u);
    return 'submitted';
  }

  // A durable marker survives a worker restart. Never undo a successful link check on submit failure.
  async function runRecheck(id) {
    try {
      const outcome=await withTransaction(pool,async db=>{
        const {rows:[j]}=await db.query(`SELECT * FROM speaking_independent.job WHERE id=$1
          AND status='done' AND kind IN ('check_main','check_practice') AND result->>'status'='accepted'
          AND result->>'autoFinish'='pending' AND available_at<=now() FOR UPDATE SKIP LOCKED`,[id]);
        if(!j) return;
        const result=await finishRecheck(db,j);
        await db.query(`UPDATE speaking_independent.job SET result=result||$2::jsonb,updated_at=now() WHERE id=$1`,
          [id,JSON.stringify({autoFinish:result})]);
        return result;
      });
      if(outcome) console.info(JSON.stringify({event:'speaking_recheck_finish',jobId:id,outcome}));
    } catch(e) {
      const code=/^[A-Z0-9_]{2,80}$/.test(e.code||'')?e.code:'SUBMIT_ERROR';
      console.warn(JSON.stringify({event:'speaking_recheck_finish_error',jobId:id,code}));
      await pool.query(`UPDATE speaking_independent.job SET available_at=now()+interval '30 seconds',
        result=result||jsonb_build_object('autoTries',coalesce((result->>'autoTries')::int,0)+1,
          'autoFinish',CASE WHEN coalesce((result->>'autoTries')::int,0)>=2 THEN 'blocked' ELSE 'pending' END,
          'autoError',$2::text),updated_at=now()
        WHERE id=$1 AND status='done' AND result->>'autoFinish'='pending'`,[id,code]).catch(()=>{});
    }
  }

  let nextScan=0;
  async function resumeRechecks(){
    if(Date.now()<nextScan) return;
    nextScan=Date.now()+30000;
    const {rows}=await pool.query(`SELECT id FROM speaking_independent.job WHERE status='done'
      AND result->>'autoFinish'='pending' AND available_at<=now() ORDER BY available_at LIMIT 4`);
    for(const j of rows) await runRecheck(j.id);
  }

  async function catalog(u) {
    const c=u.currentContext || await unitContext(u);
    return {exercises:c.exercises,digest:hash(JSON.stringify(c.exercises))};
  }
  async function listDoctor(identity) {
    const u=await grant(identity);
    const c=await catalog(u);
    const delivery=await readIndependentDoctorPromptDelivery(pool,u);
    const exercises=c.exercises.map(exercise=>applyDoctorPromptDelivery(exercise,delivery));
    const doctorId=(await pool.query('SELECT coalesce(linked_profile_id,id) AS id FROM speaking_independent.profile WHERE id=$1',[u.profile_id])).rows[0].id;
    const {rows}=await pool.query('SELECT * FROM speaking_independent.doctor_recommendation WHERE profile_id=$1',[doctorId]);
    const personal=rows.flatMap(r=>{const e=exercises.find(e=>e.id===r.exercise_id);return e?[{...r,title:e.title,exercise_url:e.exercise_url,...(e.prompt_version?{prompt_version:e.prompt_version}:{})}]:[];});
    personal.sort((a,b)=>Number(b.waiting)-Number(a.waiting)||b.recommendation_count-a.recommendation_count||a.title.localeCompare(b.title));
    const needed=personal.filter(r=>r.waiting);
    return {needed:needed.slice(0,5),allNeeded:needed,neededCount:needed.length,practiced:personal.filter(r=>!r.waiting),personalCount:personal.length,
      sharedCatalog:exercises.filter(e=>!personal.some(r=>r.exercise_id===e.id)).map(e=>({...e,exercise_id:e.id}))};
  }
  async function claimJob() {
    await resumeRechecks().catch(()=>console.warn('speaking_recheck_scan_error'));
    return withTransaction(pool,async db=>{
      const managed=progressDocsEnabled||(await db.query("SELECT to_regclass('speaking_independent.doc_progress') IS NOT NULL AS present")).rows[0]?.present===true;
      // Giữ job bốn phút, dài hơn ngân sách đọc/AI tối đa 165 giây; quá năm lượt chuyển kiểm lại.
      const recoverableDocs="(kind='write_doc' AND coalesce(last_error,'') IN ('DOC_WRITE_UNAVAILABLE','DOC_TIMEOUT'))";
      const {rows:exhausted}=await db.query(`UPDATE speaking_independent.job SET status='review',last_error=coalesce(last_error,'RETRY_EXHAUSTED')
        WHERE attempts>=5 AND NOT ${recoverableDocs} AND (status='failed' OR (status='processing' AND lease_until<now()))
        RETURNING kind,work_unit_id`);
      const checkUnits=new Set(exhausted.filter(j=>j.kind==='check_main'||j.kind==='check_practice').map(j=>j.work_unit_id));
      for(const unitId of [...checkUnits].sort()) await enqueueSpeakingProgress(db,'speaking_independent',unitId);
      const {rows:[j]}=await db.query(`SELECT * FROM speaking_independent.job WHERE (attempts<5 OR ${recoverableDocs}) AND available_at<=now()
        AND (status IN ('pending','failed') OR (status='processing' AND lease_until<now()))
        ${managed?`AND (kind<>'write_doc' OR NOT EXISTS(SELECT 1 FROM speaking_independent.doc_progress d
          WHERE d.unit_id=work_unit_id AND (d.status<>'verified' OR d.applied_sequence<>d.sequence)))`:''}
        ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1`);
      if (!j) return null;
      const owner=randomUUID();
      await db.query(`UPDATE speaking_independent.job SET status='processing',owner=$2,lease_until=now()+interval '4 minutes',
        attempts=attempts+1,updated_at=now() WHERE id=$1`,[j.id,owner]);
      const {rows:[u]}=await db.query(`SELECT u.*,p.class_id,p.class_code,p.student_ref,p.kind AS profile_kind,p.course_id FROM speaking_independent.work_unit u
        JOIN speaking_independent.profile p ON p.id=u.profile_id WHERE u.id=$1`,[j.work_unit_id]);
      const l=j.link_id?(await db.query('SELECT * FROM speaking_independent.link WHERE id=$1',[j.link_id])).rows[0]:null;
      const r=(await db.query('SELECT id FROM speaking_independent.receipt WHERE work_unit_id=$1',[u.id])).rows[0];
      return {...j,...l,kind:j.kind,link_kind:l?.kind,id:j.id,job_id:j.id,link_id:j.link_id,owner,providerMetricAttempt:j.attempts+1,u,receipt_id:r?.id,
        min_questions:u.template.parts.find(p=>p.part_key===l?.part)?.min_questions,
        class_id:u.class_id,student_ref:u.student_ref,
        links:Object.fromEntries((await links(u.id,db)).filter(l=>l.kind==='main').map(l=>[l.part,{url:l.share_url,fingerprint:l.fingerprint}]))};
    });
  }
  async function mutateJob(job,fn) {
    return withTransaction(pool,async db=>{
      const {rows:[j]}=await db.query(`SELECT * FROM speaking_independent.job WHERE id=$1 AND owner=$2
        AND status='processing' AND lease_until>now() FOR UPDATE`,[job.job_id,job.owner]);
      if (!j) fail('STALE_JOB','Lượt xử lý đã hết hạn; kết quả cũ không được ghi.');
      return fn(db,j);
    });
  }
  async function failJob(job,code,reviewSnapshot) {
    return mutateJob(job,async(db,current)=>{
      if(reviewSnapshot && ['check_main','check_practice'].includes(current.kind)) {
        await db.query('SELECT id FROM speaking_independent.work_unit WHERE id=$1 FOR UPDATE',[current.work_unit_id]);
        const latest=(await links(current.work_unit_id,db)).find(l=>l.kind===job.link_kind&&l.part===job.part);
        if(latest?.id===current.link_id) await saveSpeakingReviewSnapshot(db,current.link_id,reviewSnapshot);
      }
      if(current.kind==='write_doc'&&/^DOC_(?:WRITE_UNAVAILABLE|TIMEOUT)$/.test(code)){
        const delay=[60,300,900][current.attempts-1]||3600;
        await db.query(`UPDATE speaking_independent.job SET status='failed',last_error=$2,
          available_at=now()+$3*interval '1 second',lease_until=NULL,updated_at=now() WHERE id=$1`,[job.job_id,code,delay]);
        if(current.attempts===4)console.warn(JSON.stringify({event:'speaking_receipt_docs_recovery_delayed',code,jobId:job.job_id}));
        return;
      }
      await db.query(`UPDATE speaking_independent.job SET status=CASE WHEN attempts>=5 THEN 'review' ELSE 'failed' END,
        last_error=$2,available_at=now()+interval '30 seconds',lease_until=NULL,updated_at=now() WHERE id=$1`,[job.job_id,code]);
      if (current.attempts>=5 && (current.kind==='check_main'||current.kind==='check_practice')) {
        await enqueueSpeakingProgress(db,'speaking_independent',current.work_unit_id);
      }
    });
  }
  async function checkComplete(job,result) {
    return mutateJob(job,async(db,j)=>{
      await db.query('SELECT id FROM speaking_independent.work_unit WHERE id=$1 FOR UPDATE',[j.work_unit_id]);
      const current=(await links(j.work_unit_id,db)).find(l=>l.part===job.part&&l.kind===job.link_kind);
      if (current?.id!==j.link_id) {
        await db.query("UPDATE speaking_independent.job SET status='done',result='{\"superseded\":true}' WHERE id=$1",[j.id]);
        return {status:'superseded'};
      }
      const valid=result.qualityPassed===true && Number.isInteger(result.questionCount)
        && result.questionCount>=0 && (hasChatbotCompletion(result.evidence) || result.questionCount>=Number(job.min_questions??1))
        && /^[0-9a-f]{64}$/.test(result.fingerprint||'')
        && (j.kind!=='check_practice'||result.matchedExerciseId===job.exercise_id);
      let code=valid?null:(result.checkCode || (j.kind==='check_practice' && result.matchedExerciseId!==job.exercise_id
        ? 'EXERCISE_MISMATCH' : 'PRACTICE_INCOMPLETE'));
      const all=await links(j.work_unit_id,db);
      if(valid && result.evidence?.continuation){
        const chain=result.evidence.continuation;
        const prior=(await db.query(`SELECT id,share_id,fingerprint,evidence FROM speaking_independent.link
          WHERE work_unit_id=$1 AND part=$2 AND kind=$3 AND revision<$4 AND exercise_id IS NOT DISTINCT FROM $5
            AND starts_with($6,share_id||',') AND fingerprint IS NOT NULL ORDER BY revision DESC LIMIT 1`,
          [j.work_unit_id,current.part,current.kind,current.revision,current.exercise_id,current.share_id])).rows[0];
        if(!await samePrefix(prior,chain,(id,hash)=>readSpeakingReviewSnapshot(db,id,hash)))
          code='SHARE_CONTINUATION_INVALID';
        const keys=new Set(chain.flatMap(piece=>[piece.fingerprint,piece.componentKey || piece.fingerprint]));
        if(all.some(l=>l.id!==j.link_id && (keys.has(l.fingerprint)||l.evidence?.continuation?.some(piece=>keys.has(piece.fingerprint)||keys.has(piece.componentKey)))))
          code='REUSED_CONVERSATION';
      }
      if (valid && all.some(l=>l.id!==j.link_id&&l.fingerprint===result.fingerprint)) code='REUSED_CONVERSATION';
      let status=valid&&!code?'accepted':'rejected';
      await db.query(`UPDATE speaking_independent.link SET status=$2,check_code=$3,fingerprint=$4,
        question_count=$5,evidence=$6,checked_at=now() WHERE id=$1`,
      [j.link_id,status,code,result.fingerprint||null,result.questionCount||0,JSON.stringify({...result.evidence,checkerRevision:checkRevision,handoffVersion:2})]);
      if (status==='accepted'&&j.kind==='check_practice') {
        await db.query('SAVEPOINT reserve_practice');
        try { await db.query('SELECT speaking_independent.reserve_claim($1)',[j.link_id]); }
        catch(e) {
          await db.query('ROLLBACK TO SAVEPOINT reserve_practice');
          if(e.code!=='23505') throw e;
          status='rejected';
          await db.query("UPDATE speaking_independent.link SET status='rejected',check_code='REUSED_CONVERSATION' WHERE id=$1",[j.link_id]);
        }
        await db.query('RELEASE SAVEPOINT reserve_practice');
        if(status==='accepted') await queue(db,j.work_unit_id,'analyze_practice',`analyze:${j.link_id}`,j.link_id);
      }
      if(status==='accepted') {
        await saveConversationSnapshot(db,'speaking_independent',job.link_kind,j.link_id,result.fingerprint,result.snapshot);
      } else if(code==='CHECK_REVIEW_REQUIRED') {
        await saveSpeakingReviewSnapshot(db,j.link_id,result.reviewSnapshot||result.snapshot);
      }
      const retry=status==='accepted' && job.u?.origin==='document' && (j.attempts>1 ||
        (await db.query(`SELECT 1 FROM speaking_independent.link l
          JOIN speaking_independent.link prior ON prior.work_unit_id=l.work_unit_id AND prior.kind=l.kind
            AND prior.part=l.part AND prior.share_id=l.share_id AND prior.revision<l.revision
            AND prior.exercise_id IS NOT DISTINCT FROM l.exercise_id
          JOIN speaking_independent.job old ON old.link_id=prior.id AND old.work_unit_id=prior.work_unit_id
          WHERE l.id=$1 AND old.kind=$2 AND (old.status IN ('review','failed') OR prior.status='rejected') LIMIT 1`,
        [j.link_id,j.kind])).rows.length>0);
      await db.query("UPDATE speaking_independent.job SET status='done',result=$2,lease_until=NULL,updated_at=now() WHERE id=$1",[j.id,JSON.stringify(retry?{status,autoFinish:'pending'}:{status})]);
      await enqueueSpeakingProgress(db,'speaking_independent',j.work_unit_id);
      return {status};
    });
  }
  async function recordEvent(db,u,{sourceKey,exerciseId,kind,occurredAt}) {
    const canonical=(await db.query('SELECT coalesce(linked_profile_id,id) AS id FROM speaking_independent.profile WHERE id=$1 FOR UPDATE',[u.profile_id])).rows[0].id;
    u={...u,profile_id:canonical};
    await db.query(`INSERT INTO speaking_independent.doctor_recommendation(profile_id,exercise_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,[u.profile_id,exerciseId]);
    const {rows:[r]}=await db.query('SELECT * FROM speaking_independent.doctor_recommendation WHERE profile_id=$1 AND exercise_id=$2 FOR UPDATE',[u.profile_id,exerciseId]);
    const {rows}=await db.query(`INSERT INTO speaking_independent.doctor_event(source_key,profile_id,exercise_id,kind,occurred_at)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING source_key`,[sourceKey,u.profile_id,exerciseId,kind,occurredAt]);
    if (!rows.length) return;
    if(kind==='practice') await db.query(`UPDATE speaking_independent.doctor_recommendation SET practice_count=practice_count+1,
      waiting=false,last_practiced_at=$3 WHERE profile_id=$1 AND exercise_id=$2`,[u.profile_id,exerciseId,occurredAt]);
    else {
      const previous=Math.max(0,...[r.proposed_at,r.last_practiced_at].filter(Boolean).map(v=>new Date(v).getTime()));
      const reopen=previous===0||Date.parse(occurredAt)-previous>5*86400000;
      await db.query(`UPDATE speaking_independent.doctor_recommendation SET recommendation_count=recommendation_count+1,
        waiting=CASE WHEN $3 THEN true ELSE waiting END,proposed_at=CASE WHEN $3 THEN $4 ELSE proposed_at END
        WHERE profile_id=$1 AND exercise_id=$2`,[u.profile_id,exerciseId,reopen,occurredAt]);
    }
  }
  function workerService(job) {
    const complete=async r=>{
      const result=await checkComplete(job,r);
      if(result?.status==='accepted' && job.u?.origin==='document') await runRecheck(job.job_id);
      return result;
    };
    const failWorker=r=>failJob(job,r.errorCode,r.reviewSnapshot);
    const completeAnalysis=async r=>{
      const c=await catalog(job.u);
      if(c.digest!==r.catalogDigest||!Array.isArray(r.matches)||r.matches.length>80) fail('DOCTOR_RESULT_INVALID','Danh mục hoặc kết quả phân tích không hợp lệ.');
      const allowed=new Set(c.exercises.map(e=>e.id));
      if(r.matches.some(m=>!allowed.has(m.exerciseId)||!Number.isInteger(m.evidenceMessage)||m.evidenceMessage<1||typeof m.evidenceQuote!=='string'||m.evidenceQuote.length<5||m.evidenceQuote.length>160||typeof m.reason!=='string'||!m.reason.trim()||m.reason.length>500
        || (job.kind==='analyze_homework'&&!Object.keys(job.links).filter(p=>p!=='benefit_harm').includes(m.part))))
        fail('DOCTOR_RESULT_INVALID','Bằng chứng ghép bài luyện không hợp lệ.');
      return mutateJob(job,async(db,j)=>{
        for(const exerciseId of new Set(r.matches.map(m=>m.exerciseId))) await recordEvent(db,job.u,{sourceKey:`doctor:${j.id}:${exerciseId}`,exerciseId,kind:'recommendation',occurredAt:new Date(j.created_at).toISOString()});
        await db.query("UPDATE speaking_independent.job SET status='done',result=$2,lease_until=NULL,updated_at=now() WHERE id=$1",[j.id,JSON.stringify(r)]);
        return {status:'done'};
      });
    };
    return {completeCheck:complete,completePracticeCheck:complete,
      rejectCheckJob:r=>complete({...r,qualityPassed:false}),rejectPracticeCheckJob:r=>complete({...r,qualityPassed:false}),
      failCheckJob:failWorker,failPracticeCheckJob:failWorker,failPracticeAnalysisJob:failWorker,failOutboxJob:failWorker,
      getDoctorCatalog:()=>catalog(job.u),getPracticeDoctorCatalog:()=>catalog(job.u),
      recordDoctorEvent:r=>mutateJob(job,db=>recordEvent(db,job.u,r)),
      completeDoctorJob:completeAnalysis,completePracticeAnalysisJob:completeAnalysis,
      getReviewConversation:()=>job.review_captured_at && !job.share_url?.includes(' ')?readSpeakingReviewSnapshot(pool,job.link_id,job.fingerprint):null,
      getAcceptedConversation:({kind,linkId,fingerprint})=>readConversationSnapshot(pool,'speaking_independent',kind,linkId,fingerprint)};
  }
  async function teacherReceipt(receiptId,headers) {
    const {rows:[u]}=await pool.query(`SELECT u.*,p.class_id,p.class_code,p.student_name,p.course_id,r.id AS receipt_id,r.created_at AS receipt_created
      FROM speaking_independent.receipt r JOIN speaking_independent.work_unit u ON u.id=r.work_unit_id
      JOIN speaking_independent.profile p ON p.id=u.profile_id WHERE r.id=$1`,[receiptId]);
    const notFound=()=>fail('RECEIPT_NOT_FOUND','Không thấy bài hoặc bạn chưa có quyền xem.',404);
    if(!u)notFound();
    let classroomScope;
    if(u.context_key?.startsWith('classroom-copy:')){
      if(!classroomTeacher)notFound();
      classroomScope=await classroomTeacher.authorizeUnit(u,headers);
    }else if(!await source.teacher(u.class_id,headers))notFound();
    const all=await links(u.id);
    const {rows:jobs}=await pool.query('SELECT kind,status,result FROM speaking_independent.job WHERE work_unit_id=$1',[u.id]);
    return {receipt_id:u.receipt_id,created_at:u.receipt_created,submitted_at:u.submitted_at,title:u.template.title,
      class_id:u.class_id,class_code:classroomScope?.className||u.class_code,student_name:u.student_name,document_id:u.document_id,course_id:u.course_id,
      links:Object.fromEntries(all.filter(l=>l.kind==='main').map(l=>[l.part,{url:l.share_url,questionCount:l.question_count,evidence:l.evidence,checkedAt:l.checked_at}])),
      practice_links:all.filter(l=>l.kind==='practice').map(l=>({slot:l.slot,exerciseTitle:l.exercise_title,url:l.share_url,status:l.status,evidence:l.evidence})),
      processing:Object.fromEntries(jobs.map(j=>[j.kind,{status:j.status}])),
      grade_summary:{status:'done',partCounts:Object.fromEntries(all.filter(l=>l.kind==='main').map(l=>[l.part,l.question_count])),totalQuestions:all.filter(l=>l.kind==='main').reduce((n,l)=>n+l.question_count,0),typingWarningParts:[],voiceConfirmedParts:[]}};
  }
  return {classes,roster,resolveIdentity,startSelected,open,finish,listDoctor,teacherReceipt,claimJob,workerService,failJob,
    requestCheck:i=>request(i,{...i,kind:'main'}),requestPracticeCheck:i=>request(i,{...i,kind:'practice'}),
    requestReviewRetry,purgeReviewSnapshots:()=>purgeSpeakingReviewSnapshots(pool),
    pool,context,grant,links,queue,mutateJob,progressDocsEnabled};
}
