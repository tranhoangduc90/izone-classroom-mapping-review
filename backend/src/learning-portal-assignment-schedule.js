import {applyPortalSubmissionWindow} from './learning-portal-window.js';
import { readFile } from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {portalContext} from './learning-portal-context.js';
import { decorateSchedule, isKnownScheduleStatus, isNonTeachingScheduleStatus, isScheduleStart } from './learning-schedule-plan.js';

const normalizeTime = value => typeof value === 'string' ? value.replace('T', ' ') : '';
const portalBase = 'https://gateway.izone.edu.vn/portal/v1/course-classes/';
const tokenUrl = 'https://accounts.izone.edu.vn/realms/izone/protocol/openid-connect/token';
const tokenErrors = new Set(['invalid_grant', 'invalid_client', 'unauthorized_client', 'unsupported_grant_type']);
const jwtPattern = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u;
const unavailable = () => Error('PORTAL_SCHEDULE_UNAVAILABLE');

function logFailure(logger, operation, reason, response, classId) {
  const requestId = ['x-request-id', 'x-correlation-id', 'cf-ray']
    .map(name => response?.headers.get(name))
    .find(value => value && /^[A-Za-z0-9-]{1,100}$/u.test(value));
  logger?.warn?.(JSON.stringify({ type: 'progress_log_read', operation, status: 'failed',
    classId, httpStatus: response?.status, requestId, reason, serverOccurredAt: new Date().toISOString() }));
}

const transient = new Set(['dns','connection','timeout','request_failed','upstream_5xx']);
const pauses = [1000,2000,4000,8000,15000,30000,60000];
function networkReason(error) {
  const code = String(error?.cause?.code ?? error?.code ?? '');
  if (['TimeoutError','AbortError'].includes(error?.name) || /TIMEOUT|ETIMEDOUT/.test(code)) return 'timeout';
  if (['ENOTFOUND','EAI_AGAIN','EAI_FAIL'].includes(code)) return 'dns';
  if (/TLS|CERT|SSL|SELF_SIGNED/.test(code)) return 'tls';
  if (/^ECONN|^ENET|^EHOST|^EPIPE|^UND_ERR_SOCKET/.test(code)) return 'connection';
  return 'request_failed';
}
function advertisedDelay(response, at) {
  const value = response?.headers?.get?.('retry-after')?.trim() || '';
  const ms = /^\d+$/u.test(value) ? Number(value)*1000 : Date.parse(value)-at;
  return Number.isFinite(ms) ? Math.max(1000,ms) : 15000;
}

// A JWT hint may shorten, never extend, the lifetime reported by the provider.
function deadline(token, seconds, startedAt) {
  const ms = Number.isFinite(seconds) ? Math.max(0,seconds*1000) : 0;
  let expires = startedAt+ms;
  try {
    const {exp} = JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8'));
    if (Number.isFinite(exp)) expires = Math.min(expires,exp*1000);
  } catch { /* Keep the provider lifetime when the JWT has no readable expiry. */ }
  const ttl = expires-startedAt;
  const safeUntil = expires-Math.min(30000,ttl/2);
  return {safeUntil,refreshAt:safeUntil-Math.min(20000,ttl/6),expires};
}

