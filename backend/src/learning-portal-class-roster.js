import {verifiedSessionMembers} from "./learning-delivery-readiness.js";
import {createHash} from 'node:crypto';
import {createPortalTokenReader} from './learning-portal-assignment-schedule.js';

const classBase='https://gateway.izone.edu.vn/portal/v1/course-classes/';
const registrationStates=new Set(['cancelled','pending','on_hold','on_going','completed','transferred','dropped','not_completed']);
const id=value=>Number.isSafeInteger(value)&&value>0?String(value):
  typeof value==='string'&&/^[1-9][0-9]{0,17}$/u.test(value)?value:null;

function unavailable(code='PORTAL_ROSTER_UNAVAILABLE'){
  return Object.assign(new Error('Chưa xác minh được danh sách đăng ký của lớp trên Portal.'),{code});
}

export function portalClassRegistrations(payload,classId){
  const registrations=payload?.meta?.class_registrations;
  const schedule=payload?.meta?.class_sessions;
  if(!id(classId)||!Array.isArray(registrations)||!Array.isArray(schedule)||!schedule.length||
    !schedule.every(row=>id(row?.course_class_id)===classId))throw unavailable('PORTAL_ROSTER_SCOPE_INVALID');
  const seen=new Map();
  for(const row of registrations){
    const studentId=id(row?.student_id),name=typeof row?.full_name==='string'?row.full_name.trim():'';
    if(!studentId||!registrationStates.has(row?.status)||row.status==='on_going'&&!name)
      throw unavailable('PORTAL_ROSTER_REGISTRATION_INVALID');
    const prior=seen.get(studentId);
    if(prior&&(prior.status!==row.status||prior.name!==name))throw unavailable('PORTAL_ROSTER_REGISTRATION_CONFLICT');
    seen.set(studentId,{studentId,name,status:row.status});
  }
  const members=[...seen.values()].filter(row=>row.status==='on_going')
    .sort((a,b)=>a.studentId.localeCompare(b.studentId));
  const revision=createHash('sha256').update(JSON.stringify(members.map(row=>row.studentId))).digest('hex');
  return {classId,members,registeredIds:[...seen.keys()],revision};
}

export function createPortalClassRosterReader({credentialsFile,fetchImpl=fetch,logger=null,tokenReader=null,
  ttlMs=60000,clock=Date.now}={}){
  const tokenSource=tokenReader||createPortalTokenReader({credentialsFile,fetchImpl,logger});
  const pending=new Map(),cache=new Map();
  async function read(classId,background){
    const startedAt=clock();
    const authTiming={};
    let upstreamGets=0,httpStatus;
    const request=async token=>{
      upstreamGets++;
      const response=await fetchImpl(classBase+classId+'/student-class-sessions',{
        headers:{accept:'application/json',authorization:'Bearer '+token},
        redirect:'error',signal:AbortSignal.timeout(8000)});
      httpStatus=response.status;
      return response;
    };
    try{
      let token=await tokenSource.get({background,timing:authTiming});
      let response=await request(token);
      if(response.status===401){
        tokenSource.invalidate(token);
        token=await tokenSource.get({background,timing:authTiming});
        response=await request(token);
        if(response.status===401)tokenSource.invalidate(token);
      }
      if(!response.ok)throw unavailable();
      const payload=await response.json();
      const snapshot=portalClassRegistrations(payload,classId);
      const evidence={course_class_id:payload.course_class_id,meta:{class_sessions:payload.meta.class_sessions,course_class_id:payload.meta.course_class_id},
        data:Array.isArray(payload.data)?payload.data.map(({student_id,class_session_id,course_class_id})=>({student_id,class_session_id,course_class_id})):null};
      snapshot.verifySession=(sessionId,ids,startsAt)=>verifiedSessionMembers(evidence,classId,sessionId,ids,startsAt);
      const checkedAt=clock();
      cache.set(classId,{...snapshot,startedAt:new Date(startedAt).toISOString(),checkedAt:new Date(checkedAt).toISOString()});
      try{logger?.info?.(JSON.stringify({type:'progress_log_read',operation:'portal_class_roster',
        classId,background,upstreamGets,httpStatus,...authTiming,serverOccurredAt:new Date(checkedAt).toISOString(),
        status:'verified',eligible:snapshot.members.length,durationMs:checkedAt-startedAt}));}catch{}
      return cache.get(classId);
    }catch(error){
      try{logger?.warn?.(JSON.stringify({type:'progress_log_read',operation:'portal_class_roster',
        classId,background,upstreamGets,httpStatus,...authTiming,serverOccurredAt:new Date(clock()).toISOString(),
        durationMs:clock()-startedAt,status:'unavailable',reason:error.code||'PORTAL_ROSTER_UNAVAILABLE'}));}catch{}
      throw error.code?.startsWith('PORTAL_ROSTER_')?error:unavailable();
    }
  }
  return (classId,{fresh=false,background=false}={})=>{
    if(!id(classId))throw unavailable('PORTAL_ROSTER_SCOPE_INVALID');
    const previous=cache.get(classId);
    if(!fresh&&previous&&clock()-Date.parse(previous.checkedAt)<ttlMs)return Promise.resolve(previous);
    if(!pending.has(classId))pending.set(classId,read(classId,background===true).finally(()=>pending.delete(classId)));
    return pending.get(classId);
  };
}
