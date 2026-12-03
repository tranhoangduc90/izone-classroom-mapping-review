import { readPortalCommentBindings } from './learning-comment-portal-session.js';
import {assignmentPortalSchedule,occupiedPortalTargetsSql,portalAssignmentTargets,isPortalAssignmentOccupied}
  from './learning-portal-assignment-schedule.js';

// Tuyến cũ dùng mốc Portal đã xác nhận của kế hoạch và không suy một ID mới từ số buổi.
export async function legacyPortalDelivery(database,reader,classId,sessionNumber,fail){
  if(!reader)throw fail('ERP_SCHEDULE_UNAVAILABLE','Chưa đọc được lịch Portal. Hãy thử lại.',503);
  await database.query('INSERT INTO learning.form_draft_class_lock VALUES($1::bigint) ON CONFLICT DO NOTHING',[classId]);
  await database.query('SELECT erp_course_class_id FROM learning.form_draft_class_lock WHERE erp_course_class_id=$1::bigint FOR UPDATE',[classId]);
  const {rows:[row]}=await database.query(`SELECT plan.session_dates,
      (SELECT change.erp_snapshot FROM learning.journey_plan_change change WHERE change.class_id=$1::bigint ORDER BY change.id DESC LIMIT 1) AS snapshot
    FROM learning.class_journey_plan plan WHERE plan.erp_course_class_id=$1::bigint`,[classId]);
  const confirmed=row?.session_dates?.find(item=>Number(item.sessionNumber)===Number(sessionNumber));
  const prior=row?.snapshot?.sessions?.find(item=>String(item.erpSessionId)===String(confirmed?.erpSessionId));
  if(!confirmed?.erpSessionId||!prior?.startsAt)throw fail('ERP_SESSION_NOT_CONFIRMED',
    'Chọn lớp và mã buổi Portal trong Giao bài để xác nhận đúng đích.',409);
  let schedule;
  try{
    schedule=assignmentPortalSchedule(String(classId),await reader(String(classId),{fresh:true,allowEmpty:true}),{portalFirst:true});
  }catch{throw fail('ERP_SCHEDULE_UNAVAILABLE','Chưa đọc được lịch Portal. Hãy thử lại.',503);}
  const slot=portalAssignmentTargets(schedule).find(item=>item.erpSessionNumber===Number(sessionNumber));
  if(slot?.erpSessionId!==String(confirmed.erpSessionId)||slot.date!==confirmed.date||slot.startsAt!==prior.startsAt)
    throw fail('ERP_SESSION_REVIEW_REQUIRED','Buổi Portal đã đổi mã, thứ tự hoặc giờ. Hãy chọn lại trong Giao bài.',409);
  const held=await readPortalCommentBindings(database,classId);
  if(held.some(binding=>binding.portal_session_id===slot.erpSessionId
    ?Number(binding.session_number)!==Number(sessionNumber)
    :Number(binding.session_number)===Number(sessionNumber)))
    throw fail('ASSIGNMENT_SESSION_CONFLICT','Số lưu của buổi đã được ghim. Hãy mở Giao bài để chọn đúng mã buổi.',409);
  const booked=(await database.query(occupiedPortalTargetsSql,[classId])).rows;
  if(isPortalAssignmentOccupied(booked,slot,true)||booked.some(item=>Number(item.session_number)===Number(sessionNumber)))
    throw fail('ASSIGNMENT_SESSION_CONFLICT','Đích hoặc vị trí lưu đã có phiếu. Hãy mở Giao bài để chọn đúng buổi.',409);
  return {id:slot.erpSessionId,startsAt:slot.startsAt,attendanceFingerprint:schedule.attendanceFingerprint};
}

export async function pinLegacyPortalDelivery(database,assignmentId,target){
  if(target)await database.query(`INSERT INTO learning.form_assignment_portal_target
    (assignment_id,portal_session_id,starts_at,attendance_fingerprint) VALUES($1::uuid,$2::bigint,$3,$4)`,
    [assignmentId,target.id,target.startsAt,target.attendanceFingerprint]);
}