export function createPortalTokenReader({
  credentialsFile, fetchImpl = fetch, logger, now = Date.now, random = Math.random,
  wait = delay, recovery = process.env.LEARNING_PORTAL_TOKEN_RECOVERY !== '0',
  earlyRefresh = process.env.LEARNING_PORTAL_TOKEN_EARLY_REFRESH !== '0'
}) {
  let saved, pending, lastFailure;
  let failures = 0;
  const rejected = new Map();
  // A response can arrive after an early refresh has replaced the token.
  const issuedUntil = new Map();
  function prune(nowMs) {
    for (const cache of [issuedUntil,rejected])
      for (const [key,expires] of cache) if (expires<=nowMs) cache.delete(key);
  }
  const tick = () => Math.max(0,now());
  const usable = () => saved && saved.safeUntil > tick() && !rejected.has(saved.token);
  function failure() {
    const error = unavailable();
    if (lastFailure) Object.assign(error,{retryAt:lastFailure.retryAt,tokenTrace:lastFailure.trace,
      ...(lastFailure.status===429 ? {httpStatus:429} : {})});
    return error;
  }
  async function signIn(timeout) {
    let credentials;
    try { credentials = JSON.parse(await readFile(credentialsFile,'utf8')); }
    catch { return {reason:'credentials_unreadable'}; }
    const {username,password,clientId='lms'} = credentials ?? {};
    if (![username,password,clientId].every(v=>typeof v==='string' && v.trim())) {
      return {reason:'credentials_invalid'};
    }
    let response, payload;
    const startedAt = tick();
    try {
      response = await fetchImpl(tokenUrl,{
        method:'POST',headers:{Accept:'application/json'},
        body:new URLSearchParams({grant_type:'password',client_id:clientId,username,password}),
        redirect:'error',signal:AbortSignal.timeout(timeout)
      });
      payload = await response.json();
    } catch (error) {
      if (!response || response.ok) return {response,reason:error instanceof SyntaxError?'invalid_json':networkReason(error)};
    }
    if (!response.ok) {
      return {response,reason:tokenErrors.has(payload?.error)?payload.error:'upstream_http_error'};
    }
    const token = payload?.access_token;
    if (typeof token !== 'string' || !jwtPattern.test(token)) return {response,reason:'invalid_token_response'};
    prune(tick());
    const limit = deadline(token,payload.expires_in,startedAt);
    if (!Number.isFinite(limit.safeUntil) || limit.safeUntil<=tick() || rejected.has(token)) {
      return {response,reason:'invalid_token_lifetime'};
    }
    return {response,value:{token,...limit}};
  }
  async function refresh(flight) {
    const end = tick()+8000;
    for (let attempt=1; attempt<=2; attempt++) {
      const started = tick();
      if (started>=end) throw failure();
      const {response,reason,value} = await signIn(Math.max(1,Math.floor(end-started)));
      const finished = tick(), status = response?.status;
      const kind = reason==='upstream_http_error' && status>=500 ? 'upstream_5xx' : reason;
      let retryInMs=0;
      if (value) {
        issuedUntil.set(value.token,value.expires);
        saved={...value,trace:flight.trace};
        lastFailure=null;
        failures=0;
      } else {
        failures++;
        const pause = pauses[Math.min(failures-1,pauses.length-1)];
        retryInMs = status===429 ? Math.max(recovery?0:60000,advertisedDelay(response,finished)) : !recovery ? 60000
          : transient.has(kind) ? pause+Math.floor(random()*Math.min(pause/5,500)) : 60000;
        if (status===401 || status===403 || tokenErrors.has(reason)) saved=undefined;
        lastFailure={retryAt:finished+retryInMs,trace:flight.trace,status};
        try { logFailure(logger,'portal_schedule_token',reason,response); } catch { /* Ignore a failed sink. */ }
      }
      try {
        logger?.info?.(JSON.stringify({type:'progress_log_read',operation:'portal_token_refresh',
          correlation:portalContext()?.correlation,tokenTrace:flight.trace,status:value?'ok':'failed',
          httpStatus:status,reason,attempt,waiters:flight.waiters,background:flight.background,
          durationMs:Math.max(0,finished-started),retryInMs,failures,serverOccurredAt:new Date(finished).toISOString()}));
      } catch { /* Do not fail an authorized read for diagnostics. */ }
      if (value) return;
      if (!recovery || flight.background || !transient.has(kind) || attempt===2 || finished+retryInMs+1000>end) break;
      await wait(retryInMs);
    }
    throw failure();
  }
  function start(background) {
    const flight = {trace:randomUUID(),waiters:0,background};
    pending=flight;
    flight.promise=refresh(flight).finally(()=>{ if (pending===flight) pending=undefined; });
    return flight;
  }
  return {
    async get({background=false,timing}={}) {
      const started=tick();
      let trace,source='cache';
      try {
        if (usable()) {
          trace=saved.trace;
          if (recovery && earlyRefresh && started>=saved.refreshAt && !pending && !(lastFailure?.retryAt>started)) {
            void start(true).promise.catch(()=>{});
          }
          return saved.token;
        }
        if (!pending && (!credentialsFile || lastFailure?.retryAt>started)) {
          trace=lastFailure?.trace;source='backoff';throw failure();
        }
        source=pending?'shared':'request';
        const flight=pending || start(background);
        trace=flight.trace;
        flight.waiters++;
        await flight.promise;
        if (!usable()) throw failure();
        return saved.token;
      } finally {
        const detail={tokenTrace:trace,tokenSource:source,tokenWaitMs:Math.max(0,tick()-started),
          tokenRetryMs:Math.max(0,(lastFailure?.retryAt||0)-tick())};
        if (timing) Object.assign(timing,detail);
        if (portalContext()) Object.assign(portalContext(),detail);
      }
    },
    invalidate(token) {
      prune(tick());
      if (issuedUntil.has(token)) rejected.set(token,issuedUntil.get(token));
      if (saved?.token===token) saved=undefined;
    }
  };
}

