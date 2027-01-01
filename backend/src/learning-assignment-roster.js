import {createHash,randomUUID} from 'node:crypto';
import {withTransaction} from './db.js';
import {FormAuthoringError} from './learning-form-authoring.js';
import {buildLearningClassAccessPredicate} from './learning-sql.js';
import {readSubmissionWindow} from './learning-submission-deadline.js';
import {ensurePortalStudentRefs,lockPortalRosterClass} from './learning-portal-roster-provision.js';

const fail=(code,message,status=409)=>new FormAuthoringError(code,message,[],status);
const automaticActor={email:'progress-log-roster-system',canAccessAllClasses:true};
const wholeClass=`(EXISTS(SELECT 1 FROM learning.form_delivery d WHERE d.assignment_id=a.id
  AND d.erp_course_class_id=a.erp_course_class_id) OR EXISTS(SELECT 1 FROM learning.class_draft_delivery d
  WHERE d.form_version_id=a.form_version_id AND d.erp_course_class_id=a.erp_course_class_id))`;
const access=buildLearningClassAccessPredicate({reviewerEmailSql:'$2',classIdSql:'a.erp_course_class_id'});

export function createLearningAssignmentRoster({pool,portalRoster,portalSchedule,enabled=()=>false,logger=null,validateSource=null}){
  async function authorized(database,assignmentId,reviewer,lock=false){
    const {rows:[row]}=await database.query(`SELECT (to_jsonb(a)->>'makeup_reason') IS NOT NULL AS is_makeup,a.id::text,a.erp_course_class_id::text AS class_id,a.session_number,
      a.form_version_id::text,a.status,a.title,t.portal_session_id::text AS portal_id,
      b.target_session_id::text AS binding_id,b.review_required
      FROM learning.form_assignment a
      LEFT JOIN learning.form_assignment_portal_target t ON t.assignment_id=a.id
      LEFT JOIN learning.portal_attendance_binding b ON b.assignment_id=a.id
      WHERE a.id=$1::uuid AND ($3::boolean OR ${access})${lock?' FOR NO KEY UPDATE OF a':''}`,
      [assignmentId,reviewer.email,reviewer.canAccessAllClasses===true]);
    if(!row)throw fail('ASSIGNMENT_ACCESS_DENIED','Không tìm thấy phiếu trong lớp bạn được cấp quyền.',403);
    if(!await enabled(row.class_id))throw fail('ROSTER_UPDATE_UNAVAILABLE','Cập nhật danh sách chưa mở cho lớp này.',404);
    return row;
  }

  async function load(row,automatic=false){
    if(row.status!=='published'||!row.portal_id||row.review_required||row.binding_id&&row.binding_id!==row.portal_id)
      throw fail('ROSTER_ASSIGNMENT_UNVERIFIED','Chỉ cập nhật phiếu đang giao và gắn đúng buổi Portal.');
    let snapshot,schedule;
    try{
      [snapshot,schedule]=await Promise.all([portalRoster(row.class_id,{fresh:true,background:automatic}),
        portalSchedule(row.class_id,{allowEmpty:true,fresh:true})]);
    }catch{
      throw fail('ROSTER_SOURCE_UNAVAILABLE','Chưa xác minh danh sách hoặc lịch trên Portal. Hãy thử lại.',503);
    }
    const slots=schedule?.classId===row.class_id&&Array.isArray(schedule.sessions)?schedule.sessions.filter(item=>item.erpSessionId===row.portal_id):[];
    const session=slots.length===1&&[0,1].includes(slots[0].statusCode)?slots[0]:null;
    if(!session||schedule.scheduleStale)throw fail('ROSTER_SESSION_UNVERIFIED','Buổi học đã đổi hoặc cần đối chiếu trên Portal.');
    return {snapshot,session};
  }

  async function prepare(database,row,{snapshot,session},automatic=false){
    if(row.is_makeup)throw fail("MAKEUP_ROSTER_FIXED","Chỉ học viên đã xác minh tại buổi gốc được nhận phiếu giao bù.");
    const window=await readSubmissionWindow(database,row.id);
    if(row.status!=='published'||!window.serverNow||
      window.effectiveClosesAt&&Date.parse(window.serverNow)>=Date.parse(window.effectiveClosesAt)||
      !window.canSubmit&&window.reason!=='not_open')
      throw fail('ROSTER_ASSIGNMENT_CLOSED','Phiếu đã ngừng nhận bài.');
    if(automatic){
      const start=Date.parse(session.startsAt.replace(' ','T')+'+07:00');
      const now=Date.parse(window.serverNow);
      const proof=await database.query(`SELECT 1 FROM learning.form_assignment a WHERE a.id=$1 AND ${wholeClass}`,[row.id]);
      if(proof.rowCount!==1||!Number.isFinite(start)||start<=now||
        start>now+86400000||Date.parse(snapshot.checkedAt)>=start)
        throw fail('ROSTER_MANUAL_REVIEW_REQUIRED','Phiếu hoặc đăng ký cần giảng viên xác nhận.');
    }
    const existing=(await database.query(`SELECT erp_student_contact_id::text AS student_id,
      student_name_snapshot AS name,display_discriminator
      FROM learning.form_assignment_roster WHERE assignment_id=$1::uuid`,[row.id])).rows;
    const present=new Set(existing.map(item=>item.student_id));
    const additions=snapshot.members.filter(member=>!present.has(member.studentId));
    const revision=createHash('sha256').update(JSON.stringify([row.id,row.portal_id,row.form_version_id,
      window.managementRevision,session.startsAt,snapshot.revision,additions.map(item=>item.studentId)])).digest('hex');
    return {existing,additions,revision};
  }

  async function receipt(db,operationId,assignmentId,revision,actor){
    const {rows:[done]}=await db.query(`SELECT assignment_id::text,source_revision,actor_email,added,roster_count
      FROM learning.assignment_roster_operation WHERE operation_id=$1::uuid`,[operationId]);
    if(!done)return null;
    if(done.assignment_id!==assignmentId||done.source_revision!==revision||done.actor_email!==actor)
      throw fail('ROSTER_OPERATION_CONFLICT','Mã xác nhận đã được dùng cho thay đổi khác.');
    return {assignmentId,added:done.added,rosterCount:done.roster_count,replayed:true};
  }

  const actions={
    async preview({assignmentId,reviewer,automatic=false}){
      const row=await authorized(pool,assignmentId,reviewer);
      const input=await load(row,automatic);
      const {existing,additions,revision}=await prepare(pool,row,input,automatic);
      return {assignmentId,classId:row.class_id,title:row.title,sessionNumber:row.session_number,
        portalSessionId:row.portal_id,startsAt:input.session.startsAt,revision,checkedAt:input.snapshot.checkedAt,
        rosterCount:existing.length,additions:additions.map(item=>({name:item.name}))};
    },
    async apply({assignmentId,reviewer,revision,operationId,automatic=false}){
      const initial=await authorized(pool,assignmentId,reviewer);
      const previous=await receipt(pool,operationId,assignmentId,revision,reviewer.email);
      if(previous)return previous;
      const input=await load(initial,automatic);
      const result=await withTransaction(pool,async db=>{
        await lockPortalRosterClass(db,initial.class_id);
        const row=await authorized(db,assignmentId,reviewer,true);
        const previous=await receipt(db,operationId,assignmentId,revision,reviewer.email);
        if(previous)return previous;
        if(row.class_id!==initial.class_id||row.portal_id!==initial.portal_id||row.review_required||
          row.binding_id&&row.binding_id!==row.portal_id)throw fail('ROSTER_PREVIEW_CHANGED','Phiếu hoặc buổi vừa thay đổi.');
        if(validateSource&&!await validateSource(db,row.class_id,input.snapshot))
          throw fail('ROSTER_PREVIEW_CHANGED','Nguồn danh sách vừa thay đổi. Hãy xem lại.');
        const {existing,additions,revision:current}=await prepare(db,row,input,automatic);
        if(current!==revision)throw fail('ROSTER_PREVIEW_CHANGED','Danh sách hoặc buổi vừa đổi. Hãy xem lại trước khi bổ sung.');
        const names=new Map();
        for(const entry of [...existing,...additions]){
          const key=entry.name.trim().toLowerCase();
          names.set(key,(names.get(key)||0)+1);
        }
        const fallback=Math.max(0,...existing.map(entry=>Number(entry.display_discriminator?.match(/^Học viên (\d+)$/u)?.[1]||0)));
        if(additions.length){
          const refs=await ensurePortalStudentRefs(db,row.class_id,additions.map(item=>item.studentId));
          await db.query(`INSERT INTO learning.form_assignment_roster
            (assignment_id,student_ref,erp_student_contact_id,student_name_snapshot,display_discriminator)
            SELECT $1::uuid,input.ref,input.student_id,input.name,input.discriminator
            FROM unnest($2::uuid[],$3::bigint[],$4::text[],$5::text[]) input(ref,student_id,name,discriminator)`,
          [row.id,additions.map(item=>refs.get(item.studentId)),additions.map(item=>item.studentId),
            additions.map(item=>item.name),additions.map((item,i)=>names.get(item.name.trim().toLowerCase())>1?'Học viên '+(fallback+i+1):'')]);
        }
        const rosterCount=existing.length+additions.length;
        const verified=await db.query(`SELECT count(*)::int AS total,
          count(*) FILTER (WHERE erp_student_contact_id=ANY($2::bigint[]))::int AS added
          FROM learning.form_assignment_roster WHERE assignment_id=$1::uuid`,[row.id,additions.map(item=>item.studentId)]);
        if(verified.rows[0].total!==rosterCount||verified.rows[0].added!==additions.length)
          throw fail('ROSTER_READBACK_MISMATCH','Chưa xác nhận được đúng danh sách sau khi bổ sung.',500);
        await db.query(`INSERT INTO learning.assignment_roster_operation
          (operation_id,assignment_id,source_revision,actor_email,added,roster_count) VALUES($1,$2,$3,$4,$5,$6)`,
          [operationId,assignmentId,revision,reviewer.email,additions.length,rosterCount]);
        return {assignmentId,added:additions.length,rosterCount,replayed:false};
      });
      if(!result.replayed)try{logger?.info?.(JSON.stringify({type:'progress_log_operation',
        operation:'assignment_roster_add',automatic,assignmentId,classId:initial.class_id,portalSessionId:initial.portal_id,
        operationId,added:result.added,rosterCount:result.rosterCount}));}catch{}
      return result;
    },
    async reconcileAutomatic(classId,mode){
      if(!['observe','apply'].includes(mode)||!await enabled(classId))return [];
      const {rows}=await pool.query(`SELECT a.id::text FROM learning.form_assignment a
        JOIN learning.form_assignment_portal_target t ON t.assignment_id=a.id
        WHERE a.erp_course_class_id=$1::bigint AND a.status='published' AND ${wholeClass}
          AND t.starts_at BETWEEN (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh'-interval '1 day')::text
                              AND (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh'+interval '2 days')::text
        ORDER BY t.starts_at LIMIT 12`,[classId]);
      const items=[];
      for(const {id} of rows){
        try{
          const request={assignmentId:id,reviewer:automaticActor,automatic:true};
          const preview=await actions.preview(request);
          if(!preview.additions.length)continue;
          const result=mode==='apply'?await actions.apply({...request,revision:preview.revision,operationId:randomUUID()})
            :{assignmentId:id,pending:preview.additions.length};
          items.push(result);
          try{logger?.info?.(JSON.stringify({type:'progress_log_operation',operation:'automatic_roster_reconcile',
            classId,mode,assignmentId:id,portalSessionId:preview.portalSessionId,pending:preview.additions.length,
            ...(mode==='apply'?{added:result.added}:{})}));}catch{}
        }catch(error){
          const reason=error.code||'ROSTER_RECONCILE_FAILED';
          items.push({assignmentId:id,reason});
          try{logger?.warn?.(JSON.stringify({type:'progress_log_operation',operation:'automatic_roster_reconcile',
            classId,mode,assignmentId:id,reason}));}catch{}
        }
      }
      return items;
    }
  };
  return actions;
}
