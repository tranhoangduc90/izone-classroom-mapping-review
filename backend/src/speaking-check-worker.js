import { checkSubmission, readConversation } from './speaking-checker.js';
import { createSpeakingHomeworkService } from './speaking-homework.js';
import { COMPLETION_POLICY, hasChatbotCompletion } from './speaking-completion-policy.js';
import { readSpeakingShare, checkSpeakingSegments, SHARE_OPENING_ATTACHMENT, SHARE_NON_TEXT_TURN } from './speaking-share-reader.js';
import { withSpeakingEvidenceDiagnostics } from './speaking-ai-verification.js';
import { conversationSnapshot } from './speaking-conversation-snapshot.js';
import { withSpeakingWorkerProviderMetrics } from './speaking-provider-journal.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Dữ liệu vào: một check_job đã claim theo khóa bền trong PostgreSQL.
// Việc chính: đọc Share thật, nhờ AI đếm bài luyện, rồi ghi đúng kết quả vào link.
// Kết quả: accepted/rejected hoặc failed có retry; chỉ ghi mã lỗi vào log, không ghi nội dung chat.
export async function runSpeakingCheckJob(service, job, check = checkSubmission) {
  return withSpeakingWorkerProviderMetrics('check_main', job, () => checkSpeakingJob(service, job, check));
}

async function checkSpeakingJob(service, job, check) {
  service=service.workerService?.(job)||service;
  let reviewSnapshot,continuation;
  const input={section:job.part,url:job.share_url,minimum:Number(job.min_questions)};
  async function verify(){
    if(check!==checkSubmission||job.part==='benefit_harm')
      return check(input,service.getReviewConversation?{readShare:async url=>await service.getReviewConversation()||await readConversation(url)}:undefined);
    let share;
    try{share=await service.getReviewConversation?.()||await readSpeakingShare(job.share_url,false,true);}
    catch(error){
      if(error.code==='SHARE_CONTINUATION_INVALID')return {kind:'blocked',errorCode:error.code};
      if(error.code==='SHARE_UNAVAILABLE')return {kind:'blocked',title:'Chưa mở được hội thoại'};
      return check(input,{readShare:async()=>{throw error;}});
    }
    continuation=share.continuation;
    if(!share.segments && service.getReviewConversation){
      try { reviewSnapshot=conversationSnapshot(share); } catch { /* Checker reports invalid content. */ }
    }
    try{
      return await checkSpeakingSegments(share,segment=>check(input,{readShare:async()=>segment}),
        result=>['pass','warning'].includes(result.kind));
    }catch(error){
      return {kind:'error',errorCode:error.code||error.message};
    }
  }
  try {
    const result = await withSpeakingEvidenceDiagnostics(
      diagnostic => console.warn(JSON.stringify({
        event: 'speaking_evidence_validation_failed', version: 1,
        jobId: job.job_id, linkId: job.link_id,
        part: job.part, jobAttempt: job.attempts,
        ...diagnostic,
      })),
      verify,
    );
    if(continuation && result.acceptanceBasis==='chatbot_completion'){
      await service.rejectCheckJob({checkJobId:job.job_id,checkCode:'SHARE_CONTINUATION_INVALID'});
      return 'rejected';
    }
    if (['SHARE_CONTINUATION_INVALID', SHARE_OPENING_ATTACHMENT, SHARE_NON_TEXT_TURN].includes(result.errorCode)) {
      await service.rejectCheckJob({ checkJobId: job.job_id, checkCode: result.errorCode });
      return 'rejected';
    }
    if (result.kind === 'error') {
      await service.failCheckJob({ checkJobId: job.job_id, errorCode: result.errorCode || 'CONTENT_CHECK_UNAVAILABLE', reviewSnapshot });
      return 'retry';
    }
    if (result.kind === 'blocked' && !result.fingerprint) {
      await service.rejectCheckJob({ checkJobId: job.job_id,
        checkCode: result.title === 'Chưa mở được hội thoại' ? 'SHARE_UNAVAILABLE' : 'SHARE_CONTENT_INVALID' });
      return 'rejected';
    }
    if (!/^[0-9a-f]{64}$/.test(result.fingerprint || '') || !Number.isInteger(result.count)) {
      await service.failCheckJob({ checkJobId: job.job_id, errorCode: 'INVALID_CHECK_RESULT' });
      return 'retry';
    }
    const typingWarning = result.kind === 'warning'
      ? { summary: result.message.slice(0, 500), evidence: (result.typingEvidence || []).slice(0, 5) }
      : null;
    const evidence = { ...(continuation?{continuation}:{}), ...(result.verifiedSegment?{verifiedSegment:result.verifiedSegment}:{}),source: result.source || 'chatgpt_share',
      ...(result.orderSource ? {orderSource: result.orderSource} : {}),
      policyVersion: COMPLETION_POLICY, acceptanceBasis: result.acceptanceBasis || 'standard',
      completionEvidence: result.completionEvidence || null, countVerified: result.countVerified !== false,
      coveredCategories: result.coveredCategories || [], completedTurns: result.completedTurns || [],
      stageCounts: result.stageCounts || null, checkMessage: result.message || '',
      ...(result.insertionStages ? { insertionStages: result.insertionStages, promptVersion: result.promptVersion } : {}) };
    const response = await service.completeCheck({
      checkJobId: job.job_id, fingerprint: result.fingerprint,
      ...(result.checkCode === 'CHECK_REVIEW_REQUIRED' ? { checkCode: result.checkCode } : {}),
      questionCount: result.count,
      qualityPassed: ['pass', 'warning'].includes(result.kind)
        && (hasChatbotCompletion(evidence) || result.count >= Number(job.min_questions)),
      typingWarning,
      evidence, snapshot: result.snapshot, reviewSnapshot
    });
    try {
      console.info(JSON.stringify({event:'speaking_check_decision',version:1,jobId:job.job_id,
        part:job.part,orderSource:result.orderSource||'catalog',status:response.status,basis:evidence.acceptanceBasis,verified:evidence.countVerified}));
    } catch { /* Telemetry cannot change the stored decision. */ }
    return response.status;
  } catch (error) {
    console.error(`Kiểm Speaking lỗi: ${String(error?.code || 'CHECK_WORKER_ERROR').slice(0, 80)}.`);
    try { await service.failCheckJob({ checkJobId: job.job_id, errorCode: 'CHECK_WORKER_ERROR' }); }
    catch { console.error('Không cập nhật được trạng thái hàng kiểm Speaking.'); }
    return 'retry';
  }
}