// Portal supplies the ID, start and status. A faulty end time is kept in the
// attendance fingerprint, but does not change the identity or order of a lesson.
export function createPortalAssignmentScheduleReader({
  credentialsFile, fetchImpl = fetch, logger, tokenReader, now=Date.now
} = {}) {
  const auth = tokenReader ?? createPortalTokenReader({ credentialsFile, fetchImpl, logger });
  let retryAt=0;
  const limited=()=>Object.assign(unavailable(),{httpStatus:429,retryAt});
  return async (classId, {sourceTiming,background=false}={}) => {
    if(sourceTiming)sourceTiming.upstreamGets=0;
    if (!/^[1-9]\d{0,17}$/u.test(classId)) throw Error('PORTAL_CLASS_INVALID');
    if(now()<retryAt)throw limited();
    const token = await auth.get({background,timing:sourceTiming});
    let response;
    try {
      if(sourceTiming)sourceTiming.upstreamGets++;
      response = await fetchImpl(portalBase + classId + '/class-sessions', {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        redirect: 'error', signal: AbortSignal.timeout(12000)
      });
    } catch {
      logFailure(logger, 'portal_schedule_read', 'request_failed', undefined, classId);
      throw unavailable();
    }
    if(sourceTiming)sourceTiming.httpStatus=response.status;
    if (!response.ok) {
      if (response.status === 401) auth.invalidate(token);
      logFailure(logger, 'portal_schedule_read', 'upstream_http_error', response, classId);
      if(response.status===429){
        const raw=response.headers.get('retry-after')||'';
        const ms=/^\d+$/.test(raw)?Number(raw)*1000:Date.parse(raw)-now();
        retryAt=Math.max(retryAt,now()+(Number.isFinite(ms)?Math.max(1000,ms):5000));
        throw limited();
      }
      throw unavailable();
    }
    const payload = await response.json();
    const rows = Array.isArray(payload) ? payload : payload?.data;
    if (!Array.isArray(rows) || rows.length > 200 || rows.some(row => String(row?.course_class_id) !== classId)) {
      throw Error('PORTAL_SCHEDULE_CLASS_MISMATCH');
    }
    const sessions = rows.map(row => {
      const startsAt = normalizeTime(row.session_start_datetime);
      const status = row.status;
      return { erpSessionId: String(row.class_session_id), startsAt, endsAt: normalizeTime(row.session_end_datetime),
        date: startsAt.slice(0, 10), statusCode: status == null || status === '' ? null : Number(status) };
    });
    return { classId, sessions };
  };
}

