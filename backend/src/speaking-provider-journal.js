import {AsyncLocalStorage} from 'node:async_hooks';

// Context belongs to one committed worker claim. It never contains URLs,
// prompts, response bodies, credentials, or authority supplied by a browser.
const requests=new AsyncLocalStorage();
const routes=new Set(['share_direct','share_gateway','check_ai','doctor_ai']);
const reasons=new Set(['initial','retry','redirect','correction']);
const noop={headers(){},failed(){}};
const code=error=>error?.name==='TimeoutError'?'PROVIDER_TIMEOUT':error?.name==='AbortError'?'PROVIDER_ABORTED'
 :['ECONNRESET','ECONNREFUSED','ENOTFOUND','EAI_AGAIN','ETIMEDOUT'].includes(error?.code)?error.code:'PROVIDER_TRANSPORT_FAILED';

export function withSpeakingProviderJournal(observe,action){
 if(typeof observe!=='function')return action();
 return requests.run({observe,counter:{next:0}},action);
}

// Only count totals supplied by the provider. Missing usage is not zero.
export function observeSpeakingUsage(branch,body){
 try{
  const count=body?.usageMetadata?.totalTokenCount;
  if(Number.isSafeInteger(count)&&count>=0)requests.getStore()?.observeUsage?.(branch,count);
 }catch{} // Telemetry must never affect grading.
}

const workerKinds=new Set(['check_main','check_practice','analyze_homework','analyze_practice']);
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const emptyBranch=()=>({started:0,corrections:0,headers:0,failed:0,outcomeUnknown:0,headerDurationMs:0});

export async function withSpeakingWorkerProviderMetrics(jobKind,job,action){
 const context=requests.getStore();
 if(context?.observeMetrics||!workerKinds.has(jobKind)||typeof job?.job_id!=='string'||!uuid.test(job.job_id))return action();
 const jobId=job.job_id;
 const claimed=Number.isSafeInteger(job.providerMetricAttempt)&&job.providerMetricAttempt>=1;
 const jobAttempt=claimed?job.providerMetricAttempt:job.attempts;
 const started=performance.now();
 const branches={evidence:emptyBranch(),completion:emptyBranch(),analysis:emptyBranch()};
 function observeUsage(branch,count){
  const metrics=branches[branch];
  if(!metrics||!Object.hasOwn(branches,branch))return;
  const usage=metrics.usage??{reported:0,totalTokens:0};
  const totalTokens=usage.totalTokens+count;
  if(usage.reported<metrics.headers&&Number.isSafeInteger(totalTokens))
   metrics.usage={reported:usage.reported+1,totalTokens};
 }
 function observeMetrics(branch,event){
  const metrics=branches[branch];
  if(event.phase==='started'){
   metrics.started++;
   if(event.reason==='correction')metrics.corrections++;
  }else if(event.phase==='headers'){
   metrics.headers++;
   metrics.headerDurationMs+=event.durationMs;
  }else if(event.phase==='failed')metrics.failed++;
  else metrics.outcomeUnknown++;
 }
 try{
  return await requests.run({...context,counter:context?.counter??{next:0},observeMetrics,observeUsage},action);
 }finally{
  try{
   console.info(JSON.stringify({event:'speaking_ai_worker_metrics',version:1,jobKind,jobId,
    ...(claimed?{attemptBasis:'claimed'}:{}),
    ...(Number.isSafeInteger(jobAttempt)&&jobAttempt>=1?{jobAttempt}:{}),
    workerDurationMs:Math.max(0,Math.round(performance.now()-started)),branches}));
  }catch{}
 }
}

export function withSpeakingProviderPart(part,action){
 const context=requests.getStore();
 if(!context||typeof part!=='string'||!/^[a-z0-9_]{1,40}$/.test(part))return action();
 return requests.run({...context,part},action);
}

export function beginSpeakingProviderRequest(route,{attempt=1,reason='initial',branch}={}){
 const context=requests.getStore();
 if(!context||!routes.has(route)||!Number.isSafeInteger(attempt)||attempt<1||attempt>1000||!reasons.has(reason))return noop;
 const requestOrdinal=++context.counter.next,started=performance.now();let settled=false;
 const metricBranch=route==='doctor_ai'?'analysis':route==='check_ai'?(branch==='completion'?'completion':'evidence'):null;
 const emit=data=>{
  try{
   if(metricBranch)context.observeMetrics?.(metricBranch,{...data,reason});
  }catch{}
  try{
   const result=context.observe?.({at:new Date().toISOString(),data:{route,requestOrdinal,attempt,reason,
    ...(context.part?{part:context.part}:{}),...data}});
   if(result&&typeof result.catch==='function')result.catch(()=>{});
  }catch{}
 };
 emit({phase:'started'});
 const finish=data=>{
  if(settled)return;settled=true;
  emit({durationMs:Math.max(0,Math.round(performance.now()-started)),...data});
 };
 return{
  headers(status){
   if(Number.isInteger(status)&&status>=100&&status<=599)finish({phase:'headers',httpStatus:status});
   else finish({phase:'outcome_unknown',errorCode:'PROVIDER_STATUS_UNKNOWN'});
  },
  failed(error){let errorCode='PROVIDER_TRANSPORT_FAILED';try{errorCode=code(error);}catch{}finish({phase:'failed',errorCode});},
 };
}

// The measured interval ends at response headers, not JSON/body validation or
// provider completion. Return the identical response/error to the native caller.
export function speakingProviderCall(route,call,options){
 return async(...args)=>{
  const request=beginSpeakingProviderRequest(route,options);
  if(request===noop)return call(...args);
  try{const response=await call(...args);let status;try{status=response?.status;}catch{}request.headers(status);return response;}
  catch(error){request.failed(error);throw error;}
 };
}
