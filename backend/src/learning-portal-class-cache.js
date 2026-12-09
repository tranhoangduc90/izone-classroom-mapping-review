const ttl = 60_000;
const capacity = 512;
const maxConcurrent = 2;

export function createLearningPortalClassCache(reader, {
  backgroundRefresh = true, now = Date.now, timers = globalThis
} = {}) {
  if (!reader) return null;
  const entries = new Map(), pending = new Map();
  const queue = [];
  let active = 0;

  function dispatch() {
    while (active < maxConcurrent && queue.length) {
      const {classId, background, resolve, reject} = queue.shift();
      active++;
      Promise.resolve().then(() => reader(classId, {background})).then(resolve, reject).finally(() => {
        active--;
        dispatch();
      });
    }
  }

  function remove(classId) {
    const entry = entries.get(classId);
    if (entry?.timer) timers.clearTimeout(entry.timer);
    entries.delete(classId);
  }

  function store(classId, value, usedAt) {
    remove(classId);
    const entry = {value, usedAt, readAt: now()};
    entries.set(classId, entry);
    if (entries.size > capacity) remove(entries.keys().next().value);
    if (!backgroundRefresh) return;
    const jitter = Number(classId.slice(-3)) % 6 * 1000;
    entry.timer = timers.setTimeout(() => {
      if (entries.get(classId) !== entry || now() - entry.usedAt >= ttl ||
          active >= maxConcurrent || pending.has(classId)) return;
      // An idle or failing class cannot keep submitting work to Portal.
      void refresh(classId, entry.usedAt, true).catch(() => {});
    }, 45_000 + jitter);
    entry.timer?.unref?.();
  }

  function refresh(classId, usedAt, background = false) {
    if (pending.size >= capacity) return Promise.reject(Error('PORTAL_CLASS_CACHE_QUEUE_FULL'));
    const reading = new Promise((resolve, reject) => {
      queue.push({classId, background, resolve, reject});
      dispatch();
    }).then(value => {
      store(classId, value, Math.max(usedAt, entries.get(classId)?.usedAt ?? 0));
      return value;
    }).finally(() => pending.delete(classId));
    pending.set(classId, reading);
    return reading;
  }

  return function read(classId, {fresh = false, timing} = {}) {
    classId = String(classId);
    const requestedAt = now();
    const entry = entries.get(classId);
    if (entry) entry.usedAt = requestedAt;
    if (!fresh && entry && requestedAt - entry.readAt < ttl) {
      entries.delete(classId);
      entries.set(classId, entry);
      if (timing) {
        timing.classMetadataCache = 'hit';
        timing.classMetadataAgeMs = requestedAt - entry.readAt;
      }
      return Promise.resolve(entry.value);
    }
    const inProgress = pending.get(classId);
    if (timing) timing.classMetadataCache = inProgress ? 'coalesced' : fresh ? 'fresh' : 'miss';
    return inProgress ?? refresh(classId, requestedAt);
  };
}
