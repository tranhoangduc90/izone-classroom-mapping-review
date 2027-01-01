import { LearningError } from './learning-service.js';

const localDate = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Ho_Chi_Minh'});
const isRunning = (row,today) => row?.class_status === 'on_going'
  && Boolean(row.class_started_at) && row.class_started_at <= today;

export function createLearningClassPolicy({
  pool,directoryReader,classReader,portalSourceForClass=()=>true,now=()=>new Date(),
  directoryWarming=false,timers=globalThis,logger
}) {
  const readCourseId='4';
  const readPortalClass = classId => Boolean(classReader && portalSourceForClass(classId));
  let directory=null,lastDirectory=null,expires=0,pending,timer,closed=false;
  let demandUntil=0,readAt=0,lastFailure=0,pickerWaiting=false;
  const time=()=>now().getTime();
  const warming=Boolean(directoryWarming&&directoryReader);
  function schedule(){
    if(!warming||closed||timer||!directory||time()>=demandUntil)return;
    const delay=Math.max(0,readAt+45000+Math.floor(Math.random()*5001)-time(),lastFailure?lastFailure+5000-time():0);
    timer=timers.setTimeout(()=>{
      timer=null;
      if(time()<demandUntil&&!closed&&!pending)void load({fresh:true,background:true});
    },delay);
    timer?.unref?.();
  }
  function wanted(){
    if(!warming||closed)return;
    demandUntil=time()+70000;
    if(!pending)schedule();
  }
  async function load({fresh=false,background=false,coursePicker=false}={}) {
    if(!directoryReader)return null;
    if(!background)wanted();
    if(!fresh&&time()<expires)return directory;
    if(warming&&coursePicker)pickerWaiting=true;
    if(!pending){
      if(timer){timers.clearTimeout(timer);timer=null;}
      const started=time();
      let status='ok';
      pending=Promise.resolve().then(()=>directoryReader({background,coursePickerWaiting:()=>pickerWaiting})).then(rows=>{
        const next=new Map(rows.map(row=>[row.class_id,row]));
        if(next.size!==rows.length)throw Error('DIRECTORY_DUPLICATE');
        directory=lastDirectory=next;
        readAt=time();expires=readAt+60000;lastFailure=0;
        return directory;
      }).catch(error=>{
        status='failed';lastFailure=time();
        // The failed caller cannot authorize from an old response, even on a forced read.
        if(!background||time()>=expires){directory=null;expires=error?.tokenTrace ? Math.max(time()+250,error.retryAt || 0) : time()+5000;}
        return null;
      }).finally(()=>{
        pending=null;pickerWaiting=false;
        // Stop on source failures. A real request can rearm the timer; expired entries never serve.
        if(status==='ok')schedule();
        try{logger?.info?.(JSON.stringify({type:'progress_log_read',operation:'portal_class_directory',
          background,status,durationMs:Math.max(0,time()-started),classCount:directory?.size||0,
          serverOccurredAt:now().toISOString()}));}catch{}
      });
    }
    return pending;
  }
  function warmDirectory(){
    wanted();
    if(time()>=expires&&!pending)void load({background:true});
  }
  function close(){
    closed=true;
    if(timer)timers.clearTimeout(timer);
  }

  async function reviewer(account) {
    const {rows:[scope]}=await pool.query(`SELECT
      EXISTS(SELECT 1 FROM learning.progress_log_admin WHERE reviewer_email=$1 AND status='active') AS global_scope,
      EXISTS(SELECT 1 FROM learning.progress_log_course_viewer WHERE reviewer_email=$1 AND course_id=$2::bigint) AS course_scope`,
      [account.email,readCourseId]);
    if(directory&&warming)wanted();
    const all=scope.global_scope===true;
    return {...account,role:all?'admin':'teacher',canAccessAllClasses:all,
      canReadCourse56:!all&&scope.course_scope===true};
  }

  async function readClass(classId, options) {
    try {
      return await classReader(String(classId), options);
    } catch {
      throw new LearningError('CLASS_STATUS_UNAVAILABLE',
        'Chưa xác minh được thông tin lớp trên Portal. Hãy thử lại.',503);
    }
  }

  async function courseClass(actor,classId) {
    if(!actor.canReadCourse56)return null;
    const direct=readPortalClass(classId);
    const catalog=direct?null:await load();
    if(!direct&&!catalog)throw new LearningError('CLASS_STATUS_UNAVAILABLE',
      'Chưa xác minh được trạng thái lớp. Hãy tải lại danh sách.',503);
    const entry=direct?await readClass(classId):catalog.get(String(classId));
    if(entry?.course_id===readCourseId&&!isRunning(entry,localDate.format(now())))
      throw new LearningError('CLASS_ACCESS_DENIED','Bạn chỉ được xem các lớp khóa 56 đang học.',403);
    return entry?.course_id===readCourseId?entry:null;
  }

  async function classRead(actor,classId) {
    return await courseClass(actor,classId)?{...actor,canAccessAllClasses:true}:actor;
  }

  async function assignmentRead(actor,assignmentId,database=pool) {
    if(!actor.canReadCourse56)return actor;
    const {rows}=await database.query(`SELECT erp_course_class_id::text AS class_id
      FROM learning.form_assignment WHERE id=$1::uuid AND status<>'retired'`,[assignmentId]);
    return rows[0]?classRead(actor,rows[0].class_id):actor;
  }

  async function options(actor,query,{entry=false}={}) {
    // For an ordinary teacher, Mapping alone defines access. Course-wide readers must
    // still validate the complete directory before seeing even the class picker.
    if(entry&&!actor.canReadCourse56&&(!directory||time()>=expires)){
      const result=await query({...actor,readClassIds:[]});
      if(warming&&result.classes.length)warmDirectory();
      const classes=result.classes;
      return {...result,classes,assignmentClasses:[],assignmentClassStatus:'deferred'};
    }
    const catalog=await load({coursePicker:entry&&actor.canReadCourse56});
    if(actor.canReadCourse56&&!catalog)throw new LearningError('CLASS_STATUS_UNAVAILABLE',
      'Chưa xác minh được trạng thái lớp trên ERP. Hãy tải lại danh sách.',503);
    const today=localDate.format(now());
    const courseClasses=actor.canReadCourse56&&catalog
      ?[...catalog.values()].filter(row=>row.course_id===readCourseId&&isRunning(row,today)):[];
    const result=await query({...actor,readClassIds:courseClasses.map(row=>row.class_id)});
    const classes=result.classes.filter(row=>!actor.canReadCourse56
      ||catalog.get(row.class_id)?.course_id!==readCourseId||isRunning(catalog.get(row.class_id),today)).map(row=>{
      const entry=catalog?.get(row.class_id);
      return entry?{...row,class_status:entry.class_status,class_started_at:entry.class_started_at}:row;
    });
    const mapped=new Set(classes.map(row=>row.class_id));
    for(const row of courseClasses)if(!mapped.has(row.class_id)){
      classes.push({...row,can_manage:false,student_count:null,progress_log_mapped:false});
    }
    const assignmentClasses=classes.filter(row=>row.can_manage===true&&isRunning(catalog?.get(row.class_id),today))
      .sort((a,b)=>b.class_started_at.localeCompare(a.class_started_at)
        || b.class_id.length-a.class_id.length || b.class_id.localeCompare(a.class_id));
    return {...result,classes,assignmentClasses,assignmentClassStatus:catalog?'ready':'unavailable'};
  }

  function deliveryCheck({fresh=false}={}) {
    // Share one source read across the targets, including when the source fails.
    let snapshot;
    const destinations=new Map();
    return async classId=>{
      classId=String(classId);
      const direct=readPortalClass(classId);
      if(direct&&!destinations.has(classId))destinations.set(classId,readClass(classId,{fresh}));
      const entry=direct?await destinations.get(classId):(await (snapshot??=load({fresh})))?.get(classId);
      if(!entry)throw new LearningError('CLASS_STATUS_UNAVAILABLE',
        'Chưa xác minh được trạng thái lớp. Hãy tải lại danh sách.',503);
      if(!isRunning(entry,localDate.format(now())))throw new LearningError('CLASS_NOT_ONGOING',
        'Lớp hiện không ở trạng thái đang học. Hãy chọn lớp khác.',409);
      return entry.course_id;
    };
  }

  // Course identity can use the last known directory during an outage. Never use it for access checks.
  async function sourceCourseId(classId,timing){
    if(readPortalClass(classId))return (await readClass(classId,{timing})).course_id;
    const catalog=await load()||lastDirectory;
    return catalog?.get(String(classId))?.course_id||null;
  }

  async function runningCourseId(classId){
    const entry=readPortalClass(classId)?await readClass(classId):(await load())?.get(String(classId));
    return isRunning(entry,localDate.format(now()))?entry.course_id:null;
  }
  async function deliveryDirectory(){
    const current=await load({background:true});
    if(!current)throw Error("DIRECTORY_UNAVAILABLE");
    return [...current.values()].filter(c=>["4","5"].includes(c.course_id)&&isRunning(c,localDate.format(now())));
  }
  return {deliveryDirectory,reviewer,courseClass,classRead,assignmentRead,options,deliveryCheck,sourceCourseId,runningCourseId,close,
    ...(warming?{warmDirectory}:{})};
}