export function assignmentPortalSchedule(classId, raw, {portalFirst=false} = {}) {
  const schedule = decorateSchedule(classId, raw);
  if(portalFirst&&schedule.ambiguous){
    const countsById=new Map(),countsByStart=new Map();
    for(const slot of schedule.sessions){
      countsById.set(slot.erpSessionId,(countsById.get(slot.erpSessionId)||0)+1);
      if([0,1].includes(slot.statusCode))
        countsByStart.set(slot.startsAt,(countsByStart.get(slot.startsAt)||0)+1);
    }
    // A historical unknown status can change all later ordinals, but it cannot change the earlier ones.
    const unordered=schedule.sessions.some(slot=>!isScheduleStart(slot.startsAt));
    let unsafe=unordered;
    schedule.sessions=schedule.sessions.map(slot=>{
      if(countsById.get(slot.erpSessionId)>1||!(/^[1-9]\d*$/u.test(slot.erpSessionId))
        ||[0,1].includes(slot.statusCode)&&countsByStart.get(slot.startsAt)>1||!isKnownScheduleStatus(slot.statusCode))
        unsafe=true;
      return {...slot,proposalEligible:!unsafe&&[0,1].includes(slot.statusCode)};
    });
  }
  // Attendance uses the Portal response order as the tie-breaker for equal starts.
  const attendanceRows=[...raw.sessions].sort((a,b)=>a.startsAt.localeCompare(b.startsAt));
  return { ...schedule, attendanceFingerprint: JSON.stringify([classId,
    attendanceRows.map(row => [row.erpSessionId, row.startsAt, row.endsAt, row.statusCode])]) };
}

export function portalAssignmentTargets(schedule) {
  return schedule.sessions.filter(row => row.proposalEligible && row.erpSessionNumber <= 100);
}

export function isPortalAssignmentOccupied(rows, slot, portalFirst = false) {
  return rows.some(row => row.portal_session_id === slot.erpSessionId
    || ((!portalFirst || !row.portal_session_id) && Number(row.session_number) === slot.erpSessionNumber));
}

// Keep persisted session numbers unique for existing detail, comments and attendance lookups.
export function portalAssignmentStorageNumber(slot, reserved) {
  const blocked = new Set(reserved.filter(row => row.portal_session_id !== slot.erpSessionId || row.fixed)
    .map(row => Number(row.session_number)));
  const planned = reserved.find(row => row.portal_session_id === slot.erpSessionId && !row.fixed);
  for (const candidate of [Number(planned?.session_number), slot.erpSessionNumber]) {
    if (candidate >= 1 && candidate <= 100 && !blocked.has(candidate)) return candidate;
  }
  // Put a displaced lookup number at the end of the supported range so later lessons can use their usual numbers.
  for (let candidate = 100; candidate >= 1; candidate--) if (!blocked.has(candidate)) return candidate;
  return null;
}

