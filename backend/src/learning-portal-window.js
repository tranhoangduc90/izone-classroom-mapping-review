import { isNonTeachingScheduleStatus } from './learning-schedule-plan.js';

// Mã buổi quyết định giờ mở theo Portal. Giờ mở riêng và các loại hạn nhận vẫn lấy từ phiếu.
export function applyPortalSubmissionWindow(window,schedule,id){
  const matching=schedule?.sessions?.filter(slot=>slot.erpSessionId===id)||[];
  const slot=matching.length===1?matching[0]:null;
  const begins=slot?Date.parse(slot.startsAt.replace(' ','T')+'+07:00'):NaN;
  const valid=slot&&[0,1].includes(slot.statusCode)&&Number.isFinite(begins);
  const effectiveOpensAt=window.manualOpensAt||(valid?new Date(begins-300000).toISOString():null);
  const state=!schedule||schedule.scheduleStale?'unavailable':isNonTeachingScheduleStatus(slot?.statusCode)?'cancelled':valid?'active':'needs_review';
  const reason=window.reason||(state==='unavailable'?'schedule_unavailable':
    state!=='active'?'schedule_needs_review':Date.parse(window.serverNow)<Date.parse(effectiveOpensAt)?'not_open':null);
  return {...window,effectiveOpensAt,portalSession:{id,status:state,startsAt:slot?.startsAt||null,
    checkedAt:schedule?.scheduleCheckedAt||null,version:schedule?.fingerprint||null},canSubmit:reason===null,reason};
}
