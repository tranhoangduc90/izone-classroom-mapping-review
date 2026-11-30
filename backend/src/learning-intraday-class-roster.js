import {withTransaction} from './db.js';
import {FormAuthoringError} from './learning-form-authoring.js';
import {ensurePortalStudentRefs,lockPortalRosterClass} from './learning-portal-roster-provision.js';

const fail=(code,message,status=409)=>new FormAuthoringError(code,message,[],status);

export function readIntradayRosterClassIds(value=process.env.LEARNING_PORTAL_INTRADAY_CLASS_IDS||''){
  return new Set(value.split(',').map(id=>id.trim()).filter(id=>/^[1-9]\d{0,17}$/u.test(id)));
}

export async function readIntradayRoster(database,classId){
  const {rows:[record]}=await database.query(`SELECT revision,members,checked_at,started_at,
    checked_at>=clock_timestamp()-interval '2 minutes' AS fresh
    FROM learning.progress_log_intraday_roster WHERE erp_course_class_id=$1::bigint`,[classId]);
  if(!record)return null;
  return {revision:record.revision,checkedAt:new Date(record.checked_at).toISOString(),
    startedAt:new Date(record.started_at).toISOString(),fresh:record.fresh,rows:record.members};
}

function publicRosterRows(members,refs){
  const counts=new Map(),sequence=new Map();
  for(const member of members){
    const key=member.name.trim().toLowerCase();
    counts.set(key,(counts.get(key)||0)+1);
  }
  return members.map(member=>{
    const key=member.name.trim().toLowerCase(),position=(sequence.get(key)||0)+1;
    sequence.set(key,position);
    return {student_id:member.studentId,student_name:member.name,student_ref:refs.get(member.studentId),
      membership_verified:true,display_discriminator:counts.get(key)>1?'Học viên '+position:''};
  });
}

export function createIntradayClassRoster({pool,portalRoster,logger=null}){
  return async (classId,{fresh=false,observed=null}={})=>{
    let snapshot;
    try{snapshot=observed||await portalRoster(classId,{fresh});}
    catch{throw fail('ROSTER_SOURCE_UNAVAILABLE','Chưa xác minh được danh sách trên Portal. Hãy thử lại.',503);}
    const {revision,checkedAt,startedAt,members,registeredIds}=snapshot;
    const result=await withTransaction(pool,async db=>{
      await lockPortalRosterClass(db,classId);
      const previous=await readIntradayRoster(db,classId);
      if(previous&&previous.startedAt===startedAt&&previous.revision===revision)return {source:previous,written:false};
      if(previous&&Date.parse(previous.startedAt)>=Date.parse(startedAt))
        throw fail('ROSTER_READ_SUPERSEDED','Đã có lượt đọc danh sách mới hơn. Hãy thử lại.');
      const mirror=(await db.query(`SELECT erp_student_contact_id::text AS student_id
        FROM mapping.erp_class_membership_snapshot m WHERE erp_course_class_id=$1::bigint
        AND coalesce(to_jsonb(m)->>'source_state','active')='active'
        AND coalesce(to_jsonb(m)->>'registration_status','on_going')='on_going'`,[classId])).rows;
      const present=new Set(registeredIds);
      const absent=new Set([...(previous?.rows||[]),...mirror]
        .filter(row=>!present.has(row.student_id)).map(row=>row.student_id));
      if(absent.size)throw fail('ROSTER_SOURCE_INCOMPLETE','Portal thiếu đăng ký từng được xác minh. Danh sách cũ được giữ để đối chiếu.');
      const refs=await ensurePortalStudentRefs(db,classId,members.map(member=>member.studentId));
      const rows=publicRosterRows(members,refs);
      await db.query(`INSERT INTO learning.progress_log_intraday_roster
        (erp_course_class_id,revision,members,checked_at,started_at)
        VALUES($1,$2,$3::jsonb,$4,$5)
        ON CONFLICT(erp_course_class_id) DO UPDATE SET revision=excluded.revision,members=excluded.members,
          checked_at=excluded.checked_at,started_at=excluded.started_at`,
      [classId,revision,JSON.stringify(rows),checkedAt,startedAt]);
      return {source:{revision,checkedAt,startedAt,fresh:true,rows},written:true};
    });
    if(result.written)try{logger?.info?.(JSON.stringify({type:'progress_log_operation',
      operation:'class_roster_verified',classId,sourceRevision:revision,eligible:members.length,
      sourceCheckedAt:checkedAt,serverOccurredAt:new Date().toISOString()}));}catch{}
    return result.source;
  };
}
