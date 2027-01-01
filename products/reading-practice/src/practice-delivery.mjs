import {createHash} from 'node:crypto';
import {supportKey} from './support67.js';
import {matchNewAttempt} from './rollout67.mjs';

const digest=fields=>createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const time=x=>x instanceof Date?x.getTime():typeof x==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;
const present=value=>typeof value==='string'&&value.trim().length>0;
const numeric=x=>typeof x==='string'&&/^[1-9][0-9]*$/.test(x);

export function evidence(b,now){
 const classroom=Boolean(b.classroom_delivery_id);
 if(classroom===Boolean(b.assignment_id)||!present(b.id)||!present(b.student_ref))return {reason:'binding'};
 const shared=b.owner_proof?.mode==='shared';
 const p=shared?b.owner_proof.homework:b.owner_proof;
 const course=classroom?b.classroom_course_id:p?.courseId;
 const work=classroom?b.classroom_coursework_id:p?.courseWorkId;
 const source=classroom?'classroom':shared?'shared':'assignment';
 const assignment=b.classroom_delivery_id||b.assignment_id;
 const key=JSON.stringify([source,String(b.class_id||course),assignment,course,work]);
 const receipt={source,delivery:digest([key,b.code,b.version]),version:b.version};
 const result=reason=>({reason,key,receipt});
 if(!numeric(course)||!numeric(work))return result('missing_source');
 const product=b.code.startsWith('67-practice-listening')?'listening_practice':'reading_practice';
 receipt.correlation=digest([course,work,product,b.code]);
 const issued=time(b.cta_verified_at);
 if(!Number.isFinite(issued)||issued>now)return result('missing_link');
 if(classroom){
  if(![b.classroom_submission_id,b.classroom_google_user_id,b.document_id,b.tab_id,b.template_document_id,
   b.classroom_cta_boundary,b.classroom_cta_revision].every(present)||p?.mode!=='classroom'||
   b.document_id===b.template_document_id)return result('copy');
  receipt.proof=digest([b.id,b.student_ref,b.classroom_google_user_id,b.classroom_submission_id,
   b.document_id,b.tab_id,b.classroom_cta_boundary,b.classroom_cta_revision]);
 }else{
  if(p?.fixtureOnly||p?.code!==b.code||![p?.submissionId,p?.googleUserId,p?.documentId,p?.tabId].every(present)||
   !Number.isFinite(time(p.verifiedAt))||time(p.verifiedAt)>now)return result('copy');
  if(shared?(b.document_id!==null||p.classId!==b.class_id||p.studentRef!==b.student_ref):
   (p.documentId!==b.document_id||p.tabId!==b.tab_id||p.courseId!==b.source_course_id||p.courseWorkId!==b.source_work_id))
   return result('owner');
  if(!b.confirmed_link)return result('missing_link');
  receipt.proof=digest([b.id,b.student_ref,p.googleUserId,p.submissionId,p.documentId,p.tabId,p.sourceRevision]);
 }
 receipt.verifiedAt=new Date(issued).toISOString();
 return result('verified');
}

export async function practiceEntry(db,b,library,reader,now,{enter=false,attempts=[]}={}){
 const pack=library?.match(b);
 if(!pack)return {pack:null};
 if(b.assignment_status!=='open'||b.classroom_release_at!=null&&!(time(b.classroom_release_at)<=now))
  return {pack:null,reason:'closed'};
 const scope=[b.id,b.assignment_id||b.classroom_delivery_id,b.student_ref];
 const key=supportKey([...scope,'entry',attempts.length+1],pack);
 const decode=s=>({
  pack:s.mode==='review'?pack:null,pinned:true,reason:s.reason,
  decision:s.mode==='review'?'needs_support':s.mode==='ordinary'?'standard':undefined
 });
 const read=async id=>(await db.query('SELECT state FROM k67_support_progress WHERE scope=$1',[id])).rows[0]?.state;
 const prior=await read(key);
 if(prior)return decode(prior);
 if(!attempts.length&&await read(supportKey(scope,pack)))return {pack,pinned:true,decision:'needs_support'};
 const legacy=matchNewAttempt(library,b);
 const fallback={pack:legacy};
 const raw=process.env.K67_DELIVERY_RULES;
 if(!raw)return fallback;
 let policy;
 try{policy=JSON.parse(raw)}catch{return {pack:null,reason:'configuration'}}
 if(!policy||typeof policy!=='object'||Array.isArray(policy))return {pack:null,reason:'configuration'};
 const rule=policy[pack.id];
 if(!rule)return fallback;

 const evt=evidence(b,now);
 const emit=(event,reason)=>console.info(JSON.stringify({event,pack:pack.id,scope:key,reason,
  delivery:evt.receipt?.delivery,correlation:evt.receipt?.correlation,at:new Date(now).toISOString()}));
 const valid=Number.isFinite(time(rule.from))&&['observe','live','halt'].includes(rule.mode)&&
   Number.isSafeInteger(rule.revision)&&rule.revision>0&&[rule.include,rule.disabled].every(x=>x===undefined||Array.isArray(x)&&x.every(present));
 const disabled=valid&&rule.disabled?.includes(evt.key);
 const included=valid&&rule.include?.includes(evt.key);
 if(valid&&rule.mode!=='halt'&&!disabled&&!included&&time(b.cta_verified_at)<time(rule.from))return fallback;

 let reason=!valid?'configuration':disabled||rule.mode==='halt'?'disabled':
  rule.version!==pack.version||rule.code!==pack.code?'version':evt.reason;
 if(valid&&rule.mode==='observe'){
  emit('k67_delivery_observed',reason);
  return fallback;
 }
 if(!enter)return {pack:reason==='verified'?pack:null};
 if(reason==='verified'){
  try{
   const decision=await reader(b);
   reason=['standard','needs_support','pending'].includes(decision)?decision:'classification_invalid';
  }catch(error){
   if(error.code==='NEW_ATTEMPTS_PAUSED')throw error;
   reason='classification_unavailable';
  }
 }
 const state={...evt.receipt,policy:'delivery-v1',revision:rule.revision,pack:pack.id,reason,
  at:new Date(now).toISOString(),mode:reason==='needs_support'?'review':reason==='standard'?'ordinary':'unavailable'};
 const saved=await db.query('INSERT INTO k67_support_progress(scope,state) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING state',[key,state]);
 const winner=saved.rows[0]?.state||await read(key);
 if(!winner)throw Error('K67_ENTRY_UNKNOWN');
 emit(saved.rows.length?'k67_entry_committed':'k67_entry_reused',winner.reason);
 return decode(winner);
}
