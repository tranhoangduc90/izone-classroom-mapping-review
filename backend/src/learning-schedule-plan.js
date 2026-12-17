import { createHash } from 'node:crypto';

// Nhận lịch ERP, đếm buổi hợp lệ theo ngày/giờ và giữ bản chốt cũ chỉ để đối chiếu.
// Buổi hủy không có số; nguồn mơ hồ không được tự ghép hoặc ghi điểm danh.
export function scheduleFingerprint(classId, sessions) {
  return createHash('sha256').update(JSON.stringify([String(classId),
    sessions.map(s => [s.erpSessionId, s.date, s.startsAt, s.endsAt, s.statusCode])])).digest('hex');
}

export function isScheduleStart(value) {
  if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u.test(value))return false;
  const utc=value.replace(' ','T'),timestamp=Date.parse(utc+'Z');
  return Number.isFinite(timestamp)&&new Date(timestamp).toISOString().slice(0,19)===utc;
}

// Portal labels 4 as HOLIDAY and 5 as DELETED. Keep both in the source fingerprint, without a lesson ordinal.
export function isNonTeachingScheduleStatus(status) {
  return status === 2 || status === 4 || status === 5;
}

export function isKnownScheduleStatus(status) {
  return status === 0 || status === 1 || isNonTeachingScheduleStatus(status);
}

export function decorateSchedule(classId, schedule, confirmedDates = []) {
  const ids = new Set(), starts = new Set();
  const confirmed = new Map(confirmedDates.filter(s => s.erpSessionId).map(s => [s.erpSessionId, s.sessionNumber]));
  let ambiguous = false;
  for (const s of schedule.sessions) {
    const validTime = isScheduleStart(s.startsAt);
    if (ids.has(s.erpSessionId) || ([0, 1].includes(s.statusCode) && starts.has(s.startsAt))
      || !/^[1-9]\d*$/.test(s.erpSessionId) || !isKnownScheduleStatus(s.statusCode) || !validTime) ambiguous = true;
    ids.add(s.erpSessionId);
    if ([0, 1].includes(s.statusCode)) starts.add(s.startsAt);
  }
  const ordered = [...schedule.sessions].sort((a,b) => a.startsAt.localeCompare(b.startsAt)
    || String(a.erpSessionId).localeCompare(String(b.erpSessionId)));
  let validOrdinal = 0;
  return { ...schedule, fingerprint: scheduleFingerprint(classId, ordered),
    orderSource: 'erp_valid_session_ordinal_v1', ambiguous,
    sessions: ordered.map(s => ({ ...s,
      erpSessionNumber: [0, 1].includes(s.statusCode) ? (++validOrdinal) : null,
      previouslyConfirmedNumber: confirmed.get(s.erpSessionId) || null,
      numberSource: 'erp_valid_session_ordinal',
      proposalEligible: !ambiguous && [0,1].includes(s.statusCode)
    })) };
}

export function matchesConfirmedScheduleSlot(confirmed, schedule, baseline) {
  if (!confirmed?.erpSessionId || schedule.ambiguous) return false;
  const current = schedule.sessions.find(row => row.erpSessionId === confirmed.erpSessionId);
  return Boolean(current && [0, 1].includes(current.statusCode));
}
