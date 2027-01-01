import {deliveryStage} from './learning-delivery-stage.js';
import {createDeliveryWatch,backgroundSchedules} from './learning-delivery-watch.js';
import {deliveryRosterSource} from './learning-delivery-roster.js';
import {assignmentPortalSchedule,occupiedPortalTargetsSql,isPortalAssignmentOccupied} from './learning-portal-assignment-schedule.js';
import {buildTeacherClassAccessPredicate} from './teacher-class-access-sql.js';

const rights=buildTeacherClassAccessPredicate({reviewerEmailSql:'account.email',classIdSql:'course.erp_course_class_id'});
const readinessSql=`SELECT EXISTS(
  SELECT 1 FROM mapping.classroom_course_mapping course
  JOIN mapping.reviewer_account account ON account.status='active'
  WHERE course.erp_course_class_id=$1::bigint AND ${rights}
) AS authorized, (SELECT checked_at FROM learning.progress_log_intraday_roster
  WHERE erp_course_class_id=$1::bigint) AS checked_at,
  (SELECT source_observed_at FROM learning.progress_log_roster_sync
    WHERE erp_course_class_id=$1::bigint AND state='verified') AS sync_at`;

export function startDeliveryMonitor({pool,classPolicy,portalAssignmentReader,classRoster,logger}){
  const scope=deliveryStage().watch;
  if(!scope||scope==='off'||!classPolicy?.deliveryDirectory||!portalAssignmentReader||!classRoster)return;
  const schedules=backgroundSchedules(async id=>{
      const raw=await portalAssignmentReader(id,{background:true,allowEmpty:true});
      const schedule=assignmentPortalSchedule(id,raw,{portalFirst:true});
      if(schedule.scheduleStale||schedule.ambiguous||!schedule.sessions.length)throw Error('SCHEDULE_UNAVAILABLE');
      return schedule;
  });
  const watch=createDeliveryWatch({
    list:async()=>{
      const current=deliveryStage().watch;
      if(!current||current==='off')return [];
      return (await classPolicy.deliveryDirectory()).filter(c=>deliveryRosterSource(c.class_id,c.course_id,current));
    },
    inspect:async({class_id:id})=>{
      const schedule=await schedules(id);
      const {rows:[state]}=await pool.query(readinessSql,[id]);
      const {rows:booked}=await pool.query(occupiedPortalTargetsSql,[id]);
      return {authorized:state.authorized,checkedAt:(state.sync_at||state.checked_at)?.toISOString(),liveAt:state.checked_at?.toISOString(),
        sessions:schedule.sessions.filter(slot=>[0,1].includes(slot.statusCode)).map(slot=>({...slot,
          booked:isPortalAssignmentOccupied(booked,slot,true)}))};
    },
    verify:async id=>{
      await classPolicy.deliveryCheck({fresh:true})(id);
      const roster=await classRoster(id,{fresh:true,background:true});
      return roster.rows.length;
    },
    emit:event=>{
      const level=event.status==='blocked'?'warn':'info';
      logger?.[level]?.(JSON.stringify({type:'progress_log_operation',operation:'delivery_readiness',
        ...event,serverOccurredAt:new Date().toISOString()}));
    }
  });
  const timer=setInterval(watch.run,60000);
  timer.unref();
  void watch.run();
  return {close(){clearInterval(timer);watch.close();}};
}
