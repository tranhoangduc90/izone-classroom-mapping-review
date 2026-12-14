import { createScheduleWarmup } from './learning-read-warmup.js';
import { isNonTeachingScheduleStatus } from './learning-schedule-plan.js';

// Nhận bản chốt, lịch ERP và đích điểm danh đã giữ. Giữ số buổi theo ID,
// cập nhật giờ/ngày hiện hành theo cùng ID, giữ bài làm và lịch sử Portal.
export function reconcileJourneySchedule(view, schedule, confirmedDates = [], bindings = [], previousSchedule = null) {
  const confirmed = new Map(confirmedDates.map(s => [Number(s.sessionNumber), s]));
  const pinned = new Map(bindings.map(b => [Number(b.session_number), b]));
  const byId = new Map(schedule.sessions.map(s => [String(s.erpSessionId), s]));
  const beforeById = new Map((previousSchedule?.sessions || []).map(s=>[String(s.erpSessionId),s]));
  const changes = [];
  const sessions = view.sessions.map(session => {
    const prior = confirmed.get(session.sessionNumber);
    const binding = pinned.get(session.sessionNumber);
    const id = binding ? String(binding.target_session_id) : prior?.erpSessionId;
    const current = id ? byId.get(id) : null;
    const date = prior?.date || session.sessionDate || null;
    let status = 'unconfirmed';
    let reason = null;
    if (id) {
      if (schedule.ambiguous) reason = 'ambiguous';
      else if (!current) reason = 'session_missing';
      else if (binding?.review_required) reason = 'attendance_review';
      else if (isNonTeachingScheduleStatus(current.statusCode)) reason = 'cancelled';
      else if (prior?.erpSessionId && prior.erpSessionId !== id) reason = 'binding_conflict';
      status = reason ? 'needs_review' : 'connected';
      if (reason) changes.push({ sessionNumber: session.sessionNumber, reason,
        before: { date, erpSessionId: id },
        after: current ? { date: current.date, erpSessionId: id, statusCode: current.statusCode,
          startsAt: current.startsAt, endsAt: current.endsAt } : null,
        attendanceFrozen: !!(binding?.write_started || binding?.accepted_at) });
    }
    // Buổi đã chốt luôn giữ ngày và số cho tới khi xác nhận, kể cả nguồn lỗi/hủy.
    const confirmedStart=status==='connected'?current:prior?.erpSessionId&&beforeById.get(prior.erpSessionId);
    const displayedDate=status==='connected'?current.date:date;
    const sessionStartTime=confirmedStart?.date===displayedDate
      ?confirmedStart?.startsAt?.match(/^\d{4}-\d{2}-\d{2} (\d{2}:\d{2}:\d{2})$/u)?.[1]:undefined;
    return { ...session, previouslyPlannedDate: date, sessionDate: displayedDate, ...(sessionStartTime?{sessionStartTime}:{}),
      erpSessionId: id || null, scheduleStatus: status };
  });
  const used = new Set(confirmedDates.map(s => s.erpSessionId).filter(Boolean));
  return { ...view, sessions, scheduleStatus: changes.length || schedule.ambiguous ? 'needs_review' : 'connected',
    scheduleChanges: changes, scheduleFingerprint: schedule.fingerprint,
    scheduleCheckedAt: schedule.scheduleCheckedAt || null,
    unassignedErpSessions: schedule.sessions.filter(s => s.proposalEligible && !used.has(s.erpSessionId))
      .map(s => ({ erpSessionId: s.erpSessionId, date: s.date })) };
}

