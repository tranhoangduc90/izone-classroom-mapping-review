import { runLearningJobBatch } from './learning-outbox.js';

export const ATTENDANCE_JOB_BATCH_LIMIT = 1;
export const ATTENDANCE_JOB_LEASE_SECONDS = 90;

// Nhận một pool PostgreSQL và hàm gọi Portal; mỗi nhịp chỉ lấy job điểm danh,
// xử lý tuần tự theo lease và để job tự retry nếu Portal tạm thời lỗi.
export function startLearningAttendanceWorker({ pool, handler, pollMs = 2000, claimPolicy = null }) {
  if (!pool || !handler) return { stop() {} };
  const workerId = `learning-attendance-${process.pid}`;
  let fencePresent=false;
  const cooperativePolicy={
    async select(db){
      if(!fencePresent)fencePresent=Boolean((await db.query("SELECT to_regclass('portal_delivery.writer_route') AS route")).rows[0]?.route);
      return (await db.query(`SELECT j.id FROM learning.outbox_job j
        WHERE j.job_type='sync_portal_attendance' AND j.status IN ('queued','retry_wait','processing')
          AND j.next_attempt_at<=clock_timestamp() AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp())
          ${fencePresent?"AND NOT EXISTS(SELECT 1 FROM portal_delivery.writer_route r WHERE r.enabled AND r.assignment_id::text=j.payload->>'assignmentId')":''}
        ORDER BY j.next_attempt_at,j.created_at LIMIT 100`)).rows.map(r=>r.id);
    },async claimed(){}
  };
  let stopped = false;
  let running = false;
  let timer = null;
  let resolveStopped;
  const stoppedPromise = new Promise(resolve => { resolveStopped = resolve; });

  async function tick() {
    if (stopped || running) return;
    running = true;
    try {
      const results = await runLearningJobBatch({
        pool,
        workerId,
        handler,
        limit: ATTENDANCE_JOB_BATCH_LIMIT,
        leaseSeconds: ATTENDANCE_JOB_LEASE_SECONDS,
        jobTypes: ['sync_portal_attendance'],
        claimPolicy:claimPolicy??cooperativePolicy
      });
      const failures = results.filter(result => result.status === 'failed_or_retry');
      if (failures.length) {
        console.warn(`Có ${failures.length} tác vụ điểm danh đang chờ thử lại hoặc cần kiểm tra.`);
      }
    } catch (error) {
      console.error(`Không thể xử lý hàng đợi điểm danh: ${error.code || 'WORKER_ERROR'}`);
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