export function portalCalendar(schedule, planDates = [], booked = []) {
  const links=new Map(planDates.filter(item=>item.erpSessionId).map(item=>[item.sessionNumber,item.erpSessionId]));
  const planned=new Map(links),historyConflicts=new Set(),commentSlots=new Map();
  const occupied=new Map();
  for(const item of booked){
    const key=Number(item.session_number);
    // History metadata never changes a storage number, attendance binding or submission window.
    if(planned.has(key)&&planned.get(key)!==item.portal_session_id||item.comment_conflict)historyConflicts.add(key);
    if(item.comment_slot)commentSlots.set(key,item.comment_slot);
    if(occupied.has(key)&&occupied.get(key)!==item.portal_session_id)occupied.set(key,null);
    else if(!occupied.has(key))occupied.set(key,item.portal_session_id);
  }
  for(const [key,id] of occupied)if(id)links.set(key,id);else links.delete(key);
  const conflicts=new Set(booked.filter(row=>row.portal_target_conflict).map(row=>Number(row.session_number)));
  const occurrences=new Map();
  for(const slot of schedule.sessions)occurrences.set(slot.erpSessionId,(occurrences.get(slot.erpSessionId)||0)+1);
  const distinct=new Map(schedule.sessions.map(slot=>[slot.erpSessionId,slot]));
  return {version:schedule.fingerprint,checkedAt:schedule.scheduleCheckedAt,refreshInMs:schedule.scheduleRefreshInMs,
    links:[...links].sort(([a],[b])=>a-b).map(([storageSessionNumber,id])=>({storageSessionNumber,id,
      ...(conflicts.has(storageSessionNumber)?{reviewRequired:true}:{}),
      ...(historyConflicts.has(storageSessionNumber)?{historyConflict:true}:{}),
      ...(commentSlots.has(storageSessionNumber)?{commentSlot:commentSlots.get(storageSessionNumber)}:{})})),
    ...(schedule.ambiguous?{ambiguous:true}:{}),
    stale:schedule.scheduleStale===true,entries:[...distinct.values()].map(slot=>({
      id:slot.erpSessionId,sessionNumber:slot.proposalEligible?slot.erpSessionNumber:null,startsAt:slot.startsAt,
      date:slot.date,status:occurrences.get(slot.erpSessionId)>1?'needs_review':
        isNonTeachingScheduleStatus(slot.statusCode)?'cancelled':slot.proposalEligible?'active':'needs_review'
    }))};
}

export function projectPortalJourney(view, schedule, planDates, booked, today, {applyWindow=false}={}) {
  const byId = new Map(schedule.sessions.map(slot => [slot.erpSessionId,slot]));
  const calendar=portalCalendar(schedule,planDates,booked);
  const byNumber=new Map(calendar.links.map(item=>[item.storageSessionNumber,item.id]));
  const linked = new Set();
  const sessions = view.sessions.map(session => {
    const id = byNumber.get(session.sessionNumber);
    if (!id) return {...session,portalSessionNumber:null,scheduleStatus:'needs_review'};
    const latest = byId.get(id);
    const binding=booked.find(item=>Number(item.session_number)===session.sessionNumber&&item.portal_session_id===id);
    const storedDate=binding?.stored_starts_at?.slice(0,10)||session.sessionDate;
    const storedStart=binding?.stored_starts_at?.slice(11)||session.sessionStartTime;
    const needsReview=Boolean(binding?.portal_target_conflict);
    const confirmed=latest?.proposalEligible&&!needsReview;
    const cancelled=isNonTeachingScheduleStatus(latest?.statusCode)&&!needsReview;
    // Keep action keys scoped to the stored lesson, including when its current Portal number has changed.
    linked.add(id);
    return { ...session, erpSessionId:id, portalSessionNumber:confirmed?latest.erpSessionNumber:null,
      ...(applyWindow&&session.submissionWindow?{submissionWindow:applyPortalSubmissionWindow(
        session.submissionWindow,needsReview?{...schedule,sessions:[]}:schedule,id)}:{}),
      ...(binding?.stored_starts_at?{historicalSessionDate:storedDate,historicalSessionStartTime:storedStart}:{}),
      sessionDate:confirmed?latest.date:storedDate||latest?.date,
      sessionStartTime:confirmed?latest.startsAt.slice(11):storedStart||latest?.startsAt.slice(11),
      future:!cancelled&&Boolean(latest?.date && latest.date>today),
      scheduleStatus:cancelled?'cancelled':!confirmed?'needs_review':schedule.scheduleStale?'temporarily_unavailable':'connected' };
  });
  calendar.entries=calendar.entries.map(entry=>({...entry,linked:linked.has(entry.id)}));
  const total=calendar.entries.filter(entry=>entry.status==='active').length;
  const activeSummary=schedule.ambiguous?{}:{
    ...(view.totalSessions===undefined?{}:{totalSessions:total,planOutdated:false}),
    ...(view.summary?{summary:{...view.summary,totalSessions:total},
      coverage:{...view.coverage,schedule:'portal',plannedSessions:total,planOutdated:false}}:{})
  };
  return { ...view,...activeSummary,sessions,scheduleStatus:schedule.scheduleStale?'temporarily_unavailable':schedule.ambiguous?'needs_review':'connected',
    portalSchedule:calendar };
}

