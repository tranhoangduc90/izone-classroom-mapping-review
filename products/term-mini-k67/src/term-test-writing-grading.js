import { isDeepStrictEqual } from 'node:util';
import {reviewEvidence} from './writing-evidence.js';
import {reviewLength} from './writing-length.js';
import { inheritedWriting } from './writing-inherited.js';
// Module này điều phối việc chấm Writing của bài thi máy bằng PostgreSQL.
// Dữ liệu nhận vào: bài Task 1/2 đã nộp, việc n8n nhận xử lý và kết quả chấm có cấu trúc.
// Việc chính: tạo việc chống trùng, cho worker thuê việc có thời hạn, lưu từng tiêu chí và chỉ mở điểm khi đủ hai Task.
// Kết quả: giao diện học viên chỉ đọc một bản kết quả hoàn chỉnh; việc lỗi được giữ lại để thử lại hoặc giáo viên kiểm tra.
// Khi lỗi: transaction rollback toàn bộ thay đổi của bước hiện tại và trả mã lỗi không chứa nội dung bài viết.

import { examPolicy, sumBands, finalHalf, shortHighTerm } from './writing-policy.js';
import crypto from 'node:crypto';
import { buildErpGradePayload, deliverErpGrades } from './erp-sync.js';

const GRADING_VERSION = 1;
const TASK_CRITERIA = Object.freeze({
  1: Object.freeze(['TA', 'CC', 'LR', 'GRA']),
  2: Object.freeze(['TR', 'CC', 'LR', 'GRA'])
});
const WRITING_IMAGE_MAX_BYTES = 600 * 1024;
const WRITING_IMAGE_DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/;

export function buildTermTestWritingImageToken(secret, jobId) {
  return crypto.createHmac('sha256', String(secret || '')).update(String(jobId || ''), 'utf8').digest('hex');
}

