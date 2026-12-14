import {createHash, randomUUID} from 'node:crypto';
import {z} from 'zod';
import {ResponseInputError} from './learning-domain.js';

const uuid = z.string().uuid();
const trace = value => createHash('sha256').update('progress-log:attempt:'+value).digest('hex').slice(0,16);

// Begin before rate limiting or parsing. Only validated counters and a one-way
// marker can cross from the request into the existing read/write timing event.
export function observeResponseWrite(operation, startTiming) {
  return (req,res,next) => {
    res.set('Cache-Control','no-store');
    const requestId = res.locals.portalContext?.correlation || randomUUID();
    res.locals.responseWriteId = requestId;
    const timing = startTiming?.(operation,req,res);
    if (timing) {
      const {attemptToken,revision,draftRevision} = req.body || {};
      const requested = operation === 'draft_save' ? revision : draftRevision;
      timing.phase = 'input';
      if (Number.isSafeInteger(requested) && requested >= 0) timing.requestedRevision = requested;
      if (uuid.safeParse(attemptToken).success) timing.attemptTokenTrace = trace(attemptToken);
      const send = res.json.bind(res);
      res.json = body => {
        if (res.statusCode >= 500 && uuid.safeParse(body?.requestId).success) timing.failureId = body.requestId;
        if (res.statusCode === 429) timing.phase = 'limited';
        if (res.statusCode < 400) {
          timing.phase = 'accepted';
          if (Number.isSafeInteger(body?.draft?.revision)) timing.acceptedRevision = body.draft.revision;
        }
        return send(body);
      };
    }
    next();
  };
}

function reject(res, code, reason, message, itemVersionId, status = 400) {
  const timing = res.locals.progressLogTiming;
  if (timing) {
    timing.phase = reason === code ? 'definition' : 'input';
    timing.reason = reason;
  }
  return res.status(status).json({ok:false,error:code,reason,message,
    requestId:res.locals.responseWriteId,
    ...(itemVersionId ? {itemVersionId,issues:[{itemVersionId,field:'response',code:reason,message}]} : {})});
}

export function parseResponseWrite(schema, body, res, code) {
  const parsed = schema.safeParse(body);
  if (parsed.success) {
    if (res.locals.progressLogTiming) res.locals.progressLogTiming.phase = 'service';
    return parsed.data;
  }
  const issue = parsed.error.issues.find(e => e.path[0] === 'responses');
  const id = issue?.path[1];
  if (uuid.safeParse(id).success) {
    const value = body.responses[id];
    if (Array.isArray(value)) {
      reject(res,code,'RESPONSE_LIST_INVALID','Kiểm tra số mục đã chọn hoặc số ô trả lời.',id);
    } else if (value && typeof value === 'object') {
      reject(res,code,'NUMBER_SCORE_INVALID','Nhập số nguyên từ 0 đến tổng số câu của đề.',id);
    } else {
      reject(res,code,'RESPONSE_VALUE_INVALID','Kiểm tra nội dung và độ dài câu trả lời.',id);
    }
  } else if (issue && body.responses && Object.keys(body.responses).length > 100) {
    reject(res,code,'RESPONSE_COUNT_INVALID','Phiếu có nhiều hơn 100 câu trả lời. Hãy đối chiếu lại phiên bản.');
  } else {
    reject(res,code,'REQUEST_INVALID','Dữ liệu gửi lên không hợp lệ. Hãy kiểm tra lại phiên bản phiếu.');
  }
  return null;
}

export function rejectResponseInput(error, req, res, logger) {
  if (!res.locals.responseWriteId || !(error instanceof ResponseInputError)) return false;
  if (error.code === 'CHECKLIST_SELECTION_INVALID') {
    try {
      logger?.info?.(JSON.stringify({type:'progress_log_selection_rejected',schemaVersion:1,
        operation:req.path.endsWith('/draft')?'draft':req.path.includes('/checkpoints/')?'part':'final',
        serverOccurredAt:new Date().toISOString()}));
    } catch { /* A failed log sink never changes the decision. */ }
  }
  reject(res,error.code,error.code,error.message,error.itemVersionId,error.httpStatus);
  return true;
}
