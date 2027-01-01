const minute=60000,hour=60*minute;
export const retryIntervals=[5,15,30].map(minutes=>minutes*minute);

export function portalStart(value){
  if(!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/u.test(value))return NaN;
  const ms=Date.parse(value.replace(' ','T')+'+07:00');
  if(!Number.isFinite(ms)||new Date(ms+7*hour).toISOString().slice(0,19).replace('T',' ')!==value)return NaN;
  return ms;
}

export function deliveryReadiness({now,startsAt,checkedAt}){
  const start=portalStart(startsAt),remaining=start-now;
  if(!Number.isFinite(remaining)||remaining<0)return null;
  const checked=typeof checkedAt==='string'&&/(?:Z|[+-]\d\d:\d\d)$/u.test(checkedAt)?Date.parse(checkedAt):NaN;
  const missing=!Number.isFinite(checked)||checked>now;
  const age=missing?Infinity:now-checked;
  const expiresBeforeClass=missing||start-checked>=36*hour;
  const stage=remaining<=30*minute?'final':remaining<=2*hour?'recover':remaining<=6*hour?'initial':null;
  const reason=missing?'unverified':age>36*hour?'expired':expiresBeforeClass?'expires_before_class':age>24*hour?'aging':null;
  return {stage,reason,expiresBeforeClass,check:Boolean(stage||reason)};
}

export function makeupWindow(startsAt,now){
  const start=portalStart(startsAt);
  if(!Number.isFinite(start)||!Number.isFinite(now)||now<start||now>=start+72*hour)return null;
  return {opensAt:new Date(now).toISOString(),closesAt:new Date(now+24*hour).toISOString()};
}

// Require an unambiguous Portal cell for every intended recipient at the original session.
export function verifiedSessionMembers(payload,classId,sessionId,studentIds,startsAt){
  const bad=()=>{throw Object.assign(new Error('MAKEUP_ROSTER_UNVERIFIED'),{code:'MAKEUP_ROSTER_UNVERIFIED'});};
  const rows=payload?.data,sessions=payload?.meta?.class_sessions;
  if(!Array.isArray(rows)||!Array.isArray(sessions)||!studentIds.length||
    [payload.course_class_id,payload.meta.course_class_id].some(id=>id!=null&&String(id)!==classId))bad();
  const matching=sessions.filter(s=>String(s.class_session_id??s.id)===sessionId);
  if(matching.length!==1||String(matching[0].course_class_id)!==classId||
     ![0,1,'0','1'].includes(matching[0].status))bad();
  if(startsAt&&matching[0].session_start_datetime?.replace('T',' ')!==startsAt)bad();
  const seen=new Set();
  for(const row of rows){
    if(startsAt&&!/^[1-9]\d{0,17}$/u.test(String(row?.class_session_id)))bad();
    if(String(row?.class_session_id)!==sessionId)continue;
    const id=String(row.student_id);
    if(!/^[1-9]\d{0,17}$/u.test(id)||seen.has(id)||
       (row.course_class_id!=null&&String(row.course_class_id)!==classId))bad();
    seen.add(id);
  }
  if(startsAt&&!seen.size)return 'no_cells';
  if(new Set(studentIds).size!==studentIds.length||studentIds.some(id=>!seen.has(id)))bad();
  return true;
}
