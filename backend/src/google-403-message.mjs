export function google403Message(code) {
  if (code === 'GOOGLE_QUOTA_403') return 'Google đã giới hạn lượt gọi. Chờ vận hành kiểm tra hạn mức.';
  if (code === 'GOOGLE_PERMISSION_403') return 'Google từ chối quyền truy cập. Chờ vận hành kiểm tra quyền.';
}