// Chỉ đọc theo lớp, gộp yêu cầu đồng thời, giới hạn số lớp theo dõi.
// Lỗi không biến thành lịch rỗng và không ghi DB; chu kỳ nền mặc định 5 phút.
export function createScheduleMonitor(reader, { classIds = [], intervalMs = 300000,
  cacheMs = 15000, displayCacheMs = 45000, maxClasses = 80, now = Date.now, timers = globalThis,
  cacheFromStart = false,refreshAhead=false,allowed,logger } = {}) {
  if (!reader) return null;
  const cache = new Map(), pending = new Map();
  const backgroundReads=new Set();
  const warmup=refreshAhead?createScheduleWarmup({now,timers,logger,allowed,
    refresh:id=>read(id,{fresh:true,allowEmpty:true,background:true})}):null;
  const watched = [...new Set(classIds.map(String).filter(id => /^[1-9]\d*$/.test(id)))].slice(0, 10);
  function store(id, entry) {
    cache.delete(id);
    cache.set(id,entry);
    if(cache.size>maxClasses)cache.delete(cache.keys().next().value);
  }
  async function read(id, { fresh = false, allowEmpty = false, displayOnly = false, observe, allowStale = false, background = false } = {}) {
    id = String(id);
    const checked = (value, at, stale = false) => {
      if (!allowEmpty && !value.sessions.length) throw Error('ERP_SCHEDULE_INCOMPLETE');
      if (!cacheFromStart && !stale) return value;
      return { ...value, scheduleStale: stale,
        scheduleRefreshInMs: Math.max(0, at + (displayOnly ? displayCacheMs : cacheMs) - now()) };
    };
    const readEntry = entry => {
      if (!entry.error) return checked(entry.value, entry.at);
      if (allowStale && !fresh && entry.value) return checked(entry.value, entry.at, true);
      throw entry.error;
    };
    const saved = cache.get(id);
    if(!background)warmup?.touch(id,saved?.at);
    const ttl=saved?.error&&cacheFromStart?saved.retryMs:displayOnly&&!saved?.error?displayCacheMs:cacheMs;
    if (!fresh && saved && now() - saved.at < ttl) {
      observe?.(saved.error?'error_cache':'hit',now()-saved.at);
      store(id,saved);
      return readEntry(saved);
    }
    if (pending.has(id)) {
      // A foreground verification must be newer than an earlier speculative read.
      if(fresh&&!background&&backgroundReads.has(id)){
        await pending.get(id);
        return read(id,{fresh,allowEmpty,displayOnly,observe,allowStale});
      }
      observe?.('coalesced');
      return readEntry(await pending.get(id));
    }
    observe?.(fresh?'fresh':'miss');
    if(background)backgroundReads.add(id);
    const startedAt = now();
    const request = (async () => {
      try {
        const data = await Promise.resolve().then(()=>reader(id,{background}));
        if ((data.classId !== undefined && String(data.classId) !== id) || !Array.isArray(data.sessions))
          throw new Error('ERP_SCHEDULE_INCOMPLETE');
        const value = { ...data, scheduleCheckedAt: new Date(now()).toISOString() };
        const entry = { value, at: cacheFromStart ? startedAt : now() };
        store(id,entry);
        warmup?.ready(id,entry.at);
        return entry;
      } catch (error) {
        const tick=now();
        const retryMs=Math.max(error?.tokenTrace ? 250 : 2000+Math.floor(Math.random()*3001),Number(error?.retryAt||0)-tick);
        const entry={...saved,error,at:tick,retryMs};
        // A speculative failure cannot invalidate an unexpired, authoritative result.
        if(!(background&&saved&&!saved.error&&tick-saved.at<cacheMs))store(id,entry);
        warmup?.failed(id,error);
        return entry;
      }
      finally { pending.delete(id);backgroundReads.delete(id); }
    })();
    pending.set(id, request);
    return readEntry(await request);
  }
  const poll = async () => {
    // Tuần tự để một lần kiểm nền không dồn request ERP.
    for (const id of watched) try { await read(id, { fresh: true }); } catch { /* UI báo lỗi đọc, giữ bản chốt. */ }
  };
  const timer = watched.length ? timers.setInterval(poll, intervalMs) : null;
  timer?.unref?.();
  if (watched.length) void poll();
  read.close = () => { if (timer) timers.clearInterval(timer);warmup?.close(); };
  if(warmup)read.warm=id=>warmup.touch(String(id),cache.get(String(id))?.at,{upcoming:true});
  read.poll = poll;
  read.status = () => watched.map(id => ({ classId: id, checkedAt: cache.get(id)?.value?.scheduleCheckedAt || null,
      available: Boolean(cache.get(id)?.value?.sessions.length) && !cache.get(id)?.error }));
  return read;
}