// Mỗi nhịp xử lý tối đa bốn link; các lượt đọc/AI chạy song song, DB chỉ khóa lúc nhận/chốt.
// Sau restart, job đang xử lý quá lease được nhận lại, nên không để trạng thái chờ vô hạn.
export function startSpeakingCheckWorker({ pool, enabled = false, pollMs = 5000, concurrency = 4 }) {
  if (!pool || !enabled) return { async stop() {} };
  const service = createSpeakingHomeworkService({ pool });
  let stopped = false;
  let running = false;
  let timer;
  let resolveStopped;
  const stoppedPromise = new Promise(resolve => { resolveStopped = resolve; });

  async function tick() {
    if (stopped || running) return;
    running = true;
    try {
      const jobs = [];
      for (let index = 0; index < concurrency; index += 1) {
        const job = await service.claimCheckJob();
        if (!job) break;
        jobs.push(job);
      }
      if (jobs.length) await Promise.all(jobs.map(job => runSpeakingCheckJob(service, job)));
    } catch (error) {
      console.error(`Hàng kiểm Speaking chưa xử lý được: ${String(error?.code || 'WORKER_ERROR').slice(0, 80)}.`);
      await sleep(1000);
    } finally {
      running = false;
      if (!stopped) timer = setTimeout(tick, pollMs).unref();
      else resolveStopped();
    }
  }
  timer = setTimeout(tick, 0).unref();
  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (!running) resolveStopped();
      await stoppedPromise;
    }
  };
}
