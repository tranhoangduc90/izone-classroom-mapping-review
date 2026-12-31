import { SHARE_OPENING_ATTACHMENT, SHARE_NON_TEXT_TURN } from './speaking-share-reader.js';

// Nhận trạng thái link và lượt kiểm của đúng link đó; lỗi kỹ thuật không thành bài thiếu.
// Trả cờ cho phép học viên chủ động kiểm lại. Lượt đang chạy/đã đạt luôn được giữ.
const technicalCodes = new Set(['CHECK_REVIEW_REQUIRED', 'CHECK_SERVICE_UNAVAILABLE',
  'SHARE_UNAVAILABLE', 'SHARE_CONTENT_INVALID', SHARE_OPENING_ATTACHMENT, SHARE_NON_TEXT_TURN]);
const evidenceErrors = new Set([
  'AI_EVIDENCE_REFERENCE_INVALID', 'AI_EVIDENCE_REFERENCE_MISSING', 'AI_EVIDENCE_REFERENCE_UNKNOWN',
  'AI_EVIDENCE_MESSAGE_MISMATCH', 'AI_EVIDENCE_ROLE_MISMATCH', 'AI_EVIDENCE_SOURCE_MISMATCH', 'AI_EVIDENCE_REPAIR_CHANGED_VALID_REFERENCE', 'PRACTICE_AI_EVIDENCE_INVALID',
  'COMPLETION_EVIDENCE_INVALID', 'STAGES_EVIDENCE_INVALID', 'AI_SPEAKING_EVIDENCE_INVALID', 'OBJECT_EVIDENCE_INVALID',
  'PRACTICE_QUESTION_UNVERIFIED', 'PRACTICE_QUESTION_CHANGED',
  'PERSON_EVIDENCE_INVALID', 'STORY_EVIDENCE_INVALID', 'STORY_DETAIL_EVIDENCE_INVALID', 'STORY_OUTCOME_EVIDENCE_INVALID'
]);

export function speakingCheckNeedsReview(link, job) {
  const status = link?.check_status ?? link?.status;
  if (!link || status === 'accepted') return false;
  if (['CHECK_REVIEW_REQUIRED','CHECK_SERVICE_UNAVAILABLE'].includes(link.check_code)) return true;
  return status === 'pending' && (job?.status === 'review'
    || (job?.status === 'failed' && Number(job.attempts) >= 5));
}

export function canRetrySpeakingCheck(link, job) {
  return !!link && (link.check_status ?? link.status) !== 'accepted'
    && (technicalCodes.has(link.check_code) || speakingCheckNeedsReview(link,job));
}

export function speakingCheckView(link, job, statusKey = 'status') {
  const retryable = canRetrySpeakingCheck(link, job);
  if(retryable && link.check_code==='SHARE_UNAVAILABLE'){
    const checkMessage='Chưa mở được link Share. Hãy mở hội thoại gốc, kiểm tra quyền xem và gửi lại link Share đang hoạt động. Bạn chưa cần làm lại bài.';
    return {...link,[statusKey]:'rejected',retryable,evidence:{...link.evidence,checkMessage}};
  }
  if (retryable && link.check_code === SHARE_NON_TEXT_TURN) {
    const checkMessage = 'Cần link Share có chữ. Hãy bổ sung lời luyện hoặc nội dung ảnh/tệp dưới dạng chữ trong hội thoại rồi cập nhật link để kiểm lại.';
    return { ...link, [statusKey]: 'rejected', retryable, evidence: { ...link.evidence, checkMessage } };
  }
  if (retryable && link.check_code === SHARE_OPENING_ATTACHMENT) {
    if (/\s/.test((link.share_url || '').trim())) {
      const checkMessage='Một đoạn chat bắt đầu bằng tệp nên chưa xác minh được chỗ nối. Giữ nguyên các link và bài đã làm. Gửi giảng viên các link cùng ảnh chụp chỗ nối để được hỗ trợ. Chưa cần làm lại.';
      return { ...link, [statusKey]: 'rejected', retryable, evidence: { ...link.evidence, checkMessage } };
    }
    const action = statusKey === 'check_status' ? 'Mở bài luyện' : 'Mở bài đã chọn';
    const checkMessage = `Chưa đọc được nội dung đoạn chat của em vì nó khởi đầu bằng một tệp. Em hãy quay lại nhấn ${action} và chat ngay trong đoạn chat vừa mở. Nếu vẫn không được, hãy gửi link cho giảng viên kèm theo ảnh chụp màn hình để được hỗ trợ.`;
    return { ...link, [statusKey]: 'rejected', retryable, evidence: { ...link.evidence, checkMessage } };
  }
  if (speakingCheckNeedsReview(link, job) &&
      ['COMPARISON_CONTEXT_INSUFFICIENT','SPEAKING_CONTEXT_INSUFFICIENT','PRACTICE_CONTEXT_INSUFFICIENT'].includes(job?.last_error)) {
    const checkMessage = 'Đã lưu link. Hệ thống chưa xác minh được đủ ngữ cảnh. Hãy thử kiểm tra lại với cùng link hoặc báo giảng viên.';
    return { ...link, [statusKey]: 'rejected', retryable,
      check_code: 'CHECK_REVIEW_REQUIRED', evidence: { ...link.evidence, contextStatus: 'insufficient', checkMessage } };
  }
  if (speakingCheckNeedsReview(link, job) && evidenceErrors.has(job?.last_error)) {
    const checkMessage = 'Đã lưu link. Hệ thống chưa xác minh được dẫn chứng. Hãy bấm Thử kiểm tra lại với cùng link hoặc báo giảng viên.';
    return { ...link, [statusKey]: 'rejected', retryable,
      check_code: 'CHECK_EVIDENCE_RETRY', evidence: { ...link.evidence, checkMessage } };
  }
  return { ...link, retryable,
    ...(retryable ? { [statusKey]: 'rejected', check_code: link.check_code || 'CHECK_REVIEW_REQUIRED' } : {}) };
}