export const reservedPortalStorageNumbersSql = `SELECT assignment.session_number,target.portal_session_id::text,true AS fixed,assignment.status AS assignment_status
  FROM learning.form_assignment AS assignment
  LEFT JOIN learning.form_assignment_portal_target AS target ON target.assignment_id=assignment.id
  WHERE assignment.erp_course_class_id=$1::bigint
  UNION ALL SELECT (item->>'sessionNumber')::integer,item->>'erpSessionId',false,NULL::text
    FROM learning.class_journey_plan plan, LATERAL jsonb_array_elements(plan.session_dates) item
    WHERE plan.erp_course_class_id=$1::bigint
  UNION ALL SELECT session_number,NULL,true,NULL::text FROM learning.student_session_comment
    WHERE erp_course_class_id=$1::bigint
  UNION ALL SELECT session_number,NULL,true,NULL::text FROM learning.teacher_session_comment_draft
    WHERE erp_course_class_id=$1::bigint`;

export const occupiedPortalTargetsSql = `SELECT a.session_number,target.starts_at AS stored_starts_at,
  (COALESCE(binding.review_required,false) OR (target.portal_session_id IS NOT NULL
    AND binding.target_session_id IS NOT NULL AND target.portal_session_id<>binding.target_session_id)) AS portal_target_conflict,
  COALESCE(target.portal_session_id::text,binding.target_session_id::text,
    (SELECT item->>'erpSessionId' FROM jsonb_array_elements(plan.session_dates) item
     WHERE item->>'sessionNumber'=a.session_number::text LIMIT 1)) AS portal_session_id
  FROM learning.form_assignment a
  LEFT JOIN learning.form_assignment_portal_target target ON target.assignment_id=a.id
  LEFT JOIN learning.portal_attendance_binding binding ON binding.assignment_id=a.id
  LEFT JOIN learning.class_journey_plan plan ON plan.erp_course_class_id=a.erp_course_class_id
  WHERE a.erp_course_class_id=$1::bigint AND a.status IN ('published','closed')`;

// Đếm số buổi có nhiều số lưu đã xác nhận cùng đích trong một lịch.
// Không trả lại mã buổi, số lưu hay nội dung. Không dùng số đo này để chọn đích ghi.
export function calendarCounts(calendar){
  if(!calendar||!Array.isArray(calendar.links)||!Array.isArray(calendar.entries))return {};
  if(calendar.ambiguous||calendar.stale)return {historyState:'unverified'};
  const active=new Set(calendar.entries.filter(e=>e.status==='active'&&e.id&&e.sessionNumber>0).map(e=>String(e.id)));
  const rows=new Map(),conflicts=new Set();
  for(const l of calendar.links){
    const n=l.storageSessionNumber;
    if(!Number.isInteger(n)||n<1)continue;
    if(l.reviewRequired||l.historyConflict||rows.has(n))conflicts.add(n);
    rows.set(n,String(l.id));
  }
  const seen=new Set(),repeated=new Set();
  for(const [number,id] of rows){
    if(conflicts.has(number)||!active.has(id))continue;
    if(seen.has(id))repeated.add(id);
    seen.add(id);
  }
  return {historyState:'observed',linkedHistoryGroups:repeated.size,historyConflicts:conflicts.size};
}
