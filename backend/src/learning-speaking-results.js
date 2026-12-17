import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

// Read a mounted, atomically replaced file. Activation never grants class access.
// Missing configuration, a failed directory read or a closed class disables both.
export function createResultsRollout(classPolicy, path=process.env.LEARNING_RESULTS_ROLLOUT_FILE) {
  return async classId=>{
    if(!path||!classId||!classPolicy?.runningCourseId)return {};
    try {
      const rules=JSON.parse(await readFile(path,'utf8'));
      const course=await classPolicy.runningCourseId(String(classId));
      if(!['4','5'].includes(course))return {};
      const enabled=key=>Array.isArray(rules[key])&&
        (rules[key].includes('class:'+classId)||rules[key].includes('course:'+course));
      return {tree:enabled('tree'),speaking:enabled('speaking')};
    } catch {return {};}
  };
}

export function speakingText({strengths,improvements}){
  return [strengths&&'Điểm mạnh\n'+strengths,improvements&&'Cần cải thiện\n'+improvements]
    .filter(Boolean).join('\n\n');
}

// Filtered by an authorized roster or the single authorized learner. A hidden
// session deliberately suppresses even a previously sent worksheet response.
const sessionsSql=`WITH slots AS (
  SELECT * FROM jsonb_to_recordset($3::jsonb) AS s(storage int,shown int,day text)
), worksheets AS (
  SELECT a.id, s.shown,s.day,s.storage FROM learning.form_assignment a JOIN slots s ON s.storage=a.session_number
  WHERE a.erp_course_class_id=$1::bigint AND a.status IN ('published','closed')
), notes AS (
  SELECT n.student_ref,s.shown,s.day,s.storage,n.revision,n.note_text,n.speaking_feedback,
    n.visibility,n.updated_at,1 AS priority,'journey' AS source, NULL::uuid AS tie
  FROM learning.student_session_comment n JOIN slots s ON s.storage=n.session_number
  WHERE n.erp_course_class_id=$1::bigint AND n.student_ref=ANY($2::uuid[])
  UNION ALL
  SELECT f.student_ref,w.shown,w.day,w.storage,f.revision,f.note_text,NULL::jsonb,
    'visible',f.sent_at,0,'worksheet',f.id
  FROM worksheets w JOIN learning.teacher_session_feedback f ON f.assignment_id=w.id
  JOIN learning.form_assignment_roster r ON r.assignment_id=f.assignment_id AND r.student_ref=f.student_ref
  WHERE f.skill_code='speaking' AND f.student_ref=ANY($2::uuid[]) AND btrim(f.note_text)<>''
), chosen AS (
  SELECT DISTINCT ON(student_ref,shown) * FROM notes
  ORDER BY student_ref,shown,priority DESC,updated_at DESC,revision DESC,tie DESC
), visible AS (
  SELECT * FROM chosen WHERE visibility='visible'
)`;

const summarySql=sessionsSql+`, active AS (
  SELECT DISTINCT a.student_ref FROM worksheets w JOIN learning.attempt a ON a.assignment_id=w.id
  WHERE a.student_ref=ANY($2::uuid[]) AND a.status IN ('active','submitted')
)
SELECT r.ref AS student_ref,count(v.shown)::int AS total,max(v.shown) AS latest,
       (count(v.shown)>0 OR a.student_ref IS NOT NULL) AS started
FROM unnest($2::uuid[]) r(ref)
LEFT JOIN active a ON a.student_ref=r.ref LEFT JOIN visible v ON v.student_ref=r.ref
GROUP BY r.ref,a.student_ref`;

const previousSql=sessionsSql+`
SELECT * FROM visible ORDER BY shown DESC LIMIT $4::int`;

function previousView(row){
  const feedback=row.speaking_feedback;
  const quote=feedback?feedback.improvements:row.note_text;
  const digest=createHash('sha256').update(JSON.stringify([row.source,row.storage,row.shown,
    row.revision,row.tie,row.note_text,row.day])).digest('hex');
  return {sessionNumber:row.storage,displaySessionNumber:row.shown,sessionDate:row.day,
    revision:row.revision,noteText:row.note_text,quote,digest,source:row.source,
    ...(feedback?{speaking:{strengths:feedback.strengths,improvements:feedback.improvements}}:{})};
}

// Calendar numbers are for comparison and display only. All writes keep the
// immutable storage coordinate and the existing Portal target validation.
export function speakingSlots(calendar,sessionNumber,portalSessionId,previous){
  const links=new Map((calendar?.links||[]).map(link=>[link.storageSessionNumber,link]));
  const days=new Map((calendar?.entries||[]).map(day=>[day.id,day]));
  const target=links.get(sessionNumber);
  const selected=days.get(portalSessionId||target?.id);
  if(calendar&&(calendar.stale||calendar.ambiguous||target?.reviewRequired||target?.historyConflict||
      ((portalSessionId||target)&&selected?.status!=='active')||
      (portalSessionId&&target&&portalSessionId!==target.id)))throw Error('COMMENT_CALENDAR_PENDING');
  const cutoff=selected?.sessionNumber||sessionNumber;
  const slots=[];
  for(let storage=1;storage<=100;storage++){
    const link=links.get(storage),entry=days.get(link?.id);
    if(link&&(link.reviewRequired||link.historyConflict||entry?.status!=='active'||!entry.sessionNumber))continue;
    const shown=entry?.sessionNumber||storage;
    if(shown<cutoff||(!previous&&shown===cutoff))slots.push({storage,shown,day:entry?.date||null});
  }
  return slots;
}

export function createSpeakingResults({readCalendar,logger}){
  async function query(db,input,refs,prior,limit){
    const start=performance.now();
    let count=null;
    try{
      const calendar=await readCalendar(input.classId,db,!!input.portalSessionId&&!input.assignmentId);
      const slots=speakingSlots(calendar,input.sessionNumber,input.portalSessionId,prior);
      const params=[input.classId,refs,JSON.stringify(slots)];
      const {rows}=await db.query(prior?previousSql:summarySql,prior?[...params,limit]:params);
      count=rows.length;
      return rows;
    }finally{
      try{logger?.info?.(JSON.stringify({type:'progress_log_read',
        operation:prior?'speaking_previous':'speaking_summary',classId:input.classId,
        status:count===null?503:200,rows:count,durationMs:Math.round(performance.now()-start),
        serverOccurredAt:new Date().toISOString()}));}catch{/* Logging is best effort. */}
    }
  }
  return {
    async previous(db,input,limit=1){
      return (await query(db,input,[input.studentRef],true,limit)).map(previousView);
    },
    async summary(db,input,refs){
      const rows=await query(db,input,refs,false);
      return new Map(rows.map(r=>[r.student_ref,{count:r.started?r.total:null,latest:r.latest}]));
    }
  };
}
