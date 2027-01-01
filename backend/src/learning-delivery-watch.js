import {deliveryReadiness,portalStart,retryIntervals} from './learning-delivery-readiness.js';

// One background consumer. No calls to publish, auto-enrol, attendance or outbox.
export function createDeliveryWatch({list,inspect,verify,emit,clock=Date.now}){
  const states=new Map(),known=new Map();
  let running=false,closed=false;
  function report(key,info,status,detail={}){
    const old=states.get(key)||{};
    const signature=[status,detail.code,info.stage,info.startsAt].join('|');
    const changed=old.signature!==signature;
    const failure=status==='blocked';
    const attempts=failure?(old.attempts||0)+1:0;
    const delay=failure?retryIntervals[attempts-1]:null;
    const next=delay?clock()+delay:Infinity;
    states.set(key,{signature,stage:info.stage,startsAt:info.startsAt,status,attempts,next,at:clock()});
    if(changed||failure&&attempts<=4){
      emit({...info,...detail,status:!failure&&old.status==='blocked'?'recovered':status,
        attempt:attempts,nextCheckAt:Number.isFinite(next)?new Date(next).toISOString():null});
    }
  }
  // Prior schedules are for warnings only. They never authorize assignments or mark a class ready.
  function unavailable(id){
    for(const info of known.get(id)||[]){
      const key=id+':'+info.sessionId, old=states.get(key);
      const left=portalStart(info.startsAt)-clock();
      if(left>=0&&left<=30*60000&&old?.status!=='assigned'&&
          !(old?.status==='blocked'&&old.stage==='final'))
        report(key,{...info,stage:'final'},'blocked',{code:'CLASS_OR_SCHEDULE_UNAVAILABLE'});
    }
  }
  async function run(){
    if(closed||running)return;
    running=true;
    try{
      const classes=await list();
      if(!classes.length)throw Error('EMPTY_DIRECTORY');
      const active=new Set(classes.map(c=>c.class_id));
      for(const id of known.keys())if(!active.has(id))known.delete(id);
      if(states.get('directory')?.status==='blocked')report('directory',{},'ready');
      for(const entry of classes){
        if(closed)return;
        const {class_id:classId,class_name:className}=entry;
        const base={classId,className};
        let view;
        try{
          const prior=states.get(classId);
          if(prior?.status==='blocked'&&clock()<Math.min(prior.next,prior.at+30*60000)){unavailable(classId);continue;}
          view=await inspect(entry);
          if(states.get(classId)?.status==='blocked')report(classId,base,'ready');
        }catch{
          unavailable(classId);
          report(classId,base,'blocked',{code:'CLASS_OR_SCHEDULE_UNAVAILABLE'});
          continue;
        }
        known.set(classId,[]);
        for(const slot of view.sessions){
          if(closed)return;
          const now=clock(),start=portalStart(slot.startsAt);
          if(start-now>24*3600000)continue;
          const plan=deliveryReadiness({now,startsAt:slot.startsAt,checkedAt:view.checkedAt});
          if(!plan)continue;
          const key=classId+':'+slot.erpSessionId,previous=states.get(key);
          const info={...base,sessionId:slot.erpSessionId,sessionNumber:slot.erpSessionNumber,
            startsAt:slot.startsAt,stage:plan.stage,reason:plan.reason,sourceCheckedAt:view.checkedAt,liveCheckedAt:view.liveAt};
          known.get(classId).push(info);
          const changed=previous?.startsAt!==slot.startsAt||previous?.stage!==plan.stage||
            (previous?.status==='assigned'&&!slot.booked);
          if(slot.booked){if(previous?.status!=='assigned')report(key,info,'assigned');continue;}
          if(!plan.check&&!previous)continue;
          if(!changed&&now<previous.next&&!(previous.status==='blocked'&&
            (Date.parse(view.liveAt||view.checkedAt)>previous.at||now-previous.at>=5*60000&&plan.stage==='final')))continue;
          try{
            if(!slot.proposalEligible)throw Object.assign(Error(),{code:'SCHEDULE_REVIEW'});
            if(!view.authorized)throw Object.assign(Error(),{code:'TEACHER_ACCESS_UNVERIFIED'});
            const count=await verify(classId);
            if(!Number.isSafeInteger(count)||count<1)throw Object.assign(Error(),{code:'EMPTY_ROSTER'});
            report(key,info,'ready',{count});
          }catch(error){
            const code=/^[A-Z_]{3,64}$/.test(error.code)?error.code:'ROSTER_UNAVAILABLE';
            report(key,info,'blocked',{code});
          }
        }
      }
      for(const [key,state] of states)if(clock()-state.at>48*3600000)states.delete(key);
    }catch{
      for(const id of known.keys())unavailable(id);
      report('directory',{},'blocked',{code:'DIRECTORY_UNAVAILABLE'});}
    finally{running=false;}
  }
  return {run,close(){closed=true;}};
}

// Cache only background schedule reads. Discard the cache at each checkpoint.
export function backgroundSchedules(read,clock=Date.now){
  const cache=new Map();
  return async id=>{
    const now=clock(),hit=cache.get(id);
    if(hit&&now<hit.until)return hit.value;
    cache.delete(id);
    const value=await read(id);
    let until=now+15*60000;
    for(const slot of value.sessions){
      const start=portalStart(slot.startsAt);
      if(!Number.isFinite(start))throw Error('SCHEDULE_UNAVAILABLE');
      if(start>=now&&start-now<=6*3600000)until=Math.min(until,now+5*60000);
      for(const minutes of [1440,360,120,30]){
        const boundary=start-minutes*60000;
        if(boundary>now)until=Math.min(until,boundary);
      }
    }
    for(const [key,item] of cache)if(item.until<=now)cache.delete(key);
    cache.set(id,{value,until});
    return value;
  };
}
