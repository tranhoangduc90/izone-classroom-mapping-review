// The cache still owns validation and expiration. The scheduler only requests early reads.
export function createScheduleWarmup({refresh,now=Date.now,timers=globalThis,allowed=()=>true,
  limit=12,logger}) {
  const watching=new Map();
  let inflight=0,blockedUntil=0,closed=false;
  const gap=id=>20000+Number(id.slice(-3))%6*1000;
  function touch(id,at,{upcoming=false}={}){
    if(closed||!allowed(id)||!/^[1-9]\d{0,17}$/u.test(id))return;
    const tick=now();
    for(const [key,value] of watching)if(value.until<=tick&&!value.busy)watching.delete(key);
    let item=watching.get(id);
    if(!item){
      if(watching.size>=limit){
        if(upcoming)return;
        const idle=[...watching].find(([,row])=>!row.busy&&row.upcoming);
        if(!idle)return;
        watching.delete(idle[0]);
      }
      item={due:at==null&&upcoming?tick+Number(id.slice(-2))%5*1000:(at??tick)+gap(id),
        upcoming,busy:false,failures:0};
      watching.set(id,item);
    }
    if(!upcoming)item.upcoming=false;
    item.until=tick+(upcoming?72000:65000);
  }
  function ready(id,at){
    const item=watching.get(id);
    if(item){item.due=at+gap(id);item.failures=0;}
  }
  function failed(id,error){
    const tick=now();
    if(error?.httpStatus===429 || error?.tokenTrace)blockedUntil=Math.max(blockedUntil,error.retryAt||tick+5000);
    const item=watching.get(id);
    if(item){
      item.failures++;
      item.due=Math.max(blockedUntil,tick+Math.min(60000,4000*2**Math.min(4,item.failures-1))+Number(id.slice(-3))%1000);
    }
  }
  function poll(){
    if(closed||blockedUntil>now())return;
    for(const [id,item] of watching){
      if(item.busy)continue;
      if(item.until<=now()){watching.delete(id);continue;}
      if(inflight>=2)break;
      if(item.due>now())continue;
      item.busy=true;
      inflight++;
      const started=now();
      // Never queue foreground work behind another class or raise a background rejection.
      Promise.resolve().then(()=>refresh(id)).catch(()=>{}).finally(()=>{
        inflight--;item.busy=false;
        if(item.due<=started)item.due=now()+gap(id);
        try{logger?.info?.(JSON.stringify({type:'progress_log_read',operation:'portal_schedule_warmup',
          classId:id,durationMs:Math.max(0,now()-started),status:item.failures?'failed':'ok',
          inflight,watching:watching.size,serverOccurredAt:new Date(now()).toISOString()}));}catch{}
      });
    }
  }
  const timer=timers.setInterval(poll,1000);
  timer?.unref?.();
  return {touch,ready,failed,poll,close:()=>{closed=true;timers.clearInterval(timer);watching.clear();}};
}

// Only a published worksheet pinned to a real Portal session can trigger a pre-class refresh.
// The value is a scheduling hint, never an admission or permission decision.
export function watchUpcomingAssignments({pool,monitor,warmDirectory,logger,timers=globalThis}){
  let busy=false,closed=false;
  async function poll(){
    if(busy||closed)return;
    busy=true;
    try{
      const {rows}=await pool.query(`WITH frame AS (
        SELECT clock_timestamp() AS checked_at,clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh' AS local_now)
        SELECT a.erp_course_class_id::text AS class_id,min(t.starts_at) AS begins
        FROM learning.form_assignment a JOIN learning.form_assignment_portal_target t ON t.assignment_id=a.id
        CROSS JOIN frame
        WHERE a.status='published' AND a.erp_course_class_id>0 AND a.course_code IN ('56','67')
          AND t.starts_at BETWEEN to_char(frame.local_now-interval '2 minutes','YYYY-MM-DD HH24:MI:SS')
            AND to_char(frame.local_now+interval '8 minutes','YYYY-MM-DD HH24:MI:SS')
          AND coalesce(a.extension_closes_at,least(a.closes_at,a.auto_submission_closes_at),'infinity'::timestamptz)>frame.checked_at
        GROUP BY a.erp_course_class_id ORDER BY begins,class_id LIMIT 12`);
      if(closed)return;
      for(const {class_id:id} of rows)monitor?.warm?.(id);
      if(rows.length)warmDirectory?.();
    }catch{
      try{logger?.warn?.(JSON.stringify({type:'progress_log_read',operation:'portal_upcoming',status:'failed',serverOccurredAt:new Date().toISOString()}));}catch{}
    }finally{busy=false;}
  }
  const timer=timers.setInterval(poll,60000);timer?.unref?.();
  void poll();
  return {poll,close(){closed=true;timers.clearInterval(timer);}};
}
