export function google403Kind(body) {
  const e = body?.error;
  const reasons = Array.isArray(e?.errors) ? e.errors.map(x => x?.reason) : [];
  if (Array.isArray(e?.details)) {
    for (const x of e.details) {
      if (x?.['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo') reasons.push(x.reason);
    }
  }
  if (e?.status === 'RESOURCE_EXHAUSTED' || reasons.some(r => [
    'rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded',
    'RATE_LIMIT_EXCEEDED', 'QUOTA_EXCEEDED'
  ].includes(r))) return 'QUOTA';
  if (reasons.some(r => ['insufficientPermissions', 'insufficientFilePermissions',
    'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'IAM_PERMISSION_DENIED'].includes(r))
    || (e?.status === 'PERMISSION_DENIED' && reasons.every(r => r === 'forbidden'))) return 'PERMISSION';
  return 'UNKNOWN';
}
