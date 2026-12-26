export function googleRetryAfterAt(value, now = Date.now()) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const header = value.trim();
  const time = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
  return Number.isFinite(new Date(time).getTime()) && time > now ? time : undefined;
}

// The server may extend a recoverable delay, never shorten the queue backoff.
export function homeworkRetrySeconds(minimum, header, now) {
  const at = googleRetryAfterAt(header, now);
  return at === undefined ? minimum : Math.max(minimum, Math.ceil((at - now) / 1000));
}

export function withRetryAfter(error, response) {
  if (response.status === 429 || response.status === 503) {
    error.retryAfter = response.headers?.get?.('Retry-After');
  }
  return error;
}