export function verifyTermTestWritingImageToken(secret, jobId, suppliedToken) {
  const expected = Buffer.from(buildTermTestWritingImageToken(secret, jobId), 'utf8');
  const supplied = Buffer.from(String(suppliedToken || ''), 'utf8');
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

export function decodeTermTestWritingImageDataUrl(dataUrl) {
  const match = WRITING_IMAGE_DATA_URL.exec(String(dataUrl || ''));
  if (!match) {
    throw new TermTestWritingGradingError(
      'WRITING_GRADING_IMAGE_INVALID',
      'Ảnh đề Writing không hợp lệ.',
      422
    );
  }
  const compactBase64 = match[2].replace(/\s+/g, '');
  const body = Buffer.from(compactBase64, 'base64');
  const canonicalInput = compactBase64.replace(/=+$/, '');
  const canonicalOutput = body.toString('base64').replace(/=+$/, '');
  if (!body.length || body.length > WRITING_IMAGE_MAX_BYTES || canonicalInput !== canonicalOutput) {
    throw new TermTestWritingGradingError(
      'WRITING_GRADING_IMAGE_INVALID',
      'Ảnh đề Writing không hợp lệ.',
      422
    );
  }
  return { mimeType: match[1], body };
}

export class TermTestWritingGradingError extends Error {
  constructor(code, message, httpStatus = 409) {
    super(message);
    this.name = 'TermTestWritingGradingError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function numericOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function cleanText(value, maximum = 120_000) {
  return String(value ?? '').replace(/\u0000/g, '').slice(0, maximum);
}

function validateBand(value, field = 'score') {
  const band = Number(value);
  if (!Number.isFinite(band) || band < 0 || band > 9 || Math.round(band * 2) !== band * 2) {
    throw new TermTestWritingGradingError(
      'WRITING_GRADING_INVALID_BAND',
      `${field} phải từ 0 đến 9 và theo bước 0,5.`,
      400
    );
  }
  return band;
}

export function calculateWritingTaskScore(criteria) {
  if (!Array.isArray(criteria) || criteria.length !== 4) {
    throw new TermTestWritingGradingError(
      'WRITING_GRADING_MISSING_CRITERIA',
      'Mỗi Task phải có đủ bốn tiêu chí.',
      400
    );
  }
  const average = criteria.reduce((sum, criterion) => sum + validateBand(criterion.bandScore), 0) / 4;
  return Math.floor((average * 2) + 1e-9) / 2;
}

export function calculateTermTestWritingOverall(task1Score, task2Score) {
  const task1 = validateBand(task1Score, 'Task 1');
  const task2 = validateBand(task2Score, 'Task 2');
  return Math.ceil((((task1 + (2 * task2)) / 3) * 2) - 1e-9) / 2;
}

function countWords(value) {
  // Ký tự định dạng vô hình không phải nội dung bài làm và không được tạo việc chấm AI.
  const normalized = cleanText(value).replace(/\p{Default_Ignorable_Code_Point}/gu, '').trim();
  return normalized ? normalized.split(/\s+/u).length : 0;
}

function normalizeComponent(component, index) {
  const code = cleanText(component?.code || `component_${index + 1}`, 80).trim();
  if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(code)) {
    throw new TermTestWritingGradingError(
      'WRITING_GRADING_INVALID_COMPONENT',
      'Mã khía cạnh chấm không hợp lệ.',
      400
    );
  }
  return {
    code,
    label: cleanText(component?.label || code, 200).trim(),
    summary: cleanText(component?.summary, 30_000),
    feedback: cleanText(component?.feedback, 80_000)
  };
}

function normalizeTaskResult(taskNumber, input) {
  const expectedCodes = TASK_CRITERIA[taskNumber];
  if (!expectedCodes) {
    throw new TermTestWritingGradingError('WRITING_GRADING_INVALID_TASK', 'Task Writing không hợp lệ.', 400);
  }
  const criteria = Array.isArray(input?.criteria) ? input.criteria : [];
  const uniqueCodes = new Set(criteria.map(item => cleanText(item?.code, 10).trim().toUpperCase()));
  if (criteria.length !== 4 || uniqueCodes.size !== 4 || expectedCodes.some(code => !uniqueCodes.has(code))) {
    throw new TermTestWritingGradingError(
      'WRITING_GRADING_MISSING_CRITERIA',
      `Task ${taskNumber} chưa đủ đúng bốn tiêu chí bắt buộc.`,
      400
    );
  }

  const normalizedCriteria = expectedCodes.map(code => {
    const source = criteria.find(item => cleanText(item?.code, 10).trim().toUpperCase() === code);
    const components = Array.isArray(source?.components)
      ? source.components.slice(0, 20).map(normalizeComponent)
      : [];
    return {
      code,
      name: cleanText(source?.name || code, 200).trim(),
      bandScore: validateBand(source?.bandScore, code),
      feedback: cleanText(source?.feedback, 120_000),
      components
    };
  });
  const taskScore = calculateWritingTaskScore(normalizedCriteria);
  if (input?.taskScore !== undefined && input?.taskScore !== null) {
    const reported = validateBand(input.taskScore, `Task ${taskNumber} overall`);
    if (Math.abs(reported - taskScore) > 0.001) {
      throw new TermTestWritingGradingError(
        'WRITING_GRADING_SCORE_MISMATCH',
        `Điểm tổng Task ${taskNumber} không khớp bốn tiêu chí.`,
        400
      );
    }
  }
  return {
    taskNumber,
    taskScore,
    criteria: normalizedCriteria,
    report: cleanText(input?.report, 180_000)
  };
}

async function inTransaction(pool, handler) {
  const client = typeof pool.connect === 'function' ? await pool.connect() : pool;
  const started = Date.now();
  try {
    await client.query('BEGIN');
    const result = await handler(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* Giữ lại lỗi gốc. */ }
    if (['40P01', '55P03', '40001'].includes(error?.code)) {
      console.error(JSON.stringify({ type: 'term_test_reliability', event: 'writing_grading_transaction_failed',
        sqlState: error.code, elapsedMs: Date.now() - started }));
    }
    throw error;
  } finally {
    if (client !== pool && typeof client.release === 'function') client.release();
  }
}

function buildRunKey(testSlug, attemptToken, taskNumber) {
  return `${testSlug}:${attemptToken}:task${taskNumber}:v${GRADING_VERSION}`;
}

function taskSource(taskDefinitions, taskNumber) {
  const taskId = `task${taskNumber}`;
  const task = Array.isArray(taskDefinitions)
    ? taskDefinitions.find(item => String(item?.id || '').toLowerCase() === taskId)
    : null;
  if (!task) {
    throw new TermTestWritingGradingError(
      'WRITING_GRADING_PROMPT_NOT_FOUND',
      `Không tìm thấy đề Writing ${taskId}.`,
      500
    );
  }
  const prompt = [task.prompt, task.followUp].map(value => cleanText(value, 40_000).trim()).filter(Boolean).join('\n\n');
  const rawImage = task.image && typeof task.image === 'object' ? task.image.src : task.image;
  return {
    prompt,
    imageUrl: cleanText(rawImage, 250_000).trim()
  };
}

function serializePending(runs) {
  const taskStates = Object.fromEntries(runs.map(run => [`task${Number(run.task_number)}`, run.status || 'queued']));
  const terminal = runs.some(run => run.status === 'review_required' || run.status === 'failed');
  return {
    status: terminal ? 'review_required' : (runs.length ? 'processing' : 'not_started'),
    ready: false,
    taskStates,
    task1Score: null,
    task2Score: null,
    writingScore: null,
    tasks: []
  };
}

async function readStatus(client, attemptToken, published = false) {
  const result = await client.query(`SELECT
    final.status AS final_status,
    (final.grading_version=run.grading_version AND run.id=CASE run.task_number
      WHEN 1 THEN final.task_1_run_id WHEN 2 THEN final.task_2_run_id END) AS selected_run,
    final.task_1_score,
    final.task_2_score,
    final.writing_score,
    final.ready_at,
    run.task_number,
    run.status,
    run.task_score,
    run.prompt_text, run.essay_text, run.word_count,
    run.result_json,
    run.completed_at
  FROM assessment.term_test_writing_grading_run AS run
  LEFT JOIN assessment.term_test_writing_grading_final AS final
    ON final.attempt_id = run.attempt_id
  WHERE run.attempt_id = $1::uuid
    AND run.grading_version = CASE
      WHEN $3::boolean AND to_jsonb(final)->>'writing_review_receipt_id' IS NOT NULL
      THEN final.grading_version ELSE $2 END
  ORDER BY run.task_number;`, [attemptToken, GRADING_VERSION, published]);
  const runs = result.rows;
  if (runs[0]?.final_status!=='ready' && runs.some(shortHighTerm)) {
    const states=runs.map(r=>shortHighTerm(r)?{task_number:r.task_number,status:'review_required'}:r);
    return {...serializePending(states),reviewReason:'short_high'};
  }
  // A final can point at a different review. Never pair its score with the initial feedback.
  if (runs[0]?.final_status === 'ready' && runs.some(r=>r.result_json?.policy?.version==='term-final-half-v2')
      && runs.some(r=>r.selected_run !== true)) {
    return { ...serializePending(runs.map(r=>({task_number:r.task_number,status:'review_required'}))),
      reviewReason:'writing_run_mismatch' };
  }
  if (!runs.length || runs[0].final_status !== 'ready') return serializePending(runs);
  return {
    status: 'ready',
    ready: true,
    taskStates: Object.fromEntries(runs.map(run => [`task${Number(run.task_number)}`, 'complete'])),
    task1Score: numericOrNull(runs[0].task_1_score),
    task2Score: numericOrNull(runs[0].task_2_score),
    writingScore: numericOrNull(runs[0].writing_score),
    readyAt: runs[0].ready_at,
    tasks: runs.map(run => ({
      ...(run.result_json || {}),
      ...(run.result_json?.policy?.version==='term-final-half-v2' ? {
        reviewTextSha256:typeof run.essay_text==='string' ? crypto.createHash('sha256').update(run.essay_text,'utf8').digest('hex') : null,
        lengthReview:reviewLength(Number(run.task_number),run.word_count,run.result_json),
        evidenceReview:reviewEvidence(Number(run.task_number),run.prompt_text,run.essay_text,run.result_json)
      } : {}),
      taskNumber: Number(run.task_number),
      taskScore: numericOrNull(run.task_score),
      wordCount: Number(run.word_count || 0),
      completedAt: run.completed_at
    }))
  };
}

async function refreshFinal(client, attemptId) {
  const runsResult = await client.query(`SELECT id::text, task_number, task_score, status, result_json, word_count
  FROM assessment.term_test_writing_grading_run
  WHERE attempt_id = $1::uuid
    AND grading_version = $2
  ORDER BY task_number;`, [attemptId, GRADING_VERSION]);
  if (!runsResult.rows.length || runsResult.rows.some(row => row.status !== 'complete')) {
    await client.query(`INSERT INTO assessment.term_test_writing_grading_final (
      attempt_id, grading_version, status
    ) VALUES ($1::uuid, $2, 'waiting')
    ON CONFLICT (attempt_id) DO NOTHING;`, [attemptId, GRADING_VERSION]);
    return null;
  }
  const task1 = runsResult.rows.find(row => Number(row.task_number) === 1);
  const task2 = runsResult.rows.find(row => Number(row.task_number) === 2);
  if (!task2 || (runsResult.rows.length > 1 && !task1)) {
    await client.query(`INSERT INTO assessment.term_test_writing_grading_final (
      attempt_id, grading_version, status
    ) VALUES ($1::uuid, $2, 'waiting')
    ON CONFLICT (attempt_id) DO NOTHING;`, [attemptId, GRADING_VERSION]);
    return null;
  }
  const policy = runsResult.rows.find(r=>r.result_json?.policy)?.result_json.policy;
  if (policy && (policy.version !== 'term-final-half-v2' || runsResult.rows.length !== policy.required.length ||
      runsResult.rows.some((r,i)=>Number(r.task_number)!==policy.required[i] ||
        r.result_json.policy?.examId!==policy.examId || r.result_json.policy?.version!==policy.version))) {
    throw new TermTestWritingGradingError('WRITING_EXAM_MISMATCH','Cần xác minh kỳ thi và các Task.',409);
  }
  if (runsResult.rows.some(shortHighTerm)) return null;
  const writingScore = policy ? finalHalf(runsResult.rows.map(r=>r.result_json.halfSum)) : task1
    ? calculateTermTestWritingOverall(task1.task_score, task2.task_score)
    : validateBand(task2.task_score, 'Task 2');
  await client.query(`INSERT INTO assessment.term_test_writing_grading_final (
    attempt_id, grading_version, task_1_run_id, task_2_run_id,
    task_1_score, task_2_score, writing_score, status, ready_at, updated_at
  ) VALUES ($1::uuid, $2, $3::uuid, $4::uuid, $5::numeric, $6::numeric, $7::numeric, 'ready', now(), now())
  ON CONFLICT (attempt_id) DO UPDATE SET
    grading_version = EXCLUDED.grading_version,
    task_1_run_id = EXCLUDED.task_1_run_id,
    task_2_run_id = EXCLUDED.task_2_run_id,
    task_1_score = EXCLUDED.task_1_score,
    task_2_score = EXCLUDED.task_2_score,
    writing_score = EXCLUDED.writing_score,
    status = 'ready',
    ready_at = COALESCE(assessment.term_test_writing_grading_final.ready_at, now()),
    updated_at = now()
  WHERE NOT $8::boolean OR assessment.term_test_writing_grading_final.status <> 'ready';`, [
    attemptId,
    GRADING_VERSION,
    task1?.id || null,
    task2.id,
    task1?.task_score ?? null,
    task2.task_score,
    writingScore, Boolean(policy)
  ]);
  return writingScore;
}

export function createTermTestWritingGradingService({ pool, syncErpGrades = null, resolveExam = null }) {
  async function lockAttemptForJob(client, jobId) {
    // Lock the attempt before any job/run rows. The final result references both
    // Task runs, so taking a Task lock first can deadlock with a duplicate callback.
    const { rows } = await client.query(`SELECT attempt.id::text
      FROM assessment.term_test_attempt AS attempt
      WHERE attempt.id = (
        SELECT run.attempt_id FROM assessment.term_test_writing_grading_job AS job
        JOIN assessment.term_test_writing_grading_run AS run ON run.id = job.run_id
        WHERE job.id = $1::uuid
      )
      FOR NO KEY UPDATE OF attempt;`, [jobId]);
    return rows[0]?.id ?? null;
  }

  function ensureSubmission(input) {
    return inTransaction(pool, client=>ensureSubmissionInTransaction(client,input));
  }

  async function ensureSubmissionInTransaction(client, {attemptToken,testSlug,taskDefinitions}) {
    const attemptResult = await client.query(`SELECT id::text, test_slug, writing_scope, definition_version, erp_course_class_id,
      writing_task_1, writing_task_2, writing_submitted_at
    FROM assessment.term_test_attempt
    WHERE id = $1::uuid
      AND test_slug = $2
      AND completed_at IS NOT NULL
      AND writing_submitted_at IS NOT NULL
    FOR UPDATE;`, [attemptToken, testSlug]);
    if (attemptResult.rows.length !== 1) {
      throw new TermTestWritingGradingError(
        'WRITING_GRADING_ATTEMPT_NOT_READY',
        'Bài Writing chưa được máy chủ xác nhận nộp.',
        409
      );
    }

    const attempt = attemptResult.rows[0];
    if (attempt.writing_scope === 'lr_only') return {
      status:'not_applicable',ready:false,taskStates:{},task1Score:null,task2Score:null,writingScore:null,tasks:[]
    };
    // Quyết định bài trắng từ nội dung canonical đã nộp, không tin payload gọi lại.
    const essays = { 1: cleanText(attempt.writing_task_1, 120_000), 2: cleanText(attempt.writing_task_2, 180_000) };
    const taskNumbers = Array.from(taskDefinitions || [])
      .map(task => Number(String(task?.id || '').replace(/\D/g, '')))
      .filter(taskNumber => [1, 2].includes(taskNumber));
    if (!taskNumbers.length || new Set(taskNumbers).size !== taskNumbers.length) {
      throw new TermTestWritingGradingError(
        'WRITING_GRADING_TASKS_INVALID',
        'Cấu hình đề Writing không có Task hợp lệ.',
        500
      );
    }
    const policy = resolveExam ? examPolicy(await resolveExam(client, attempt), attempt) : null;
    if (policy && (taskNumbers.length !== policy.required.length || policy.required.some(n=>!taskNumbers.includes(n)))) {
      throw new TermTestWritingGradingError('WRITING_GRADING_TASKS_INVALID','Thiếu Task của kỳ thi.',409);
    }
    for (const taskNumber of taskNumbers) {
      const source = taskSource(taskDefinitions, taskNumber);
      const runKey = buildRunKey(testSlug, attemptToken, taskNumber);
      const blank = countWords(essays[taskNumber]) === 0;
      const ruleResult = blank ? {
        taskNumber,taskScore:0,criteria:[],gradingMethod:'blank_rule',ruleVersion:'blank-writing-v1',
        reasonCode:'BLANK_SUBMISSION',source:{attemptId:attemptToken,taskNumber,submittedAt:attempt.writing_submitted_at},
        report:'## Điểm theo quy tắc bài trắng\n\nKhông có nội dung bài làm. Task bắt buộc đã được máy chủ xác nhận nộp nhận Band 0. Không gọi AI và không tạo nhận xét từ vựng hoặc ngữ pháp.'
      } : null;
      await client.query(`INSERT INTO assessment.term_test_writing_grading_run (
        attempt_id, task_number, grading_version, run_key,
        prompt_text, prompt_image_url, essay_text, word_count, status,task_score,result_json,completed_at
      ) VALUES ($1::uuid, $2, $3, $4, $5, NULLIF($6, ''), $7, $8, $9,$10,$11::jsonb,
        CASE WHEN $9='complete' THEN now() ELSE NULL END)
      ON CONFLICT (attempt_id, task_number, grading_version) DO NOTHING;`, [
        attemptToken,
        taskNumber,
        GRADING_VERSION,
        runKey,
        source.prompt,
        source.imageUrl,
        essays[taskNumber],
        countWords(essays[taskNumber]),blank?'complete':'queued',blank?0:null,policy ? JSON.stringify({...ruleResult,policy, ...(blank ? {halfSum:0} : {})}) : ruleResult?JSON.stringify(ruleResult):null
      ]);
      const runResult = await client.query(`SELECT id::text,status
      FROM assessment.term_test_writing_grading_run
      WHERE attempt_id = $1::uuid AND task_number = $2 AND grading_version = $3;`, [
        attemptToken,
        taskNumber,
        GRADING_VERSION
      ]);
      if (runResult.rows[0].status !== 'complete') await client.query(`INSERT INTO assessment.term_test_writing_grading_job (
        run_id, job_type, idempotency_key, status, max_attempts, next_attempt_at
      ) VALUES ($1::uuid, 'dispatch', $2, 'queued', 8, now())
      ON CONFLICT (idempotency_key) DO NOTHING;`, [
        runResult.rows[0].id,
        `${runKey}:dispatch`
      ]);
    }
    const prior = await readStatus(client,attemptToken);
    if (prior.reviewReason==='writing_run_mismatch') return readStatus(client,attemptToken,true);
    if (!prior.ready) await refreshFinal(client, attemptToken);
    // Dùng hàng việc hiện có để gửi điểm 0 bền vững, không chuyển bài trắng sang AI.
    // Việc collect có nhãn blank_rule được claimJobs xử lý nội bộ trước khi trả việc cho n8n.
    const localRuns = await client.query(`SELECT id::text,run_key FROM assessment.term_test_writing_grading_run
      WHERE attempt_id=$1 AND grading_version=$2 ORDER BY task_number DESC`,[attemptToken,GRADING_VERSION]);
    const status = await readStatus(client,attemptToken);
    if (status.ready && status.tasks.length && status.tasks.every(t=>t.gradingMethod==='blank_rule')) {
      await client.query(`INSERT INTO assessment.term_test_writing_grading_job
        (run_id,job_type,idempotency_key,status,max_attempts,next_attempt_at)
        VALUES($1,'collect',$2,'queued',120,now()) ON CONFLICT(idempotency_key) DO NOTHING`,
        [localRuns.rows[0].id,`${testSlug}:${attemptToken}:v${GRADING_VERSION}:blank-portal`]);
    }
    return readStatus(client, attemptToken);
  }

  async function claimJobs({ workerId, limit = 4 }) {
    const safeWorkerId = cleanText(workerId, 100).trim();
    const safeLimit = Math.max(1, Math.min(10, Number(limit) || 4));
    if (!/^[A-Za-z0-9_.:-]{3,100}$/.test(safeWorkerId)) {
      throw new TermTestWritingGradingError('WRITING_GRADING_INVALID_WORKER', 'Mã tiến trình không hợp lệ.', 400);
    }
    const jobs = await inTransaction(pool, async client => {
      // Khóa chỉ tồn tại trong transaction cấp việc để mọi webhook cùng giữ một giới hạn toàn hệ thống.
      // Dữ liệu vào là số việc đang giữ lease; kết quả là tối đa bốn job processing trên toàn bộ lớp.
      // Khi đã đủ bốn suất, worker nhận mảng rỗng và bài vẫn nằm nguyên trong hàng chờ.
      await client.query('SELECT pg_advisory_xact_lock(67092026);');
      const capacity = await client.query(`SELECT count(*)::int AS active
        FROM assessment.term_test_writing_grading_job job
        JOIN assessment.term_test_writing_grading_run run ON run.id=job.run_id
        JOIN assessment.term_test_attempt attempt ON attempt.id=run.attempt_id
        WHERE job.status='processing' AND job.lease_until>now() AND attempt.writing_scope='exam';`);
      const available = Math.max(0, 4 - Number(capacity.rows[0].active));
      if (available === 0) return [];
      const claimed = await client.query(`WITH candidates AS (
        SELECT job.id,
          CASE
            WHEN job.job_type = 'dispatch'
              AND grading_run.run_key ~ '^term-test-[12](:|-)'
            THEN interval '180 minutes'
            ELSE interval '10 minutes'
          END AS lease_duration
        FROM assessment.term_test_writing_grading_job AS job
        JOIN assessment.term_test_writing_grading_run AS grading_run ON grading_run.id = job.run_id
        JOIN assessment.term_test_attempt AS attempt ON attempt.id=grading_run.attempt_id
        WHERE (
          job.status IN ('queued', 'retry_wait')
          OR (job.status = 'processing' AND job.lease_until < now())
        )
          AND job.next_attempt_at <= now()
          AND attempt.writing_scope='exam'
        ORDER BY CASE WHEN job.job_type='collect' THEN 0 ELSE 1 END, job.next_attempt_at, job.created_at
        FOR UPDATE OF job SKIP LOCKED
        LIMIT $2
      ), updated AS (
        UPDATE assessment.term_test_writing_grading_job AS job
        SET status = 'processing',
            worker_id = $1,
            leased_at = now(),
            lease_until = now() + candidates.lease_duration,
            attempt_count = attempt_count + 1,
            updated_at = now()
        FROM candidates
        WHERE job.id = candidates.id
        RETURNING job.*
      )
      SELECT
        updated.id::text AS job_id,
        updated.job_type,
        updated.attempt_count,
        updated.max_attempts,
        run.run_key,
        run.task_number,
        run.prompt_text,
        run.prompt_image_url,
        run.essay_text,
        run.word_count,
        run.lark_record_id,run.attempt_id::text AS attempt_id,
        run.result_json->>'gradingMethod' AS grading_method
      FROM updated
      JOIN assessment.term_test_writing_grading_run AS run ON run.id = updated.run_id
      ORDER BY updated.created_at;`, [safeWorkerId, Math.min(safeLimit, available)]);
      return claimed.rows;
    });
    const aiJobs=[];
    for (const row of jobs) {
      if (row.grading_method === 'blank_rule') {
        try {
          const grading=await readStatus(pool,row.attempt_id);
          if (!grading.ready) throw new Error('BLANK_FINAL_NOT_READY');
          const found=await pool.query(`SELECT id::text AS attempt_token,test_slug,
            erp_course_class_id::text AS class_id,erp_student_contact_id::text AS student_id,
            class_name_snapshot AS class_name,combined_result FROM assessment.term_test_attempt
            WHERE id=$1 AND writing_scope='exam' AND writing_submitted_at IS NOT NULL`,[row.attempt_id]);
          if (found.rows.length!==1) throw new Error('BLANK_IDENTITY_NOT_FOUND');
          const attempt=found.rows[0];
          if (typeof syncErpGrades==='function' && attempt.class_name!=='CODEXDEMO806') {
            const status=await deliverErpGrades(syncErpGrades,buildErpGradePayload(attempt,attempt.combined_result,{writing:grading.writingScore}));
            if (syncErpGrades.durableDelivery!==true && status!=='synced') throw new Error('BLANK_PORTAL_ACK_INVALID');
          }
          const completed=await pool.query(`UPDATE assessment.term_test_writing_grading_job SET status='complete',
            completed_at=now(),lease_until=NULL,last_error_code=NULL,updated_at=now()
            WHERE id=$1 AND worker_id=$2 AND status='processing'`,[row.job_id,safeWorkerId]);
          if (completed.rowCount!==1) throw new Error('BLANK_PORTAL_LEASE_CHANGED');
        } catch {
          await failJob({jobId:row.job_id,workerId:safeWorkerId,errorCode:'WRITING_BLANK_PORTAL_SYNC_FAILED'});
        }
        continue;
      }
      aiJobs.push({
        jobId: row.job_id,
        jobType: row.job_type,
        attemptCount: Number(row.attempt_count),
        maxAttempts: Number(row.max_attempts),
        runKey: row.run_key,
        taskNumber: Number(row.task_number),
        prompt: row.job_type === 'dispatch' ? row.prompt_text : '',
        imageUrl: row.job_type === 'dispatch' ? (row.prompt_image_url || '') : '',
        essay: row.job_type === 'dispatch' ? row.essay_text : '',
        wordCount: Number(row.word_count || 0),
        sourceRecordId: row.lark_record_id || null
      });
    }
    return aiJobs;
  }

  async function completeDispatch({ jobId, workerId, sourceRecordId = null }) {
    return inTransaction(pool, async client => {
      const attemptId = await lockAttemptForJob(client, jobId);
      const jobResult = await client.query(`SELECT
        job.id::text, job.status, job.job_type, job.worker_id,
        run.id::text AS run_id, run.run_key
      FROM assessment.term_test_writing_grading_job AS job
      JOIN assessment.term_test_writing_grading_run AS run ON run.id = job.run_id
      WHERE job.id = $1::uuid AND run.attempt_id = $2::uuid
      FOR NO KEY UPDATE OF job, run;`, [jobId, attemptId]);
      if (jobResult.rows.length !== 1) {
        throw new TermTestWritingGradingError('WRITING_GRADING_JOB_NOT_FOUND', 'Không tìm thấy việc chấm.', 404);
      }
      const job = jobResult.rows[0];
      if (job.job_type !== 'dispatch') {
        throw new TermTestWritingGradingError('WRITING_GRADING_JOB_TYPE_MISMATCH', 'Sai loại việc chấm.', 409);
      }
      if (job.status === 'complete') return { status: 'duplicate', runKey: job.run_key };
      if (job.status !== 'processing' || job.worker_id !== workerId) {
        throw new TermTestWritingGradingError('WRITING_GRADING_JOB_LEASE_MISMATCH', 'Việc chấm không thuộc tiến trình này.', 409);
      }
      await client.query(`UPDATE assessment.term_test_writing_grading_job
      SET status = 'complete', completed_at = now(), lease_until = NULL, updated_at = now()
      WHERE id = $1::uuid;`, [jobId]);
      await client.query(`UPDATE assessment.term_test_writing_grading_run
      SET status = 'grading',
          lark_record_id = COALESCE(NULLIF($2, ''), lark_record_id),
          started_at = COALESCE(started_at, now()),
          updated_at = now()
      WHERE id = $1::uuid;`, [job.run_id, cleanText(sourceRecordId, 100)]);
      await client.query(`INSERT INTO assessment.term_test_writing_grading_job (
        run_id, job_type, idempotency_key, status, max_attempts, next_attempt_at
      ) VALUES ($1::uuid, 'collect', $2, 'retry_wait', 120, now() + interval '45 seconds')
      ON CONFLICT (idempotency_key) DO NOTHING;`, [job.run_id, `${job.run_key}:collect`]);
      return { status: 'accepted', runKey: job.run_key };
    });
  }

  async function completeResult({ jobId, workerId, runKey, sourceRecordId = null, result }) {
    const stored = await inTransaction(pool, async client => {
      const attemptId = await lockAttemptForJob(client, jobId);
      const jobResult = await client.query(`SELECT
        job.id::text, job.status, job.job_type, job.worker_id,
        COALESCE(job.lease_until > clock_timestamp(), false) AS lease_live,
        run.id::text AS run_id, run.run_key, run.task_number, run.attempt_id::text AS attempt_id,
        run.grading_version,run.result_json->'policy' AS policy,run.result_json AS saved_result,attempt.writing_scope,run.status AS run_status,run.result_json->>'gradingMethod' AS grading_method
      FROM assessment.term_test_writing_grading_job AS job
      JOIN assessment.term_test_writing_grading_run AS run ON run.id = job.run_id
      JOIN assessment.term_test_attempt AS attempt ON attempt.id=run.attempt_id
      WHERE job.id = $1::uuid AND run.attempt_id = $2::uuid
      FOR NO KEY UPDATE OF job, run;`, [jobId, attemptId]);
      if (jobResult.rows.length !== 1) {
        throw new TermTestWritingGradingError('WRITING_GRADING_JOB_NOT_FOUND', 'Không tìm thấy việc thu kết quả.', 404);
      }
      const job = jobResult.rows[0];
      if (job.job_type !== 'collect' || job.run_key !== runKey) {
        throw new TermTestWritingGradingError('WRITING_GRADING_JOB_TYPE_MISMATCH', 'Kết quả không khớp lượt chấm.', 409);
      }
      // Never validate a different grading run against the primary run's essay.
      if (Number(job.grading_version) !== GRADING_VERSION) {
        const primary = await client.query(`SELECT 1 FROM assessment.term_test_writing_grading_run
          WHERE attempt_id=$1 AND grading_version=$2 AND result_json->>'policy' IS NOT NULL
          LIMIT 1`,[job.attempt_id,GRADING_VERSION]);
        if (job.policy || primary.rows.length) {
          throw new TermTestWritingGradingError('WRITING_POLICY_MISMATCH','Cần đối chiếu phiên chấm Writing.',409);
        }
      }
      if (result?.protocol==='criteria-v2' && (!job.policy || result.examId!==job.policy.examId ||
          result.taskNumber!==Number(job.task_number) || result.halfSum!==sumBands(result.taskNumber,result.criteria))) {
        throw new TermTestWritingGradingError('WRITING_GRADING_RESULT_MISMATCH','Gói chấm khác kỳ, Task hoặc tổng mức.',409);
      }
      // Check the canonical result before acknowledging a retry, including pending delivery.
      // Old classes and blank-rule receipts retain their original callback behavior.
      if (job.policy && job.run_status === 'complete' && job.grading_method !== 'blank_rule' &&
          job.writing_scope !== 'lr_only') {
        const replay = normalizeTaskResult(Number(job.task_number), result);
        const saved = job.saved_result;
        if (saved.taskNumber !== replay.taskNumber || saved.taskScore !== replay.taskScore ||
            saved.report !== replay.report || !isDeepStrictEqual(saved.criteria, replay.criteria) ||
            saved.halfSum !== sumBands(replay.taskNumber, replay.criteria)) {
          throw new TermTestWritingGradingError('WRITING_GRADING_RECEIPT_CONFLICT',
            'Đã nhận kết quả khác cho Task này. Giữ bản đã lưu để đối chiếu.', 409);
        }
      }
      if (job.status === 'complete') {
        return { status: 'duplicate', grading: await readStatus(client, job.attempt_id), portalSyncRequired: false };
      }
      if (job.status !== 'processing' || job.worker_id !== workerId || !job.lease_live) {
        throw new TermTestWritingGradingError('WRITING_GRADING_JOB_LEASE_MISMATCH', 'Việc thu kết quả không thuộc tiến trình này.', 409);
      }
      if (job.writing_scope==='lr_only' || job.grading_method==='blank_rule') {
        return {status:'duplicate',grading:await readStatus(client,job.attempt_id),portalSyncRequired:false};
      }
      if (job.run_status === 'complete' && typeof syncErpGrades === 'function') {
        // A previous callback saved the result and left only Portal delivery pending.
        const grading = await readStatus(client, job.attempt_id);
        if (grading.ready) return { status: 'accepted', grading, portalSyncRequired: true, attemptId: job.attempt_id };
      }
      // A response may arrive after the original Writing was replaced or withdrawn.
      // Compare every Task of this grading version, including a previously received sibling.
      if (job.policy && job.run_status !== 'complete') {
        const source = await client.query(`SELECT r.task_number,
            r.essay_text = CASE r.task_number WHEN 1 THEN a.writing_task_1 WHEN 2 THEN a.writing_task_2 END AS matches
          FROM assessment.term_test_writing_grading_run r
          JOIN assessment.term_test_attempt a ON a.id=r.attempt_id
          WHERE r.attempt_id=$1 AND r.grading_version=$2 AND a.writing_submitted_at IS NOT NULL
            AND a.superseded_at IS NULL
          ORDER BY r.task_number`,[job.attempt_id,GRADING_VERSION]);
        const required = job.policy.required;
        if (!Array.isArray(required) || source.rows.length !== required.length ||
            source.rows.some((r,i)=>r.matches !== true || Number(r.task_number) !== required[i])) {
          throw new TermTestWritingGradingError('WRITING_SOURCE_CHANGED',
            'Bài đã nộp không còn khớp với bài được chấm. Cần đối chiếu trước khi trả kết quả.',409);
        }
      }
      const normalized = normalizeTaskResult(Number(job.task_number), result);
      if (job.policy) {
        if ((result.protocol !== undefined && !['legacy-v1','criteria-v2'].includes(result.protocol))
          || (result.taskNumber !== undefined && result.taskNumber !== Number(job.task_number))) {
          throw new TermTestWritingGradingError('WRITING_GRADING_RESULT_MISMATCH','Gói chấm không khớp.',409);
        }
        normalized.policy = job.policy;
        normalized.protocol = result.protocol ?? 'legacy-v1';
        normalized.halfSum = sumBands(Number(job.task_number),result.criteria);
        normalized.rawMean = normalized.halfSum / 8;
      }

      for (const criterion of normalized.criteria) {
        await client.query(`INSERT INTO assessment.term_test_writing_grading_criterion (
          run_id, criterion_code, status, band_score, feedback, completed_at, updated_at
        ) VALUES ($1::uuid, $2, 'complete', $3::numeric, $4, now(), now())
        ON CONFLICT (run_id, criterion_code) DO UPDATE SET
          status = 'complete', band_score = EXCLUDED.band_score,
          feedback = EXCLUDED.feedback, completed_at = now(), updated_at = now();`, [
          job.run_id,
          criterion.code,
          criterion.bandScore,
          criterion.feedback
        ]);
        for (const component of criterion.components) {
          await client.query(`INSERT INTO assessment.term_test_writing_grading_component (
            run_id, criterion_code, component_code, status, label, summary, feedback, completed_at, updated_at
          ) VALUES ($1::uuid, $2, $3, 'complete', $4, $5, $6, now(), now())
          ON CONFLICT (run_id, component_code) DO UPDATE SET
            criterion_code = EXCLUDED.criterion_code,
            status = 'complete', label = EXCLUDED.label,
            summary = EXCLUDED.summary, feedback = EXCLUDED.feedback,
            completed_at = now(), updated_at = now();`, [
            job.run_id,
            criterion.code,
            component.code,
            component.label,
            component.summary,
            component.feedback
          ]);
        }
      }

      await client.query(`UPDATE assessment.term_test_writing_grading_run
      SET status = 'complete',
          lark_record_id = COALESCE(NULLIF($2, ''), lark_record_id),
          task_score = $3::numeric,
          result_json = $4::jsonb,
          last_error_code = NULL,
          completed_at = now(),
          updated_at = now()
      WHERE id = $1::uuid;`, [
        job.run_id,
        cleanText(sourceRecordId, 100),
        normalized.taskScore,
        JSON.stringify(normalized)
      ]);
      await refreshFinal(client, job.attempt_id);
      const grading = await readStatus(client, job.attempt_id);
      const portalSyncRequired = grading.ready && typeof syncErpGrades === 'function';
      if (!portalSyncRequired) {
        await client.query(`UPDATE assessment.term_test_writing_grading_job
        SET status = 'complete', completed_at = now(), lease_until = NULL,
            last_error_code = NULL, updated_at = now()
        WHERE id = $1::uuid;`, [jobId]);
      }
      return {
        status: 'accepted',
        grading,
        portalSyncRequired,
        attemptId: job.attempt_id
      };
    });

    if (!stored.portalSyncRequired) {
      return { status: stored.status, grading: stored.grading, portalSyncStatus: 'not_applicable' };
    }

    const attemptResult = await pool.query(`SELECT
      id::text AS attempt_token,
      test_slug,
      erp_course_class_id::text AS class_id,
      erp_student_contact_id::text AS student_id,
      class_name_snapshot AS class_name,
      combined_result
    FROM assessment.term_test_attempt
    WHERE id = $1::uuid
      AND completed_at IS NOT NULL
      AND writing_submitted_at IS NOT NULL;`, [stored.attemptId]);
    if (attemptResult.rows.length !== 1) {
      throw new TermTestWritingGradingError(
        'WRITING_PORTAL_ATTEMPT_NOT_FOUND',
        'Không tìm thấy bài đã hoàn tất để ghi điểm Writing.',
        500
      );
    }

    const attempt = attemptResult.rows[0];
    const isDemo = String(attempt.class_name || '').trim().toUpperCase() === 'CODEXDEMO806';
    let portalSyncStatus = 'not_applicable';
    if (!isDemo && /^term-test-[1-9][0-9]*$/.test(String(attempt.test_slug || ''))) {
      try {
        portalSyncStatus = await deliverErpGrades(syncErpGrades, buildErpGradePayload(
          attempt,
          attempt.combined_result,
          { writing: stored.grading.writingScore }
        ));
      } catch {
        // Giữ job ở trạng thái processing để n8n gọi /fail và đưa lại vào hàng chờ.
        // Kết quả chấm đã được lưu; chỉ riêng bước ghi Portal sẽ tự thử lại.
        throw new TermTestWritingGradingError(
          'WRITING_PORTAL_SYNC_FAILED',
          'Portal đang bận; hệ thống sẽ tự thử ghi lại điểm Writing.',
          503
        );
      }
    }

    const status = await inTransaction(pool, async client => {
      const finalized = await client.query(`UPDATE assessment.term_test_writing_grading_job
      SET status = 'complete', completed_at = now(), lease_until = NULL,
          last_error_code = NULL, updated_at = now()
      WHERE id = $1::uuid
        AND status = 'processing'
        AND worker_id = $2
      RETURNING id::text;`, [jobId, workerId]);
      if (finalized.rows.length === 1) return 'accepted';
      const { rows: [current] } = await client.query(`SELECT status, worker_id
        FROM assessment.term_test_writing_grading_job WHERE id = $1::uuid`, [jobId]);
      if (current?.status === 'complete' && current.worker_id === workerId) return 'duplicate';
      throw new TermTestWritingGradingError(
        'WRITING_GRADING_JOB_LEASE_MISMATCH',
        'Việc ghi điểm Portal không còn thuộc tiến trình này.',
        409
      );
    });
    return { status, grading: stored.grading, portalSyncStatus };
  }

  async function failJob({ jobId, workerId, errorCode }) {
    const safeCode = cleanText(errorCode || 'WRITING_GRADING_WORKER_FAILED', 100).trim().toUpperCase();
    if (!/^[A-Z0-9_:-]{3,100}$/.test(safeCode)) {
      throw new TermTestWritingGradingError('WRITING_GRADING_INVALID_ERROR', 'Mã lỗi không hợp lệ.', 400);
    }
    return inTransaction(pool, async client => {
      const attemptId = await lockAttemptForJob(client, jobId);
      const jobResult = await client.query(`SELECT
        job.id::text, job.status, job.worker_id, job.job_type,
        job.attempt_count, job.max_attempts, job.run_id::text,
        run.run_key
      FROM assessment.term_test_writing_grading_job AS job
      JOIN assessment.term_test_writing_grading_run AS run ON run.id = job.run_id
      WHERE job.id = $1::uuid AND run.attempt_id = $2::uuid
      FOR NO KEY UPDATE OF job, run;`, [jobId, attemptId]);
      if (jobResult.rows.length !== 1) {
        throw new TermTestWritingGradingError('WRITING_GRADING_JOB_NOT_FOUND', 'Không tìm thấy việc lỗi.', 404);
      }
      const job = jobResult.rows[0];
      if (job.status === 'complete') return { status: 'already_complete' };
      if (job.status !== 'processing' || job.worker_id !== workerId) {
        throw new TermTestWritingGradingError('WRITING_GRADING_JOB_LEASE_MISMATCH', 'Việc lỗi không thuộc tiến trình này.', 409);
      }
      const terminal = Number(job.attempt_count) >= Number(job.max_attempts);
      const delaySeconds = job.job_type === 'collect'
        ? Math.min(300, 45 * Math.max(1, Number(job.attempt_count)))
        : Math.min(3600, 30 * (2 ** Math.min(6, Number(job.attempt_count) - 1)));
      await client.query(`UPDATE assessment.term_test_writing_grading_job
      SET status = $2,
          next_attempt_at = CASE WHEN $2 = 'failed' THEN next_attempt_at ELSE now() + ($3 * interval '1 second') END,
          lease_until = NULL,
          last_error_code = $4,
          completed_at = CASE WHEN $2 = 'failed' THEN now() ELSE NULL END,
          updated_at = now()
      WHERE id = $1::uuid;`, [jobId, terminal ? 'failed' : 'retry_wait', delaySeconds, safeCode]);
      await client.query(`UPDATE assessment.term_test_writing_grading_run
      SET status = $2,
          last_error_code = $3,
          updated_at = now()
      WHERE id = $1::uuid
        AND status <> 'complete';`, [job.run_id, terminal ? 'review_required' : (job.job_type === 'collect' ? 'grading' : 'retry_wait'), safeCode]);
      return {
        status: terminal ? 'review_required' : 'retry_wait',
        runKey: job.run_key,
        retryAfterSeconds: terminal ? null : delaySeconds
      };
    });
  }

  async function getStatus(attemptToken) {
    return readStatus(pool, attemptToken, true);
  }

  async function getJobImage(jobId) {
    const result = await pool.query(`SELECT run.prompt_image_url
    FROM assessment.term_test_writing_grading_job AS job
    JOIN assessment.term_test_writing_grading_run AS run ON run.id = job.run_id
    WHERE job.id = $1::uuid
      AND run.task_number = 1;`, [jobId]);
    return result.rows[0]?.prompt_image_url || null;
  }

  return { getInheritedStatus: resolveExam ? token => inheritedWriting(pool,token) : undefined, ensureSubmission, ensureSubmissionInTransaction, claimJobs, completeDispatch, completeResult, failJob, getStatus, getJobImage };
}
