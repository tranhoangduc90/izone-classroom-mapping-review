const classesUrl = 'https://gateway.izone.edu.vn/portal/v1/course-classes';
const validId = /^[1-9]\d{0,17}$/u;
const directoryPageSize = 250;
const validStatus = new Set(['pending', 'on_going', 'completed', 'cancelled']);

function portalReadError(code, httpStatus) {
  return Object.assign(new Error(code), {code, httpStatus});
}

function validDay(value) {
  if (value === null) return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const stamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,10) === value;
}

function normalizeClass(row) {
  const classId = String(row?.id);
  const courseId = String(row?.course_id);
  if (!validId.test(classId) || !validId.test(courseId) ||
      typeof row.name !== 'string' || !row.name.trim() ||
      !validStatus.has(row.status) || !validDay(row.started_at)) {
    throw portalReadError('PORTAL_CLASS_ROW_INVALID');
  }
  return {class_id: classId, course_id: courseId, class_name: row.name,
    class_status: row.status, class_started_at: row.started_at};
}

export function createLearningPortalClassReader({auth, fetchImpl = fetch, logger, now = Date.now}) {
  if (!auth) return null;
  let retryAt = 0;

  async function read(url, operation, validate, background = false, classId) {
    const started = performance.now();
    let httpStatus;
    let outcome = 'ok';
    const authTiming = {};
    let networkRetries = 0, upstreamGets = 0;
    try {
      if (now() < retryAt) throw portalReadError('PORTAL_CLASS_RATE_LIMITED', 429);
      let token = await auth.get({background,timing:authTiming});
      const deadline = performance.now() + 5000;
      function request(maximumMs) {
        const remaining = Math.floor(deadline - performance.now());
        if (remaining < 1) throw new DOMException('Portal deadline elapsed', 'TimeoutError');
        upstreamGets++;
        return fetchImpl(url, {
          headers: {Accept: 'application/json', Authorization: `Bearer ${token}`},
          redirect: 'error',
          signal: AbortSignal.timeout(Math.min(maximumMs, remaining))
        });
      }
      let response;
      try {
        response = await request(background ? 5000 : 3500);
      } catch (error) {
        // The shared cache lets one foreground read retry for all waiting callers.
        if (background || performance.now() >= deadline ||
            !(error instanceof TypeError || error.name === 'TimeoutError')) throw error;
        networkRetries = 1;
        response = await request(5000);
      }
      if (response.status === 401) {
        auth.invalidate(token);
        if (networkRetries || performance.now() >= deadline) throw portalReadError('PORTAL_CLASS_HTTP_ERROR',401);
        token = await auth.get({background,timing:authTiming});
        response = await request(5000);
      }
      httpStatus = response.status;
      if (httpStatus === 401) auth.invalidate(token);
      if (httpStatus === 429) {
        const value = response.headers.get('retry-after') || '';
        const delay = /^\d+$/u.test(value) ? Number(value) * 1000 : Date.parse(value) - now();
        retryAt = Math.max(retryAt, now() + (Number.isFinite(delay) ? Math.max(1000, delay) : 5000));
        throw portalReadError('PORTAL_CLASS_RATE_LIMITED', 429);
      }
      if (!response.ok) throw portalReadError('PORTAL_CLASS_HTTP_ERROR', httpStatus);
      let body;
      try {
        body = await response.json();
      } catch (error) {
        if (error instanceof SyntaxError) throw portalReadError('PORTAL_CLASS_JSON_INVALID', httpStatus);
        throw error;
      }
      return validate(body);
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') outcome = 'PORTAL_CLASS_TIMEOUT';
      else if (error.code?.startsWith('PORTAL_CLASS_')) outcome = error.code;
      else outcome = 'PORTAL_CLASS_SOURCE_ERROR';
      httpStatus ??= error.httpStatus;
      const sourceError = portalReadError(outcome,httpStatus);
      if (error.tokenTrace) Object.assign(sourceError,{tokenTrace:error.tokenTrace,retryAt:error.retryAt});
      throw sourceError;
    } finally {
      try {
        logger?.info?.(JSON.stringify({type: 'progress_log_read', operation, source: 'portal', background,
          status: outcome, classId, httpStatus, networkRetries, upstreamGets, ...authTiming, durationMs: Math.round(performance.now() - started),
          serverOccurredAt: new Date().toISOString()}));
      } catch { /* Telemetry must not change the API result. */ }
    }
  }

  async function detail(classId, {background = false} = {}) {
    classId = String(classId);
    if (!validId.test(classId)) throw portalReadError('PORTAL_CLASS_ID_INVALID');
    return read(`${classesUrl}/${classId}`, 'portal_class_detail', result => {
      const row = normalizeClass(result?.data ?? result);
      if (row.class_id !== classId) throw portalReadError('PORTAL_CLASS_ID_MISMATCH');
      return row;
    }, background, classId);
  }

  async function list({background=false,coursePickerWaiting=()=>false}={}) {
    const rows = [], seen = new Set();
    let total;
    async function readPage(pageIndex, expectedSize) {
      const target = new URL(classesUrl);
      target.searchParams.set('page_size', String(directoryPageSize));
      target.searchParams.set('page_index', String(pageIndex));
      return read(target, 'portal_class_directory_page', page => {
        total ??= page?.total;
        if (!Number.isSafeInteger(total) || total < 1 || total > 5000 || page?.total !== total ||
            !Array.isArray(page.data) || !page.data.length || page.data.length > directoryPageSize ||
            (expectedSize !== undefined && page.data.length !== expectedSize))
          throw portalReadError('PORTAL_CLASS_DIRECTORY_INCOMPLETE');
        return page.data.map(entry => {
          const row = normalizeClass(entry);
          if (seen.has(row.class_id)) throw portalReadError('PORTAL_CLASS_DIRECTORY_DUPLICATE');
          seen.add(row.class_id);
          return row;
        });
      },background);
    }
    rows.push(...await readPage(0));
    // Only promote a shared read while a course-wide picker actually needs it. Do not
    // speculate about page size if the upstream returns a smaller first page.
    for (let pageIndex = 1; rows.length < total && pageIndex < 100;) {
      const count = rows.length === pageIndex * directoryPageSize && coursePickerWaiting()
        ? Math.min(3, Math.ceil((total - rows.length) / directoryPageSize)) : 1;
      const requests = Array.from({length:count}, (_, offset) => {
        const index = pageIndex + offset;
        const size = count > 1 ? Math.min(directoryPageSize, total - index * directoryPageSize) : undefined;
        return readPage(index, size);
      });
      // Drain this batch before releasing the single-flight promise, even on 429.
      for (const result of await Promise.allSettled(requests)) {
        if (result.status === 'rejected') throw result.reason;
        rows.push(...result.value);
      }
      pageIndex += count;
    }
    if (rows.length !== total) throw portalReadError('PORTAL_CLASS_DIRECTORY_INCOMPLETE');
    return rows;
  }
  return {detail, list};
}
