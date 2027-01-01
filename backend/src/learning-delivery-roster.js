import {deliveryStage} from './learning-delivery-stage.js';
// Course comes only from deliveryCheck, after class authorization and running-state validation.
export function deliveryRosterSource(classId,courseId,rollout=deliveryStage().live){
  if(!['4','5'].includes(String(courseId))||!/^[1-9]\d{0,17}$/u.test(String(classId)))return;
  if(rollout!=='all'&&!String(rollout||'').split(',').map(id=>id.trim()).includes(String(classId)))return;
  return new Map([[String(classId),'intraday']]);
}

export function rosterProblem(code){
  return ({
    ROSTER_SOURCE_INCOMPLETE:'incomplete',
    ROSTER_READ_SUPERSEDED:'source_changed',
    PROGRESS_ROSTER_IDENTITY_CONFLICT:'identity_conflict',
    ROSTER_SOURCE_UNAVAILABLE:'unavailable'
  })[code]||'verification_failed';
}
