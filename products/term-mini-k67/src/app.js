import { teacherWritingReview } from './teacher-writing-review.js';
// Ứng dụng K67 chỉ phục vụ thi, chấm Term/Mini và đăng nhập giảng viên.
import { mountSubmissionStatus } from './submission-status.mjs';
import { closeExpiredTerm1TimerSessions, mountTerm1ListeningTimer, mountTerm1TimerTeacher, readTerm1TimerRoom, useSharedTerm1AudioClock } from './term1-listening-timer.js';
import { mountExamClock } from './exam-clock.mjs';
import { assertAudioOwner as assertSubmissionOwner } from './audio-owner.js';
import crypto from "node:crypto";
import { mountTermStudentIdentity } from './student-identity.js';
import { mountDesignDemo } from "./design-demo.js";
import { mountDesignTrial } from './design-trial.js';
import express from "express";
import {mountReadiness} from './readiness.js';
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { z } from "zod";
import { createAuthService } from "./auth.js";
import { createContextGuard } from './context-guard.js';
import {createPendingReads,createRequestReads} from './pending-reads.js';
import { mountMiniAnswerSheet } from './mini-answer-sheet.js';
import { mountMiniPaperOffline } from './mini-paper-offline.js';
import { mountMiniCbtOffline } from './mini-cbt-offline.js';
import { mountMiniCbtJourney, mountPretestCbtJourney, mountPretestPaperJourney, mountTerm1CbtJourney, mountTerm2CbtJourney, mountTerm1PaperJourney, mountTerm2PaperJourney } from './mini-cbt-journey.js';
import { mountExamOrder, readOfficialAttempt, officialResultReady } from './exam-order.js';
import {mountListeningImagePreparation} from './listening-images.js';
import { mountTerm1ListeningRetake } from './term1-listening-retake.js';
import { checkpointListeningAudio, AudioRecoveryError } from './audio-recovery.js';
import {mountAudioIncidents,audioTransaction,activateListeningProtection,guardListeningStart,listeningAudioSnapshot} from './audio-incidents.js';
import {mountAudioAccess,audioManifestFor,authorizeAudioSession} from './audio-access.js';
import {audioOwnerPool,audioOwnerContext,mountAudioOwner,claimAudioOwnerAtStart} from './audio-owner.js';
import {examRateIdentity,examRateKey} from './exam-rate-limit.js';
import { registerTermTestPlanning } from './term-test-planning.js';
import { registerTermTestResultStream } from './term-test-result-stream.js';
import { mountAnswerExplanations } from './answer-explanations.js';
import { mountTeacherAnswerExplanations } from './teacher-answer-explanations.js';
import {mountTeacherSavedProgress,readTeacherSavedProgress} from './teacher-saved-progress.js';
import {mountTeacherAudioRecovery} from './teacher-audio-recovery.js';
import {mountTeacherLrSubmissionHoldExport, mountTeacherSubmissionHoldExport} from './teacher-submission-hold.js';
import {mountReadinessTeacher} from './readiness-teacher.js';
import { findTermTestClientEventAttemptSql, termTestTeacherOptionsSql } from './sql.js';
import { completeReadingAttemptSql, fetchTermTestAttemptReviewSql, fetchTermTestResultSql, findTermTestExamSessionAssetSql, findTermTestListeningSubmissionSql, findAttemptForReadingSql, findActiveTermTestAttemptForStudentSql, findLatestTermTestAttemptForStudentSql, findTermTestAttemptSlugSql, findStudentForTermTestSql, insertProtectedListeningAttemptSql, insertTermTestExamSessionSql, insertListeningAttemptSql, findStudentForMiniTestSql, listTermTestTeacherOptionsSql, teacherResultsQuery, fetchTermTestTeacherAttemptReviewSql, fetchTermTestTeacherWritingDetailSql, listTermTestRosterSql, registerTemporaryTermTestStudentSql, resetDemoTermTestStudentSql, resumeTermTestExamSessionSql, resumeTermTestAttemptContentSql, saveReadingDraftSql, saveTermTestWritingSql, saveTermTestListeningDraftSql, startReadingAttemptSql, startTermTestListeningSessionSql, supersedeStaleTermTestExamSessionsSql, upsertMiniTestResultSql } from "./sql.js";
import { buildCombinedResult, buildListeningResult, gradeSection, parseStoredTest } from "./term-tests.js";
import { term1SubmissionGuardError } from './term1-submission-guard.js';
import { commitTerm1ListeningContinuation, term1ParallelEntryInUse, Term1ContinuationError } from './term1-section-continuation.js';
import { buildErpGradePayload, deliverErpGrades } from "./erp-sync.js";
import { buildMiniTestResult } from "./mini-tests.js";
import { buildTermTestWritingImageToken, decodeTermTestWritingImageDataUrl, TermTestWritingGradingError, verifyTermTestWritingImageToken } from "./term-test-writing-grading.js";

// The journal runtime is mounted separately on the server. An unavailable
// journal must not prevent the exam API from starting.
const mountTermJournal = process.env.EXAM_JOURNAL_ENABLED === '1'
  ? (await import('./exam-journal-runtime/adapters/term.mjs').catch(() => ({}))).mountTermJournal
  : undefined;
const { mountTerm1JournalCloud, mountMiniJournalCloud } = process.env.K67_TERM1_JOURNAL_PILOT_FILE
    || process.env.K67_MINI_JOURNAL_PILOT_FILE
  ? await import('./term1-journal-cloud/mount.mjs').catch(() => ({})) : {};

const classCodeSchema = z.string().trim().toUpperCase().regex(/^[A-Z0-9._-]{2,32}$/);

const testSlugSchema = z.string().trim().regex(/^(?:term-test-[1-9][0-9]*|mini-test-[a-z0-9-]+|pretest-lesson-16)$/);

const normalizeTemporaryStudentName = value => String(value || '').normalize('NFKC').trim().replace(/\s+/gu, ' ');

const temporaryStudentRegistrationSchema = z.object({
  classCode: classCodeSchema,
  studentName: z.string()
    .transform(normalizeTemporaryStudentName)
    .pipe(z.string().min(2).max(80).regex(/^[\p{L}\p{M} .'-]+$/u)),
  temporaryCode: z.string()
    .transform(value => String(value || '').normalize('NFKC').trim().toUpperCase())
    .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,15}$/))
});

const answersSchema = z.record(
  z.string().regex(/^(?:[1-9]|[1-3][0-9]|40)$/),
  z.string().max(120)
).superRefine((answers, context) => {
  if (Object.keys(answers).length > 40) {
    context.addIssue({ code: 'custom', message: 'Mỗi phần chỉ nhận tối đa 40 câu.' });
  }
});

const listeningSubmissionSchema = z.object({
  classCode: classCodeSchema,
  studentRef: z.string().uuid(),
  clientSubmissionId: z.string().uuid(),
  examSessionToken: z.string().uuid().optional(),
  draftRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  submissionIntent: z.enum(['manual','automatic']).optional(),
  answers: answersSchema
});

const readingSubmissionSchema = z.object({
  attemptToken: z.string().uuid(),
  draftRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  answers: answersSchema
});

const resultRequestSchema = z.object({ attemptToken: z.string().uuid() });
const officialIdentitySchema = z.object({
  classCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9._-]{2,32}$/),
  studentRef: z.uuid()
});

const demoResetSchema = z.object({
  classCode: z.literal('CODEXDEMO806'),
  testSlug: z.enum(['term-test-1', 'term-test-2', 'mini-test-lesson-5', 'pretest-lesson-16']),
  studentRef: z.string().uuid(),
  confirmation: z.literal('RESET_DEMO_STUDENT')
});

const examSessionPrepareSchema = z.object({
  classCode: classCodeSchema,
  studentRef: z.string().uuid(),
  examSessionToken: z.string().uuid().optional(),
  legacyElapsedSeconds: z.number().int().min(0).max(7200).optional().default(0)
});

const examSessionStartSchema = z.object({ examSessionToken: z.string().uuid(),
  ownerStartVersion:z.literal(2).optional(),
  audioStartGuardVersion:z.literal(1).optional(),
  generation:z.number().int().nonnegative().optional(),
  audioProtocolVersion:z.union([z.literal(0),z.literal(1)]).optional(),
  heardSeconds:z.number().min(0).max(7200).optional(),audioEventId:z.uuid().optional() });
const audioProgressSchema = z.object({examSessionToken:z.uuid(),heardSeconds:z.number().min(0).max(7200),
  state:z.enum(['playing','pause','waiting','stalled','pagehide','recovered','ended']),eventId:z.uuid().optional(),
  generation:z.number().int().nonnegative().optional()});

const attemptResumeSchema = z.object({
  classCode: classCodeSchema,
  studentRef: z.string().uuid(),
  attemptToken: z.string().uuid()
});

const activeAttemptSchema = z.object({
  classCode: classCodeSchema,
  studentRef: z.string().uuid()
});

const listeningDraftSchema = z.object({
  examSessionToken: z.string().uuid(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  answers: answersSchema
});

const readingStartSchema = z.object({ attemptToken: z.string().uuid() });

const readingDraftSchema = z.object({
  attemptToken: z.string().uuid(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  answers: answersSchema
});

const termTestClientEventSchema = z.object({
  attemptToken: z.string().uuid().optional(),
  examSessionToken: z.string().uuid().optional(),
  event: z.enum([
    'deadline_guard_started',
    'deadline_reached',
    'draft_retry_scheduled',
    'submit_started',
    'submit_failed',
    'attempt_resumed'
  ]),
  section: z.enum(['listening', 'reading']),
  build: z.string().trim().min(1).max(80),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  answeredCount: z.number().int().min(0).max(40).optional(),
  online: z.boolean().optional(),
  occurredAt: z.iso.datetime().optional()
}).refine(value => Boolean(value.attemptToken || value.examSessionToken), {
  message: 'Cần mã lượt thi để ghi sự kiện.'
});

const writingSubmissionSchema = z.object({
  attemptToken: z.string().uuid(),
  action: z.enum(['start', 'draft', 'submit']),
  task1: z.string().max(12_000),
  task2: z.string().max(12_000),
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional()
});

const writingGradingWorkerSchema = z.string().trim().regex(/^[A-Za-z0-9_.:-]{3,100}$/);

const writingGradingClaimSchema = z.object({
  workerId: writingGradingWorkerSchema,
  limit: z.number().int().min(1).max(10).optional().default(4)
});

const writingGradingImageParamsSchema = z.object({ jobId: z.string().uuid() });

const writingGradingImageQuerySchema = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/i) });

const writingGradingDispatchCompleteSchema = z.object({
  jobId: z.string().uuid(),
  workerId: writingGradingWorkerSchema,
  sourceRecordId: z.string().trim().max(100).optional()
});

const writingGradingComponentSchema = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,80}$/),
  label: z.string().trim().max(200).optional().default(''),
  summary: z.string().max(30_000).optional().default(''),
  feedback: z.string().max(80_000).optional().default('')
});

const writingGradingCriterionSchema = z.object({
  code: z.enum(['TA', 'TR', 'CC', 'LR', 'GRA']),
  name: z.string().trim().max(200).optional().default(''),
  bandScore: z.number().min(0).max(9).refine(value => Math.round(value * 2) === value * 2),
  feedback: z.string().max(120_000).optional().default(''),
  components: z.array(writingGradingComponentSchema).max(20).optional().default([])
});

const writingGradingResultSchema = z.object({
  jobId: z.string().uuid(),
  workerId: writingGradingWorkerSchema,
  runKey: z.string().trim().min(20).max(250),
  sourceRecordId: z.string().trim().max(100).optional(),
  result: z.object({
    taskScore: z.number().min(0).max(9).refine(value => Math.round(value * 2) === value * 2).optional(),
    criteria: z.array(writingGradingCriterionSchema).length(4),
    report: z.string().max(180_000).optional().default('')
  })
});

// A new envelope deliberately omits result. An old receiver must reject it.
const writingGradingV2Schema = writingGradingResultSchema.omit({result:true}).extend({
  resultV2: writingGradingResultSchema.shape.result.omit({taskScore:true}).extend({
    protocol:z.literal('criteria-v2'),
    taskNumber:z.union([z.literal(1),z.literal(2)]),
    examId:z.number().int().positive().safe(),
    halfSum:z.number().int().min(0).max(72)
  }).strict()
}).strict();

const writingGradingFailSchema = z.object({
  jobId: z.string().uuid(),
  workerId: writingGradingWorkerSchema,
  errorCode: z.string().trim().regex(/^[A-Z0-9_:-]{3,100}$/)
});

const teacherResultsQuerySchema = z.object({
  class: classCodeSchema,
  test: testSlugSchema
});

const teacherWritingDetailQuerySchema = teacherResultsQuerySchema.extend({
  student: z.string().uuid(),
  task: z.coerce.number().int().min(1).max(2)
});

const teacherAttemptReviewQuerySchema = teacherResultsQuerySchema.extend({
  student: z.string().uuid()
});

const miniTestTypeStatSchema = z.object({
  type: z.string().trim().min(1).max(160),
  correct: z.number().int().min(0).max(33),
  total: z.number().int().min(1).max(33)
}).refine(value => value.correct <= value.total, { message: 'Số câu đúng không thể lớn hơn tổng câu.' });

const miniTestSubmissionSchema = z.object({
  version: z.literal(1),
  sourceSubmissionKey: z.string().regex(/^[0-9a-f]{64}$/),
  testSlug: z.literal('mini-test-lesson-5'),
  classCode: classCodeSchema,
  studentName: z.string().trim().min(1).max(160),
  sourceSubmittedAt: z.string().trim().max(100).optional().default(''),
  scores: z.object({
    listeningCorrect: z.number().int().min(0).max(20),
    readingCorrect: z.number().int().min(0).max(13)
  }),
  typeStats: z.array(miniTestTypeStatSchema).min(1).max(20)
}).superRefine((value, context) => {
  const total = value.typeStats.reduce((sum, item) => sum + item.total, 0);
  const correct = value.typeStats.reduce((sum, item) => sum + item.correct, 0);
  if (total !== 33 || correct !== value.scores.listeningCorrect + value.scores.readingCorrect) {
    context.addIssue({ code: 'custom', path: ['typeStats'], message: 'Thống kê dạng bài không khớp điểm tổng.' });
  }
});

function countAnswered(answers) {
  return Object.values(answers || {}).filter(value => String(value || '').trim()).length;
}

function chooseTimedSubmissionAnswers({
  timedOut,
  graceActive,
  submittedAnswers,
  submittedRevision,
  serverDraft,
  serverRevision
}) {
  const normalizedServerRevision = Number(serverRevision) || 0;
  const hasSubmittedRevision = Number.isSafeInteger(submittedRevision);
  const submittedIsCurrent = hasSubmittedRevision
    ? submittedRevision >= normalizedServerRevision
    : normalizedServerRevision === 0;
  if (!timedOut || (graceActive && submittedIsCurrent)) {
    return { answers: submittedAnswers, source: timedOut ? 'grace_submission' : 'on_time_submission' };
  }
  return { answers: serverDraft || {}, source: 'server_draft' };
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function hasValidSharedSecret(supplied, expected) {
  const left = Buffer.from(String(supplied || ''), 'utf8');
  const right = Buffer.from(String(expected || ''), 'utf8');
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

function serializeTermTestWriting(row, grading = null) {
  return {
    ...(row?.writing_scope ? {scope:row.writing_scope,sourceAttemptId:row.writing_source_attempt_id||null}:{}),
    task1: String(row?.writing_task_1 || ''),
    task2: String(row?.writing_task_2 || ''),
    revision: Number(row?.writing_draft_revision) || 0,
    started: Boolean(row?.writing_started_at),
    submitted: Boolean(row?.writing_submitted_at),
    deadlineAt: row?.writing_deadline_at || null,
    serverNow: row?.server_now || null,
    timedOut: Boolean(row?.writing_timed_out),
    updatedAt: row?.writing_updated_at || null,
    submittedAt: row?.writing_submitted_at || null,
    grading
  };
}

async function trySyncErpGrades(syncErpGrades, attempt, combinedResult, writingScore = null) {
  const testSlug = String(attempt?.test_slug || attempt?.slug || combinedResult?.testSlug || '');
  if (!/^term-test-[1-9][0-9]*$/.test(testSlug)) return 'not_applicable';
  if (String(attempt?.class_name || '').trim().toUpperCase() === 'CODEXDEMO806') return 'not_applicable';
  try {
    const payload = buildErpGradePayload(attempt, combinedResult, { writing: writingScore });
    return await deliverErpGrades(syncErpGrades, payload, 'synced');
  } catch (error) {
    // Không chặn học viên xem kết quả; lần mở kết quả tiếp theo sẽ tự thử lại.
    console.error(`ERP grade sync failed type=${error?.name || 'Error'}`);
    return 'pending';
  }
}

function addCors(config) {
  return function corsMiddleware(req, res, next) {
    const origin = req.get('origin');
    if (origin && !config.allowedOrigins.has(origin)) {
      return res.status(403).json({ ok: false, error: 'ORIGIN_NOT_ALLOWED', message: 'Nguồn truy cập không được phép.' });
    }
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
    }
    res.set('Access-Control-Allow-Credentials', 'true');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    const headers = 'Authorization, Content-Type, x-izone-csrf, x-review-token, x-mini-test-sync, x-writing-test-sync, x-term2-permit, x-exam-journal-request-id';
    const privatePretestAudio = req.path === '/api/term-tests/pretest-lesson-16/cbt-journey/audio';
    res.set('Access-Control-Allow-Headers', privatePretestAudio ? headers + ', Range' : headers);
    if (privatePretestAudio) res.set('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Range');
    res.set('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(204).end();
    return next();
  };
}

export function createApp({
  config, pool, verifyGoogleToken,
  syncErpGrades = async () => ({ status: 'disabled' }),
  termTestWritingGradingService = null, termTestAssetService = null, logger = console,
  resultStreamOptions = {}, readinessAudioSource, journalEnv = process.env, mountJournal = mountTermJournal
}) {
  const rateIdentity=examRateIdentity(pool);
  pool=audioOwnerPool(pool);
  const app = express();
  
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxyHops);
  app.use(helmet());
  app.use(addCors(config));
  app.use(express.json({ limit: '768kb', strict: true }));
  let termJournal;
  if (journalEnv.EXAM_JOURNAL_ENABLED === '1') {
    if (!mountJournal) {
      logger.warn?.(JSON.stringify({ type: 'exam_journal_startup', code: 'ADAPTER_UNAVAILABLE' }));
    } else {
      try {
        termJournal = mountJournal(app, {
          config, pool, logger, env: journalEnv,
          productId: journalEnv.EXAM_JOURNAL_PRODUCT_ID || 'term-mini-k67',
          schema: journalEnv.EXAM_JOURNAL_ASSESSMENT_SCHEMA || 'assessment',
        });
      } catch {
        logger.warn?.(JSON.stringify({ type: 'exam_journal_startup', code: 'ADAPTER_MOUNT_FAILED' }));
      }
    }
  }
  if (journalEnv.K67_TERM1_JOURNAL_PILOT_FILE) {
    try {
      if (!mountTerm1JournalCloud || !termJournal?.journal) throw Error('TERM1_JOURNAL_PILOT_UNAVAILABLE');
      mountTerm1JournalCloud(app, { pool, journal: termJournal.journal, allowedOrigins: config.allowedOrigins, env: journalEnv });
    } catch {
      logger.warn?.(JSON.stringify({ type: 'exam_journal_startup', code: 'TERM1_JOURNAL_PILOT_UNAVAILABLE' }));
    }
  }
  if (journalEnv.K67_MINI_JOURNAL_PILOT_FILE) {
    try {
      if (!mountMiniJournalCloud || !termJournal?.journal) throw Error('MINI_JOURNAL_PILOT_UNAVAILABLE');
      mountMiniJournalCloud(app, { pool, journal: termJournal.journal, allowedOrigins: config.allowedOrigins, env: journalEnv });
    } catch {
      logger.warn?.(JSON.stringify({ type: 'exam_journal_startup', code: 'MINI_JOURNAL_PILOT_UNAVAILABLE' }));
    }
  }
  // Đăng ký lối đọc GV trước catch-all của bài làm quen; thêm handler sau khi có auth.
  const readinessTeacherRoutes=express.Router();
  app.use(readinessTeacherRoutes);
  // Tuyến làm quen có limiter/phiên riêng, không tiêu hạn mức bài thi của cả lớp cùng IP.
  mountReadiness(app,{pool,config,requireContext:createContextGuard({pool}),audioSource:readinessAudioSource});
  app.use(rateIdentity);
  app.use(rateLimit({
    windowMs: 60_000,
    limit: 900,
    keyGenerator:examRateKey,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { ok: false, error: 'RATE_LIMITED', message: 'Có quá nhiều yêu cầu; vui lòng thử lại sau.' }
  }));
  app.use(audioOwnerContext);

  const build = Object.freeze({
    version: config.appVersion || '1.0.0',
    sha: config.buildSha || 'unknown'
  });
  function logTermTestEvent(event, testSlug, token, details = {}, content) {
    const correlation = crypto
      .createHash('sha256')
      .update(`${testSlug}:${token}`)
      .digest('hex')
      .slice(0, 16);
    logger.info(JSON.stringify({
      type: 'term_test_reliability',
      event,
      testSlug,
      correlation,
      serverOccurredAt: new Date().toISOString(),
      ...details
    }));
    try { termJournal?.business(event, testSlug, token, details, content); } catch {}
  }
  app.get('/health', (_req, res) => res.json({ ok: true, build }));
  const requireContext = createContextGuard({ pool });
  const readRosterOnce=createPendingReads();
  const readForRequest=createRequestReads();
  const readPreparedStudent=(req,classCode,slug,studentRef)=>
    readForRequest(req,JSON.stringify(['student',classCode,slug,studentRef]),()=>pool.query(findStudentForTermTestSql,[classCode,slug,studentRef]));
  const timerMode = config.term1ListeningTimerMode;
  mountDesignTrial(app, { pool });

  async function ensureTermTestWritingGrading(row) {
    if (row?.writing_scope==='lr_only') return null;
    if (!termTestWritingGradingService || !row?.writing_submitted_at) return null;
    if (!termTestAssetService) {
      throw new TermTestWritingGradingError(
        'WRITING_GRADING_ASSETS_UNAVAILABLE',
        'Chưa thể đọc đề Writing để bắt đầu chấm.',
        503
      );
    }
    const testSlug = String(row.test_slug || 'term-test-2');
    const content = await termTestAssetService.getContent(testSlug);
    return termTestWritingGradingService.ensureSubmission({
      attemptToken: row.attempt_token,
      testSlug,
      task1: row.writing_task_1,
      task2: row.writing_task_2,
      taskDefinitions: content?.writing?.tasks || []
    });
  }

  // Dữ liệu vào: lượt thi đã nộp đủ và nội dung đề trong kho tài nguyên riêng.
  // Việc chính: chỉ ghép nội dung học viên từng thấy với câu trả lời đã lưu, tuyệt đối không ghép đáp án chuẩn.
  // Kết quả: giao diện học viên/giảng viên có thể dựng lại bài thi ở chế độ chỉ đọc sau khi người dùng bấm xem.
  // Khi thiếu dữ liệu: route gọi hàm này sẽ trả lỗi rõ, không trả một bài làm dở dang.
  function serializeAttemptReview(row, content) {
    const listeningSections = Array.from(content?.listening?.sections || []).map(section => ({
      label: String(section?.label || ''),
      range: String(section?.range || ''),
      html: String(section?.html || '')
    }));
    const readingSections = Array.from(content?.reading?.sections || []).map(section => ({
      label: String(section?.label || ''),
      range: String(section?.range || ''),
      title: String(section?.title || ''),
      passageHtml: String(section?.passageHtml || ''),
      questionsHtml: String(section?.questionsHtml || '')
    }));
    const writingTasks = Array.from(content?.writing?.tasks || []).map(task => ({
      id: String(task?.id || ''),
      label: String(task?.label || ''),
      recommendedMinutes: Number(task?.recommendedMinutes) || null,
      minimumWords: Number(task?.minimumWords) || null,
      prompt: String(task?.prompt || ''),
      followUp: String(task?.followUp || ''),
      image: task?.image && typeof task.image === 'object'
        ? { src: String(task.image.src || ''), alt: String(task.image.alt || '') }
        : null
    }));
    return {
      testSlug: String(row.test_slug || ''),
      testTitle: String(content?.title || ''),
      studentName: String(row.student_name || ''),
      completedAt: row.completed_at || null,
      writingSubmittedAt: row.writing_submitted_at || null,
      content: {
        listening: { sections: listeningSections },
        reading: { sections: readingSections },
        writing: { tasks: writingTasks }
      },
      answers: {
        listening: row.listening_answers || {},
        reading: row.reading_answers || {},
        writing: {
          task1: String(row.writing_task_1 || ''),
          task2: String(row.writing_task_2 || '')
        }
      }
    };
  }
  app.get('/version', (_req, res) => res.json({ ok: true, build }));
  app.get('/ready', asyncRoute(async (_req, res) => {
    await pool.query('SELECT 1');

    res.json({ ok: true, build });
  }));

  const testReadLimiter = rateLimit({
    keyGenerator:examRateKey,
    windowMs: 60_000,
    limit: 240,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { ok: false, error: 'RATE_LIMITED', message: 'Có quá nhiều yêu cầu; vui lòng thử lại sau.' }
  });
  mountExamClock(app,{pool,limiter:testReadLimiter});
  const testWriteLimiter = rateLimit({
    keyGenerator:examRateKey,
    windowMs: 60_000,
    limit: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { ok: false, error: 'RATE_LIMITED', message: 'Có quá nhiều lượt gửi; vui lòng chờ một phút.' }
  });
  const testDraftLimiter = rateLimit({
    keyGenerator:examRateKey,
    windowMs: 60_000,
    limit: 600,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { ok: false, error: 'RATE_LIMITED', message: 'Bài Writing đang được lưu quá thường xuyên; vui lòng chờ một chút.' }
  });

  mountTerm1ListeningRetake(app,{pool,config,assets:termTestAssetService,requireContext,readStudent:readPreparedStudent,
    readLimiter:testReadLimiter,writeLimiter:testWriteLimiter});
  mountListeningImagePreparation(app, {pool, assets:termTestAssetService, limiter:testReadLimiter,
    wrap:asyncRoute, supports:supportsProtectedTest});
  mountExamOrder(app, {pool,config,assets:termTestAssetService,requireContext,readStudent:readPreparedStudent,readLimiter:testReadLimiter,
    writeLimiter:testWriteLimiter,draftLimiter:testDraftLimiter,logEvent:logTermTestEvent,
    syncComplete:(attempt,result)=>trySyncErpGrades(syncErpGrades,attempt,result)});
  mountMiniAnswerSheet(app, { pool, config, requireContext, readLimiter:testReadLimiter,
    writeLimiter:testWriteLimiter, draftLimiter:testDraftLimiter });
  mountMiniPaperOffline(app, { pool, config, requireContext, readLimiter: testReadLimiter,
    writeLimiter: testWriteLimiter, draftLimiter: testDraftLimiter, observeSubmission: (...args) => termJournal?.business(...args) });
  mountMiniCbtOffline(app, { pool, config, requireContext, readStudent: readPreparedStudent,
    readLimiter: testReadLimiter, writeLimiter: testWriteLimiter });
  mountMiniCbtJourney(app, { pool, config, assets: termTestAssetService, requireContext, readStudent: readPreparedStudent,
    readLimiter: testReadLimiter, writeLimiter: testWriteLimiter, observeSubmission:(...args)=>termJournal?.business(...args) });
  mountPretestCbtJourney(app, { pool, config, assets: termTestAssetService, requireContext, readStudent: readPreparedStudent,
    readLimiter: testReadLimiter, writeLimiter: testWriteLimiter, logEvent: logTermTestEvent,
    observeSubmission:(...args)=>termJournal?.business(...args) });
  const paperJourneyServices={pool,config,assets:termTestAssetService,requireContext,readStudent:readPreparedStudent,
    observeSubmission:(...args)=>termJournal?.business(...args),
    readLimiter:testReadLimiter,writeLimiter:testWriteLimiter,paperAccepted:(attemptToken,slug)=>{
      void pool.query(fetchTermTestResultSql,[attemptToken]).then(({rows:[row]})=>{
        if(row?.test_slug===slug&&row.writing_scope==='lr_only'&&row.combined_result) {
          return trySyncErpGrades(syncErpGrades,row,row.combined_result);
        }
      }).catch(()=>logger.error('Term offline paper grade sync will retry on result read'));
    }};
  mountPretestPaperJourney(app, { pool, config, assets: termTestAssetService, requireContext, readStudent: readPreparedStudent,
    readLimiter: testReadLimiter, writeLimiter: testWriteLimiter,
    observeSubmission: (...args) => termJournal?.business(...args) });
  mountTerm1PaperJourney(app,paperJourneyServices);
  mountTerm2PaperJourney(app,paperJourneyServices);
  const termCbtServices=slug=>({pool,config,assets:termTestAssetService,requireContext,readStudent:readPreparedStudent,
    readLimiter:testReadLimiter,writeLimiter:testWriteLimiter,logEvent:logTermTestEvent,
    observeSubmission:(...args)=>termJournal?.business(...args),
    writingCommitted:()=>termTestWritingGradingService?.notifyCommitted?.(),
    queueWriting:termTestWritingGradingService?.ensureSubmissionInTransaction && (async (db,attemptToken,testSlug)=>{
      const content=await termTestAssetService.getContent(testSlug);
      await termTestWritingGradingService.ensureSubmissionInTransaction(db,{
        attemptToken,testSlug,taskDefinitions:content?.writing?.tasks||[]
      });
    }),writingAccepted:attemptToken=>{
      if(!termTestWritingGradingService)return;
      void pool.query(`SELECT id::text AS attempt_token,test_slug,writing_scope,writing_task_1,writing_task_2,writing_submitted_at
        FROM assessment.term_test_attempt WHERE id=$1 AND test_slug=$2 AND superseded_at IS NULL`,[attemptToken,slug])
        .then(result=>ensureTermTestWritingGrading(result.rows[0]))
        .catch(()=>logger.error(`${slug} offline Writing grading will retry on result read`));
    }});
  mountTerm1CbtJourney(app,termCbtServices('term-test-1'));
  mountTerm2CbtJourney(app,termCbtServices('term-test-2'));

  mountTermStudentIdentity(app, { pool, middleware: [testReadLimiter, requireContext], readOnce: readRosterOnce });

  mountSubmissionStatus(app, { pool, limiter: testReadLimiter, assertOwner: assertSubmissionOwner });
  if (['on','drain'].includes(timerMode) && termTestAssetService) {
    mountTerm1ListeningTimer(app, { pool, assets: termTestAssetService, readStudent: readPreparedStudent, requireContext,
      writeLimiter: testWriteLimiter, draftLimiter: testDraftLimiter, readLimiter: testReadLimiter, logEvent: logTermTestEvent, mode: timerMode });
    app.locals.closeExpiredTerm1TimerSessions = () => closeExpiredTerm1TimerSessions(pool, logTermTestEvent);
  }

  app.get('/api/term-tests/roster', testReadLimiter, requireContext, asyncRoute(async (req, res) => {
    const parsed = z.object({ class: classCodeSchema, test: testSlugSchema }).safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_QUERY', message: 'Tên lớp hoặc mã bài test không hợp lệ.' });
    }
    const read=()=>pool.query(listTermTestRosterSql, [parsed.data.class, parsed.data.test]);
    // Cùng lớp/bài chỉ dùng chung lượt đọc đang chờ; yêu cầu sau luôn đọc quyền mới.
    const result = await readRosterOnce(JSON.stringify([parsed.data.class,parsed.data.test]),read);
    const row = result.rows[0];
    if (!row) return res.status(404).json({ ok: false, error: 'TEST_NOT_FOUND', message: 'Bài test chưa được mở.' });
    if (Number(row.class_count) !== 1 || !row.class_id) {
      return res.status(404).json({ ok: false, error: 'CLASS_NOT_FOUND', message: 'Không tìm thấy duy nhất một lớp phù hợp.' });
    }
    return res.json({
      ok: true,
      test: { slug: row.test_slug, title: row.test_title, version: Number(row.definition_version) },
      class: { id: row.class_id, name: row.class_name },
      students: row.students || []
    });
  }));

  app.post('/api/term-tests/:testSlug/attempt/active', testReadLimiter, requireContext, asyncRoute(async (req, res) => {
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const parsed = activeAttemptSchema.safeParse(req.body);
    if (!slug.success || !parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_ATTEMPT_LOOKUP', message: 'Yêu cầu tìm lượt đang làm không hợp lệ.' });
    }
    const studentResult = await pool.query(findStudentForTermTestSql, [
      parsed.data.classCode,
      slug.data,
      parsed.data.studentRef
    ]);
    if (studentResult.rowCount !== 1) {
      return res.status(404).json({ ok: false, error: 'STUDENT_NOT_FOUND', message: 'Không tìm thấy học viên trong lớp này.' });
    }
    const student = studentResult.rows[0];
    const activeResult = await pool.query(findActiveTermTestAttemptForStudentSql, [
      slug.data,
      student.definition_version,
      student.class_id,
      student.student_id
    ]);
    const attempt = activeResult.rows[0] || null;
    if (!attempt) return res.json({ ok: true, active: false });
    logTermTestEvent('attempt_resumed', slug.data, attempt.attempt_token, {
      section: attempt.reading_started_at ? 'reading' : 'listening',
      source: 'active_attempt_lookup',
      revision: Number(attempt.reading_draft_revision) || 0,
      answeredCount: countAnswered(attempt.reading_draft)
    });
    return res.json({
      ok: true,
      active: true,
      attemptToken: attempt.attempt_token,
      examSessionToken: attempt.exam_session_token || null,
      studentName: attempt.student_name,
      examMode: 'lis_first',
      readingSubmitted: Boolean(attempt.completed_at),
      listeningSubmitted: true,
      readingStartedAt: attempt.reading_started_at || null,
      readingDeadlineAt: attempt.reading_deadline_at || null,
      readingDraft: attempt.reading_draft || {},
      readingDraftRevision: Number(attempt.reading_draft_revision) || 0,
      serverNow: attempt.server_now
    });
  }));

  app.post('/api/term-tests/:testSlug/client-event', testDraftLimiter, asyncRoute(async (req, res) => {
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const parsed = termTestClientEventSchema.safeParse(req.body);
    if (!slug.success || !parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_CLIENT_EVENT', message: 'Sự kiện trình duyệt không hợp lệ.' });
    }
    const token = parsed.data.attemptToken || parsed.data.examSessionToken;
    const tokenResult = parsed.data.attemptToken
      ? await pool.query(findTermTestClientEventAttemptSql, [parsed.data.attemptToken])
      : await pool.query(findTermTestExamSessionAssetSql, [parsed.data.examSessionToken, slug.data]);
    const storedSlug = String(tokenResult.rows[0]?.test_slug || '');
    if (tokenResult.rowCount !== 1 || storedSlug !== slug.data) {
      return res.status(404).json({ ok: false, error: 'EVENT_ATTEMPT_NOT_FOUND', message: 'Không tìm thấy lượt thi cho sự kiện này.' });
    }
    logTermTestEvent(parsed.data.event, slug.data, token, {
      section: parsed.data.section,
      build: parsed.data.build,
      revision: parsed.data.revision,
      answeredCount: parsed.data.answeredCount,
      online: parsed.data.online,
      clientOccurredAt: parsed.data.occurredAt || null
    });
    return res.status(202).json({ ok: true });
  }));

  app.post('/api/term-tests/:testSlug/temporary-students', testWriteLimiter, requireContext, asyncRoute(async (req, res) => {
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const parsed = temporaryStudentRegistrationSchema.safeParse(req.body);
    if (!slug.success || !slug.data.startsWith('mini-test-') || !parsed.success) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_TEMPORARY_STUDENT',
        message: 'Họ tên hoặc mã tạm không hợp lệ. Mã gồm 2–16 ký tự chữ, số, gạch ngang hoặc gạch dưới.'
      });
    }

    const studentNameKey = parsed.data.studentName.toLocaleLowerCase('vi-VN');
    const result = await pool.query(registerTemporaryTermTestStudentSql, [
      parsed.data.classCode,
      slug.data,
      parsed.data.temporaryCode,
      parsed.data.studentName,
      studentNameKey
    ]);
    const row = result.rows[0];
    if (!row) {
      return res.status(404).json({ ok: false, error: 'TEST_NOT_FOUND', message: 'Mini Test chưa được mở.' });
    }
    if (Number(row.class_count) !== 1 || !row.class_id) {
      return res.status(404).json({ ok: false, error: 'CLASS_NOT_FOUND', message: 'Không tìm thấy duy nhất một lớp phù hợp.' });
    }
    if (!row.student_ref || row.name_matches !== true || row.active !== true) {
      return res.status(409).json({
        ok: false,
        error: 'TEMPORARY_CODE_CONFLICT',
        message: 'Mã tạm này đã được dùng cho một tên khác. Hãy kiểm tra lại hoặc xin giáo viên cấp mã mới.'
      });
    }

    return res.json({
      ok: true,
      student: { ref: row.student_ref, name: row.student_name, temporary: true }
    });
  }));

  app.post('/api/term-tests/demo/reset', testWriteLimiter, asyncRoute(async (req, res) => {
    const parsed = demoResetSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_DEMO_RESET',
        message: 'Chỉ được reset đúng học viên và đúng bài thi của lớp demo.'
      });
    }
    const reset = await pool.query(resetDemoTermTestStudentSql, [
      parsed.data.classCode,
      parsed.data.testSlug,
      parsed.data.studentRef
    ]);
    const row = reset.rows[0];
    if (!row) {
      return res.status(404).json({
        ok: false,
        error: 'DEMO_STUDENT_NOT_FOUND',
        message: 'Không tìm thấy học viên trong lớp demo.'
      });
    }
    return res.json({
      ok: true,
      reset: {
        attempts: Number(row.deleted_attempts) || 0,
        sessions: Number(row.deleted_sessions) || 0
      }
    });
  }));

  function requireTermTestAssets(res) {
    if (termTestAssetService) return true;
    res.status(503).json({
      ok: false,
      error: 'EXAM_ASSETS_UNAVAILABLE',
      message: 'Máy chủ chưa sẵn sàng cấp đề và audio thi.'
    });
    return false;
  }

  function supportsProtectedTest(testSlug) {
    if (!termTestAssetService) return false;
    if (typeof termTestAssetService.supports === 'function') {
      return termTestAssetService.supports(testSlug);
    }
    // Giữ tương thích với các bộ giả lập cũ trong test; production luôn dùng supports().
    return testSlug === 'term-test-2';
  }

  app.post('/api/term-tests/:testSlug/session/prepare', testWriteLimiter, requireContext, asyncRoute(async (req, res) => {
    if (!requireTermTestAssets(res)) return;
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const parsed = examSessionPrepareSchema.safeParse(req.body);
    if (!slug.success || !parsed.success || !supportsProtectedTest(slug.data)) {
      return res.status(400).json({ ok: false, error: 'INVALID_EXAM_SESSION', message: 'Yêu cầu chuẩn bị bài thi không hợp lệ.' });
    }
    const studentResult = await readPreparedStudent(req,parsed.data.classCode,slug.data,parsed.data.studentRef);
    if (studentResult.rowCount !== 1) {
      return res.status(404).json({ ok: false, error: 'STUDENT_NOT_FOUND', message: 'Không tìm thấy học viên trong lớp này.' });
    }
    const student = studentResult.rows[0];
    let session = null;
    if (parsed.data.examSessionToken) {
      const resumed = await pool.query(resumeTermTestExamSessionSql, [
        parsed.data.examSessionToken,
        slug.data,
        student.class_id,
        student.student_id
      ]);
      session = resumed.rows[0] || null;
    }
    if (!session) {
      const latestAttempt = await pool.query(findLatestTermTestAttemptForStudentSql, [
        slug.data,
        student.definition_version,
        student.class_id,
        student.student_id
      ]);
      const attempt = latestAttempt.rows[0] || null;
      if (attempt) {
        if (attempt.attempt_mode === 'answer_sheet') return res.status(409).json({
          ok:false,error:'MODE_CONFLICT',message:'Lượt này là nhập đáp án trên giấy. Hãy mở đúng trang nhập đáp án.' });
        return res.json({
          ok: true,
          examSessionToken: attempt.exam_session_token || null,
          studentName: attempt.student_name,
          listeningStartedAt: attempt.listening_started_at || null,
          listeningDeadlineAt: attempt.listening_deadline_at || null,
          examMode: 'lis_first',
          readingSubmitted: Boolean(attempt.completed_at),
          listeningSubmitted: true,
          attemptToken: attempt.attempt_token,
          readingStartedAt: attempt.reading_started_at || null,
          readingDeadlineAt: attempt.reading_deadline_at || null,
          readingDraft: attempt.reading_draft || {},
          readingDraftRevision: Number(attempt.reading_draft_revision) || 0,
          serverNow: attempt.server_now
        });
      }
    }
    if (!session) {
      await pool.query(supersedeStaleTermTestExamSessionsSql, [
        slug.data,
        student.definition_version,
        student.class_id,
        student.student_id
      ]);
      const inserted = await pool.query(insertTermTestExamSessionSql, [
        slug.data,
        student.definition_version,
        student.class_id,
        student.class_name,
        student.student_id,
        student.student_name,
        parsed.data.legacyElapsedSeconds
      ]);
      session = inserted.rows[0];
    }
    if (session.attempt_mode === 'answer_sheet') return res.status(409).json({
      ok:false,error:'MODE_CONFLICT',message:'Lượt này là nhập đáp án trên giấy. Hãy mở đúng trang nhập đáp án.' });
    const room = slug.data === 'term-test-1' && ['on','drain'].includes(timerMode)
      ? await readTerm1TimerRoom(pool, student.class_id) : null;
    return res.status(201).json({
      ok: true,
      examSessionToken: session.exam_session_token,
      studentName: student.student_name,
      generation: Number(session.generation) || 0,
      audioOwnerSupported: Boolean(config.audioOwnerEnabled||Number(session.audio_owner_protocol)===1),
      listeningStartedAt: session.listening_started_at || null,
      listeningDeadlineAt: session.listening_deadline_at || null,
      listeningDraft: session.listening_draft || {},
      listeningDraftRevision: Number(session.listening_draft_revision) || 0,
      examMode: 'lis_first',
      listeningSubmitted: Boolean(session.listening_submitted_at),
      attemptToken: session.attempt_token || null,
      serverNow: session.server_now || null,
      ...(room ? { listeningSharedClock: true } : {}),
      encryptedAudioUrl: `/api/term-tests/${slug.data}/session/${session.exam_session_token}/audio`,
      previewAudioUrl: `/api/term-tests/${slug.data}/session/${session.exam_session_token}/preview`
    });
  }));

  async function findAssetSession(req, res) {
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const token = z.string().uuid().safeParse(req.params.examSessionToken);
    if (!slug.success || !token.success || !supportsProtectedTest(slug.data)) {
      res.status(400).json({ ok: false, error: 'INVALID_EXAM_SESSION', message: 'Phiên tải tài nguyên không hợp lệ.' });
      return null;
    }
    const result = await pool.query(findTermTestExamSessionAssetSql, [token.data, slug.data]);
    if (result.rowCount !== 1) {
      res.status(404).json({ ok: false, error: 'EXAM_SESSION_NOT_FOUND', message: 'Phiên chuẩn bị thi đã hết hạn hoặc không tồn tại.' });
      return null;
    }
    return { slug: slug.data, token: token.data, row: result.rows[0] };
  }

  app.get('/api/term-tests/:testSlug/session/:examSessionToken/audio', testReadLimiter, asyncRoute(async (req, res) => {
    if (!requireTermTestAssets(res)) return;
    const session = await findAssetSession(req, res);
    if (!session) return;
    await termTestAssetService.streamEncryptedAudio(session.slug, session.token, res,
      config.audioCacheEnabled?await audioManifestFor(pool,termTestAssetService,session.slug,session.token):null);
  }));

  app.get('/api/term-tests/:testSlug/session/:examSessionToken/preview', testReadLimiter, asyncRoute(async (req, res) => {
    if (!requireTermTestAssets(res)) return;
    const session = await findAssetSession(req, res);
    if (!session) return;
    const preview = await termTestAssetService.getPreview(session.slug);
    res.set({
      'Content-Type': 'audio/mpeg',
      'Content-Length': String(preview.length),
      'Cache-Control': 'no-store, private',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.send(preview);
  }));

  app.post('/api/term-tests/:testSlug/session/resume-attempt', testReadLimiter, asyncRoute(async (req, res) => {
    if (!requireTermTestAssets(res)) return;
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const parsed = attemptResumeSchema.safeParse(req.body);
    if (!slug.success || !parsed.success || !supportsProtectedTest(slug.data)) {
      return res.status(400).json({ ok: false, error: 'INVALID_ATTEMPT_RESUME', message: 'Yêu cầu mở lại lượt thi không hợp lệ.' });
    }
    const studentResult = await pool.query(findStudentForTermTestSql, [
      parsed.data.classCode,
      slug.data,
      parsed.data.studentRef
    ]);
    if (studentResult.rowCount !== 1) {
      return res.status(404).json({ ok: false, error: 'STUDENT_NOT_FOUND', message: 'Không tìm thấy học viên trong lớp này.' });
    }
    const student = studentResult.rows[0];
    const resumed = await pool.query(resumeTermTestAttemptContentSql, [
      parsed.data.attemptToken,
      slug.data,
      student.class_id,
      student.student_id
    ]);
    if (resumed.rowCount !== 1) {
      return res.status(404).json({ ok: false, error: 'ATTEMPT_NOT_FOUND', message: 'Không tìm thấy lượt thi đã lưu của học viên này.' });
    }
    const attempt = resumed.rows[0];
    const content = await termTestAssetService.getContent(slug.data);
    return res.json({
      ok: true,
      attemptToken: attempt.attempt_token,
      examSessionToken: attempt.exam_session_token || null,
      studentName: attempt.student_name,
      listeningStartedAt: attempt.listening_started_at || null,
      listeningDeadlineAt: attempt.listening_deadline_at || null,
      examMode: 'lis_first',
      readingSubmitted: Boolean(attempt.completed_at),
      listeningSubmitted: true,
      readingStartedAt: attempt.reading_started_at || null,
      readingDeadlineAt: attempt.reading_deadline_at || null,
      readingDraft: attempt.reading_draft || {},
      readingDraftRevision: Number(attempt.reading_draft_revision) || 0,
      completedAt: attempt.completed_at || null,
      writingStartedAt: attempt.writing_started_at || null,
      writingDeadlineAt: attempt.writing_deadline_at || null,
      writingSubmittedAt: attempt.writing_submitted_at || null,
      serverNow: attempt.server_now,
      timing: termTestAssetService.getTiming(slug.data),
      content
    });
  }));

  app.post('/api/term-tests/:testSlug/session/start', testWriteLimiter, asyncRoute(async (req, res) => {
    if (!requireTermTestAssets(res)) return;
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const parsed = examSessionStartSchema.safeParse(req.body);
    if (!slug.success || !parsed.success || !supportsProtectedTest(slug.data)) {
      return res.status(400).json({ ok: false, error: 'INVALID_EXAM_SESSION', message: 'Yêu cầu bắt đầu bài thi không hợp lệ.' });
    }
    const timing = termTestAssetService.getTiming(slug.data);
    let startedOwner=null;
    const useSharedClock = ['on','drain'].includes(timerMode) && slug.data === 'term-test-1';
    const beginSession=async db=>{
      if (useSharedClock) await useSharedTerm1AudioClock(db, parsed.data.examSessionToken);
      if(config.audioCacheEnabled||config.audioOwnerEnabled){
        const deferred=parsed.data.ownerStartVersion===2;
        const auth=await authorizeAudioSession(db,parsed.data,slug.data,deferred);
        if(deferred&&(config.audioOwnerEnabled||Number(auth.row.audio_owner_protocol)===1))startedOwner=await claimAudioOwnerAtStart(db,auth.row,req.body);
        if(!deferred&&config.audioOwnerEnabled&&!auth.row.listening_started_at&&Number(auth.row.audio_owner_protocol)!==1)
          throw new AudioRecoveryError('AUDIO_OWNER_REQUIRED','Hãy tải lại trang và xác nhận quyền phát audio trước khi bắt đầu.');
      }
      const before=parsed.data.audioProtocolVersion===1?await activateListeningProtection(db,parsed.data,slug.data,config.audioIncidentEnabled):null;
      const result=await db.query(startTermTestListeningSessionSql, [
      parsed.data.examSessionToken,
      slug.data,
      timing.listeningTotalSeconds,
      req.body.listeningImageProtocolVersion === 1 ? req.body.generation : null
      ]);
      if(result.rowCount===1&&before&&config.audioIncidentEnabled)await guardListeningStart(db,parsed.data,slug.data,timing.listeningDurationSeconds,before);
      return result;
    };
    const started=useSharedClock||parsed.data.audioProtocolVersion===1||config.audioCacheEnabled||config.audioOwnerEnabled
      ?await audioTransaction(pool,beginSession):await beginSession(pool);
    if (started.rowCount !== 1) {
      return res.status(404).json({ ok: false, error: 'EXAM_SESSION_NOT_FOUND', message: 'Phiên chuẩn bị thi đã hết hạn hoặc không tồn tại.' });
    }
    const session = started.rows[0];
    if(Number(session.audio_owner_protocol)===1)await audioTransaction(pool,db=>authorizeAudioSession(db,parsed.data,slug.data));
    let audioProgress={listeningResumeAtSeconds:Number(session.listening_audio_checkpoint_seconds)||0,
      listeningRecoverySeconds:Number(session.listening_recovery_seconds)||0};
    if(!session.listening_submitted_at&&(parsed.data.audioEventId||parsed.data.heardSeconds!==undefined))audioProgress=await checkpointListeningAudio(pool,{
      examSessionToken:parsed.data.examSessionToken,slug:slug.data,
      heardSeconds:parsed.data.heardSeconds??(Number(session.listening_audio_checkpoint_seconds)||0),
      state:'resume',eventId:parsed.data.audioEventId,durationSeconds:timing.listeningDurationSeconds});
    const content = await termTestAssetService.getContent(slug.data);
    const audioKey = termTestAssetService.getSessionAudioKey(slug.data, parsed.data.examSessionToken);
    return res.json({
      ok: true,
      examSessionToken: session.exam_session_token,
      studentName: session.student_name,
      generation: Number(session.generation)||0,
      ...(startedOwner?{audioOwner:startedOwner}:{}),
      listeningStartedAt: session.listening_started_at,
      listeningDeadlineAt: session.listening_deadline_at,
      serverNow: session.server_now,
      ...audioProgress,
      ...(parsed.data.audioProtocolVersion===1?await listeningAudioSnapshot(pool,parsed.data.examSessionToken):{}),
      examMode: 'lis_first',
      listeningSubmitted: Boolean(session.listening_submitted_at),
      attemptToken: session.attempt_token || null,
      audioKey: audioKey.toString('base64'),
      audioManifest: config.audioCacheEnabled?await audioManifestFor(pool,termTestAssetService,slug.data,parsed.data.examSessionToken):null,
      audioEnvelope: { magic: 'IZTT1', ivBytes: 12, tagBytes: 16 },
      timing,
      content
    });
  }));

  // Tiến độ có bộ đếm riêng để không chiếm quota lưu đáp án; không phụ thuộc bộ đệm lớp mới.
  const audioProgressLimiter=rateLimit({windowMs:60_000,limit:300,standardHeaders:'draft-8',legacyHeaders:false,
    keyGenerator:examRateKey,message:{ok:false,error:'AUDIO_PROGRESS_RATE_LIMITED'}});
  mountAudioIncidents(app,{pool,assets:termTestAssetService,limiter:audioProgressLimiter});
  mountAudioAccess(app,{pool,assets:termTestAssetService,limiter:audioProgressLimiter,enabled:config.audioCacheEnabled,publicEnabled:config.publicAudioEnabled,config});
  mountAudioOwner(app,{pool,limiter:audioProgressLimiter,authorize:authorizeAudioSession,transaction:audioTransaction,enabled:config.audioOwnerEnabled,
    onRecovery:({testSlug,sessionId,ownerEpoch})=>logTermTestEvent('audio_preparation_recovered',testSlug,sessionId,{ownerEpoch})});
  app.post('/api/term-tests/:testSlug/session/audio-progress',audioProgressLimiter,asyncRoute(async(req,res)=>{
    const slug=testSlugSchema.safeParse(req.params.testSlug),parsed=audioProgressSchema.safeParse(req.body);
    if(!slug.success||!parsed.success||!supportsProtectedTest(slug.data))return res.status(400).json({ok:false,error:'INVALID_AUDIO_PROGRESS',message:'Mốc nghe audio không hợp lệ.'});
    const timing=termTestAssetService.getTiming(slug.data);
    const data=await checkpointListeningAudio(pool,{...parsed.data,slug:slug.data,durationSeconds:timing.listeningDurationSeconds,reviewSeconds:timing.listeningReviewSeconds});
    if(parsed.data.state!=='playing'||data.grantedRecoverySeconds>0)logTermTestEvent('audio_'+parsed.data.state,slug.data,parsed.data.examSessionToken,
      {section:'listening',heardSeconds:data.listeningResumeAtSeconds,grantedRecoverySeconds:data.grantedRecoverySeconds,totalRecoverySeconds:data.listeningRecoverySeconds});
    res.json(data);
  }));

  app.post('/api/term-tests/:testSlug/listening/draft', testDraftLimiter, asyncRoute(async (req, res) => {
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const parsed = listeningDraftSchema.safeParse(req.body);
    if (!slug.success || !parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_LISTENING_DRAFT', message: 'Bản lưu Listening không hợp lệ.' });
    }
    const saved = await pool.query(saveTermTestListeningDraftSql, [
      parsed.data.examSessionToken,
      slug.data,
      JSON.stringify(parsed.data.answers),
      parsed.data.revision ?? null
    ]);
    if (saved.rowCount !== 1) {
      return res.status(409).json({ ok: false, error: 'LISTENING_LOCKED', message: 'Listening đã hết giờ hoặc đã được thu bài.' });
    }
    const row = saved.rows[0];
    logTermTestEvent('draft_saved', slug.data, parsed.data.examSessionToken, {
      section: 'listening',
      revision: Number(row.listening_draft_revision) || 0,
      answeredCount: countAnswered(parsed.data.answers),
      accepted: Boolean(row.accepted)
    }, termJournal && { 'server:listening:answers': JSON.stringify(row.listening_draft || {}) });
    return res.json({
      ok: true,
      accepted: Boolean(row.accepted),
      revision: Number(row.listening_draft_revision) || 0,
      draft: row.listening_draft || {},
      deadlineAt: row.listening_deadline_at,
      savedAt: row.listening_draft_updated_at,
      serverNow: row.server_now
    });
  }));

  app.post('/api/term-tests/:testSlug/listening', testWriteLimiter, asyncRoute(async (req, res) => {
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const parsed = listeningSubmissionSchema.safeParse(req.body);
    if (!slug.success || !parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_SUBMISSION', message: 'Bài Listening không hợp lệ.' });
    }
    if (parsed.data.examSessionToken) {
      await pool.query(saveTermTestListeningDraftSql, [
        parsed.data.examSessionToken,
        slug.data,
        JSON.stringify(parsed.data.answers),
        parsed.data.draftRevision ?? null
      ]);
      const sessionResult = await pool.query(findTermTestListeningSubmissionSql, [
        parsed.data.examSessionToken,
        slug.data
      ]);
      if (sessionResult.rowCount !== 1) {
        return res.status(404).json({ ok: false, error: 'EXAM_SESSION_NOT_FOUND', message: 'Không tìm thấy phiên Listening đã bắt đầu.' });
      }
      const session = sessionResult.rows[0];
      const testDefinition = parseStoredTest({
        ...session,
        test_slug: session.slug,
        definition_version: session.version
      });
      const evaluateSubmission = state => {
        const selected = chooseTimedSubmissionAnswers({
          timedOut: Boolean(state.listening_timed_out),
          graceActive: Boolean(state.listening_submission_grace_active),
          submittedAnswers: parsed.data.answers,
          submittedRevision: parsed.data.draftRevision,
          serverDraft: state.listening_draft,
          serverRevision: state.listening_draft_revision
        });
        return {...selected,listeningResult:gradeSection(testDefinition.listening_definition,
          selected.answers,testDefinition.listening_band_adjustment)};
      };
      if (term1ParallelEntryInUse(config) && slug.data==='term-test-1') {
        const resumed = await commitTerm1ListeningContinuation(pool,session,parsed.data,testDefinition,evaluateSubmission);
        if (resumed) {
          if (resumed.official) {
            logTermTestEvent('submission_completed',slug.data,parsed.data.examSessionToken,{
              section:'listening',revision:parsed.data.draftRevision,answeredCount:countAnswered(resumed.answers),
              timedOut:resumed.timedOut,snapshotSource:resumed.source,receiptId:resumed.receipt.receiptId,
              reason:'TERM1_LISTENING_CONTINUATION',
            });
            const official = resumed.official;
            await trySyncErpGrades(syncErpGrades,{...official,attempt_token:official.id,
              class_id:String(official.erp_course_class_id),student_id:String(official.erp_student_contact_id),
              class_name:official.class_name_snapshot,student_name:official.student_name_snapshot},resumed.receipt.result);
          }
          return res.json({ok:true,receipt:resumed.receipt});
        }
      }
      const selectedSubmission = evaluateSubmission(session);
      const {answers:effectiveAnswers,listeningResult} = selectedSubmission;
      const inserted = await pool.query(insertProtectedListeningAttemptSql, [
        parsed.data.clientSubmissionId,
        parsed.data.examSessionToken,
        slug.data,
        JSON.stringify(effectiveAnswers),
        JSON.stringify(listeningResult)
      ]);
      const attempt = inserted.rows[0];
      if (!attempt || attempt.exam_session_token !== parsed.data.examSessionToken) {
        if (term1ParallelEntryInUse(config) && slug.data === 'term-test-1') {
          // INSERT ... ON CONFLICT DO NOTHING can observe the unique index winner
          // after a concurrent commit even if its starting snapshot saw no winner.
          const official = await pool.query(`SELECT 1 FROM assessment.term_test_attempt
            WHERE test_slug=$1 AND definition_version=$2 AND erp_course_class_id=$3
              AND erp_student_contact_id=$4 AND superseded_at IS NULL
              AND exam_session_id IS DISTINCT FROM $5::uuid
              AND (listening_submitted_at IS NOT NULL OR reading_submitted_at IS NOT NULL) LIMIT 1`,
          [slug.data,session.definition_version,session.class_id,session.student_id,parsed.data.examSessionToken]);
          if (official.rowCount) {
            const conflict = term1SubmissionGuardError({code:'P6741'});
            return res.status(conflict.status).json({ok:false,error:conflict.code,message:conflict.message});
          }
        }
        return res.status(409).json({ ok: false, error: 'SUBMISSION_ID_CONFLICT', message: 'Mã gửi bài đã được dùng cho lượt làm khác.' });
      }
      const result = attempt.combined_result || buildListeningResult(testDefinition, attempt.listening_result);
      logTermTestEvent('submission_completed', slug.data, parsed.data.examSessionToken, {
        section: 'listening',
        revision: parsed.data.draftRevision,
        answeredCount: countAnswered(effectiveAnswers),
        timedOut: Boolean(session.listening_timed_out),
        snapshotSource: selectedSubmission.source
      });
      const portalSyncStatus = await trySyncErpGrades(syncErpGrades, attempt, result);
      return res.status(201).json({
        ok: true,
        attemptToken: attempt.attempt_token,
        studentName: attempt.student_name,
        completed: Boolean(attempt.completed_at),
        resultAvailable: true,
        portalSyncStatus,
        result,
        timedOut: Boolean(session.listening_timed_out),
        next: attempt.completed_at ? 'result' : 'reading'
      });
    }
    const studentResult = await pool.query(findStudentForTermTestSql, [
      parsed.data.classCode,
      slug.data,
      parsed.data.studentRef
    ]);
    if (studentResult.rowCount !== 1) {
      return res.status(404).json({ ok: false, error: 'STUDENT_NOT_FOUND', message: 'Không tìm thấy học viên trong lớp này.' });
    }
    const row = studentResult.rows[0];
    const testDefinition = parseStoredTest(row);
    const listeningResult = gradeSection(
      testDefinition.listening_definition,
      parsed.data.answers,
      testDefinition.listening_band_adjustment
    );
    const insertResult = await pool.query(insertListeningAttemptSql, [
      parsed.data.clientSubmissionId,
      testDefinition.test_slug,
      testDefinition.definition_version,
      row.class_id,
      row.class_name,
      row.student_id,
      row.student_name,
      JSON.stringify(parsed.data.answers),
      JSON.stringify(listeningResult)
    ]);
    const attempt = insertResult.rows[0];
    if (!attempt || attempt.class_id !== String(row.class_id) || attempt.student_id !== String(row.student_id)) {
      return res.status(409).json({ ok: false, error: 'SUBMISSION_ID_CONFLICT', message: 'Mã gửi bài đã được dùng cho lượt làm khác.' });
    }
    // Luôn dùng kết quả đã lưu; lần gửi lại cùng mã không được phép thay đổi điểm Portal.
    const result = attempt.combined_result || buildListeningResult(testDefinition, attempt.listening_result);
    logTermTestEvent('submission_completed', testDefinition.test_slug, attempt.attempt_token, {
      section: 'listening',
      answeredCount: Number(attempt.listening_result?.answered) || 0,
      resumedActiveAttempt: Boolean(attempt.resumed_active_attempt)
    });
    const portalSyncStatus = await trySyncErpGrades(syncErpGrades, attempt, result);
    return res.status(201).json({
      ok: true,
      attemptToken: attempt.attempt_token,
      studentName: row.student_name,
      completed: Boolean(attempt.completed_at),
      resultAvailable: true,
      portalSyncStatus,
      result,
      resumedActiveAttempt: Boolean(attempt.resumed_active_attempt),
      readingStartedAt: attempt.reading_started_at || null,
      readingDeadlineAt: attempt.reading_deadline_at || null,
      readingDraft: attempt.reading_draft || {},
      readingDraftRevision: Number(attempt.reading_draft_revision) || 0,
      next: attempt.completed_at ? 'result' : 'reading'
    });
  }));

  app.post('/api/term-tests/:testSlug/reading/start', testWriteLimiter, asyncRoute(async (req, res) => {
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const parsed = readingStartSchema.safeParse(req.body);
    if (!slug.success || !parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_READING_START', message: 'Yêu cầu bắt đầu Reading không hợp lệ.' });
    }
    const readingMinutes = supportsProtectedTest(slug.data)
      ? termTestAssetService.getTiming(slug.data).readingDurationMinutes
      : 60;
    const started = await pool.query(startReadingAttemptSql, [parsed.data.attemptToken, slug.data, readingMinutes || 60]);
    if (started.rowCount !== 1) {
      return res.status(404).json({ ok: false, error: 'ATTEMPT_NOT_FOUND', message: 'Không tìm thấy lượt Listening để bắt đầu Reading.' });
    }
    const row = started.rows[0];
    return res.json({
      ok: true,
      attemptToken: row.attempt_token,
      readingStartedAt: row.reading_started_at,
      readingDeadlineAt: row.reading_deadline_at,
      readingDraft: row.reading_draft || {},
      readingDraftRevision: Number(row.reading_draft_revision) || 0,
      serverNow: row.server_now
    });
  }));

  app.post('/api/term-tests/:testSlug/reading/draft', testDraftLimiter, asyncRoute(async (req, res) => {
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const parsed = readingDraftSchema.safeParse(req.body);
    if (!slug.success || !parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_READING_DRAFT', message: 'Bản lưu Reading không hợp lệ.' });
    }
    const saved = await pool.query(saveReadingDraftSql, [
      parsed.data.attemptToken,
      JSON.stringify(parsed.data.answers),
      parsed.data.revision ?? null
    ]);
    if (saved.rowCount !== 1) {
      return res.status(409).json({ ok: false, error: 'READING_LOCKED', message: 'Reading đã hết giờ hoặc đã được thu bài.' });
    }
    const row = saved.rows[0];
    logTermTestEvent('draft_saved', slug.data, parsed.data.attemptToken, {
      section: 'reading',
      revision: Number(row.reading_draft_revision) || 0,
      answeredCount: countAnswered(parsed.data.answers),
      accepted: Boolean(row.accepted)
    }, termJournal && { 'server:reading:answers': JSON.stringify(row.reading_draft || {}) });
    return res.json({
      ok: true,
      accepted: Boolean(row.accepted),
      revision: Number(row.reading_draft_revision) || 0,
      draft: row.reading_draft || {},
      deadlineAt: row.reading_deadline_at,
      savedAt: row.reading_draft_updated_at,
      serverNow: row.server_now
    });
  }));

  app.post('/api/term-tests/:testSlug/reading', testWriteLimiter, asyncRoute(async (req, res) => {
    const slug = testSlugSchema.safeParse(req.params.testSlug);
    const parsed = readingSubmissionSchema.safeParse(req.body);
    if (!slug.success || !parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_SUBMISSION', message: 'Bài Reading không hợp lệ.' });
    }
    const attemptResult = await pool.query(findAttemptForReadingSql, [parsed.data.attemptToken, slug.data]);
    if (attemptResult.rowCount !== 1) {
      return res.status(404).json({ ok: false, error: 'ATTEMPT_NOT_FOUND', message: 'Không tìm thấy lượt Listening tương ứng.' });
    }
    const attempt = attemptResult.rows[0];
    if (attempt.completed_at && attempt.combined_result) {
      const portalSyncStatus = await trySyncErpGrades(syncErpGrades, attempt, attempt.combined_result);
      return res.json({
        ok: true,
        attemptToken: attempt.attempt_token,
        completed: true,
        portalSyncStatus,
        next: 'result'
      });
    }
    const testDefinition = parseStoredTest({
      ...attempt,
      test_slug: attempt.slug,
      definition_version: attempt.version
    });
    const listeningResult = attempt.listening_result;
    const selectedSubmission = chooseTimedSubmissionAnswers({
      timedOut: Boolean(attempt.reading_timed_out),
      graceActive: Boolean(attempt.reading_submission_grace_active),
      submittedAnswers: parsed.data.answers,
      submittedRevision: parsed.data.draftRevision,
      serverDraft: attempt.reading_draft,
      serverRevision: attempt.reading_draft_revision
    });
    const effectiveAnswers = selectedSubmission.answers;
    const readingResult = gradeSection(testDefinition.reading_definition, effectiveAnswers, 0);
    const combinedResult = buildCombinedResult(testDefinition, listeningResult, readingResult);
    const completeResult = await pool.query(completeReadingAttemptSql, [
      parsed.data.attemptToken,
      JSON.stringify(effectiveAnswers),
      JSON.stringify(readingResult),
      JSON.stringify(combinedResult)
    ]);
    if (completeResult.rowCount !== 1) throw new Error('Không thể hoàn tất bài Reading.');
    const storedCombinedResult = completeResult.rows[0].combined_result;
    logTermTestEvent('submission_completed', slug.data, parsed.data.attemptToken, {
      section: 'reading',
      revision: parsed.data.draftRevision,
      answeredCount: countAnswered(effectiveAnswers),
      timedOut: Boolean(attempt.reading_timed_out),
      snapshotSource: selectedSubmission.source
    });
    const portalSyncStatus = await trySyncErpGrades(syncErpGrades, attempt, storedCombinedResult);
    return res.json({
      ok: true,
      attemptToken: parsed.data.attemptToken,
      completed: true,
      portalSyncStatus,
      timedOut: Boolean(attempt.reading_timed_out),
      next: 'result'
    });
  }));

  // Giữ dàn ý riêng từng Task; dùng giới hạn nháp và kho K67 như bài Writing chính.
  registerTermTestPlanning(app, { pool, limiter: testDraftLimiter });

  app.post('/api/term-tests/writing', testDraftLimiter, asyncRoute(async (req, res) => {
    const parsed = writingSubmissionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_WRITING', message: 'Bài Writing không hợp lệ.' });
    }
    // Nhận phiên bản máy chủ mà trình duyệt đã đọc; client cũ không được ghi nháp mù.
    // Submit hết giờ được SQL chốt bản đã lưu; thiếu base trước giờ sẽ bị từ chối mà không mutation.
    const clientUpdateRequired = () => res.status(409).json({
      ok: false,
      error: 'WRITING_CLIENT_UPDATE_REQUIRED',
      message: 'Phiên bản trang này cần được cập nhật trước khi lưu Writing. Hãy giữ bản bài viết trên máy và tải lại trang.'
    });
    if (parsed.data.action === 'draft' && parsed.data.baseRevision === undefined) {
      return clientUpdateRequired();
    }
    const attemptSlugResult = await pool.query(findTermTestAttemptSlugSql, [parsed.data.attemptToken]);
    if (attemptSlugResult.rows[0]?.writing_scope==='lr_only') return res.status(409).json({
      ok:false,error:'WRITING_NOT_APPLICABLE',message:'Phiếu này chỉ nhập Listening/Reading. Writing được giữ ở lượt thi chính thức.'
    });
    const attemptSlug = String(attemptSlugResult.rows[0]?.test_slug || '');
    const writingMinutes = supportsProtectedTest(attemptSlug)
      ? termTestAssetService.getTiming(attemptSlug).writingDurationMinutes
      : 60;
    const saved = await pool.query(saveTermTestWritingSql, [
      parsed.data.attemptToken,
      parsed.data.task1,
      parsed.data.task2,
      parsed.data.action,
      writingMinutes || 60,
      parsed.data.baseRevision ?? null
    ]);
    if (saved.rowCount !== 1) {
      return res.status(404).json({
        ok: false,
        error: 'WRITING_ATTEMPT_NOT_FOUND',
        message: 'Chưa tìm thấy lượt Reading đã hoàn thành để lưu Writing.'
      });
    }
    const row = saved.rows[0];
    if (row.writing_reason === 'client_update_required') return clientUpdateRequired();
    // SQL trả bài canonical và ACK nội dung riêng; hết giờ vẫn chấm bài đã lưu vừa chốt.
    // Submit xung đột chưa nộp hoặc khác bài đã chốt không tạo công việc AI.
    const shouldEnsureGrading = parsed.data.action === 'submit' && (
      row.writing_accepted === true
      || (row.writing_reason === 'deadline_expired' && Boolean(row.writing_submitted_at))
    );
    const grading = shouldEnsureGrading
      ? await ensureTermTestWritingGrading(row)
      : null;
    try {
      termJournal?.business(parsed.data.action === 'submit' && row.writing_submitted_at ? 'submission_completed' : 'draft_saved',
        attemptSlug, parsed.data.attemptToken, {
          section: 'writing', revision: Number(row.writing_draft_revision || 0),
          accepted: row.writing_accepted === true, reason: row.writing_reason,
        }, {
          'server:writing:task1': String(row.writing_task_1 || ''),
          'server:writing:task2': String(row.writing_task_2 || ''),
          'server:writing:outline': String(row.writing_outline || ''),
        });
    } catch {}
    return res.json({
      ok: true,
      attemptToken: saved.rows[0].attempt_token,
      writing: {
        ...serializeTermTestWriting(row, grading),
        accepted: row.writing_accepted === true,
        reason: row.writing_reason
      }
    });
  }));

  const authorizeOfficialResult = asyncRoute(async (req, res, next) => {
    const profiles = {
      officialTerm1: {slug:'term-test-1',enabled:term1ParallelEntryInUse(config)},
      officialTerm2: {slug:'term-test-2',enabled:['on','drain'].includes(config.term2ParallelEntryMode)},
      officialPretest: {slug:'pretest-lesson-16',enabled:['on','drain'].includes(config.pretestParallelEntryMode)},
      officialMini: {slug:'mini-test-lesson-5',enabled:['on','drain'].includes(config.miniCbtParallelEntryMode)},
    };
    const keys=Object.keys(profiles).filter(name=>Object.hasOwn(req.body||{},name));
    if (!keys.length) return next();
    const [key]=keys;
    const {slug,enabled}=profiles[key];
    if (!enabled) {
      return res.status(404).json({ok:false, error:'RESULT_NOT_FOUND', message:'Kết quả chưa sẵn sàng hoặc không tồn tại.'});
    }
    const identity = officialIdentitySchema.safeParse(req.body[key]);
    if (!identity.success || keys.length!==1 || req.body.attemptToken) {
      return res.status(400).json({ok:false, error:'INVALID_RESULT_IDENTITY', message:'Hãy xác nhận lại lớp và họ tên.'});
    }
    return requireContext(req, res, async () => {
      try {
        const {classCode, studentRef} = identity.data;
        const {rows} = await readPreparedStudent(req, classCode, slug, studentRef);
        const student = rows.length === 1 ? rows[0] : null;
        const official = student && await readOfficialAttempt(pool,
          [slug, student.definition_version, student.class_id, student.student_id]);
        const miniPaper=key==='officialMini' && (official?.exam_delivery==='answer_sheet'||official?.session_attempt_mode==='answer_sheet');
        if (!officialResultReady(official) || miniPaper) {
          return res.status(404).json({ok:false, error:'RESULT_NOT_FOUND', message:'Kết quả chưa sẵn sàng hoặc không tồn tại.'});
        }
        req.officialAttemptResult = {attemptToken:official.id, studentRef, examMode:official.exam_mode, key};
        return next();
      } catch (error) {
        if (error.code==='EXAM_HISTORY_REVIEW') {
          return res.status(error.status).json({ok:false, error:error.code, message:error.message});
        }
        return next(error);
      }
    });
  });
  app.locals.termTestResultStream = registerTermTestResultStream(app, { ...resultStreamOptions, pool, limiter: testReadLimiter });
  mountAnswerExplanations(app, { pool, config, limiter: testReadLimiter, authorizeOfficialResult });

  app.post('/api/term-tests/result', testReadLimiter, authorizeOfficialResult, asyncRoute(async (req, res) => {
    const official = req.officialAttemptResult;
    const parsed = resultRequestSchema.safeParse(official || req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_RESULT_TOKEN', message: 'Mã kết quả không hợp lệ.' });
    }
    const result = await pool.query(fetchTermTestResultSql, [parsed.data.attemptToken]);
    if (result.rowCount !== 1 || (official && (result.rows[0].superseded_at || !officialResultReady(result.rows[0])))) {
      return res.status(404).json({ ok: false, error: 'RESULT_NOT_FOUND', message: 'Kết quả chưa sẵn sàng hoặc không tồn tại.' });
    }
    const row = result.rows[0];
    const termTestResult = row.combined_result || buildListeningResult(row, row.listening_result);
    const lrOnly = row.writing_scope==='lr_only' && ['term-test-1','term-test-2'].includes(row.test_slug);
    const grading = lrOnly ? await termTestWritingGradingService?.getInheritedStatus?.(row.attempt_token) ?? null
      : official ? await termTestWritingGradingService?.getStatus?.(row.attempt_token) : await ensureTermTestWritingGrading(row);
    if(lrOnly) delete row.writing_source_attempt_id;
    const portalSyncStatus = official ? null : await trySyncErpGrades(
      syncErpGrades,
      row,
      termTestResult,
      !lrOnly && grading?.ready ? grading.writingScore : null
    );
    if (official) {
      if (req.body.includeContent === true && !requireTermTestAssets(res)) return;
      const writing = serializeTermTestWriting(row, grading);
      delete writing.sourceAttemptId;
      if (grading?.tasks) writing.grading = {...grading, tasks:grading.tasks.map(({source, ...task}) => {
        const {attemptId, ...ruleSource} = source || {};
        return source ? {...task, source:ruleSource} : task;
      })};
      return res.json({
        ok:true, [official.key]:true, studentRef:official.studentRef, testSlug:row.test_slug, examMode:official.examMode,
        className:row.class_name, studentName:row.student_name, completed:true, completedAt:row.completed_at,
        writing, result:termTestResult,
        ...(['officialPretest','officialMini'].includes(official.key)?{portalSyncStatus:'not_applicable'}:{}),
        ...(req.body.includeContent === true ? {content:await termTestAssetService.getContent(row.test_slug)} : {})
      });
    }
    return res.json({
      ok: true,
      attemptToken: row.attempt_token,
      testSlug: row.test_slug,
      className: row.class_name,
      studentName: row.student_name,
      completed: Boolean(row.completed_at),
      completedAt: row.completed_at,
      exam: {
        examSessionToken: row.exam_session_token || null,
        readingStartedAt: row.reading_started_at || null,
        readingDeadlineAt: row.reading_deadline_at || null,
        serverNow: row.server_now || null
      },
      writing: serializeTermTestWriting(row, grading),
      portalSyncStatus,
      result: termTestResult
    });
  }));

  app.post('/api/term-tests/result/review', testReadLimiter, authorizeOfficialResult, asyncRoute(async (req, res) => {
    if (!requireTermTestAssets(res)) return;
    const parsed = resultRequestSchema.safeParse(req.officialAttemptResult || req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_RESULT_TOKEN', message: 'Mã kết quả không hợp lệ.' });
    }
    const result = await pool.query(fetchTermTestAttemptReviewSql, [parsed.data.attemptToken]);
    if (result.rowCount !== 1 || (req.officialAttemptResult && result.rows[0].superseded_at)) {
      return res.status(404).json({
        ok: false,
        error: 'ATTEMPT_REVIEW_NOT_READY',
        message: 'Chỉ có thể xem lại toàn bộ bài sau khi đã hoàn thành mọi kỹ năng của đề.'
      });
    }
    const row = result.rows[0];
    const content = await termTestAssetService.getContent(row.test_slug);
    return res.json({ ok: true, review: serializeAttemptReview(row, content) });
  }));

  const auth = createAuthService({ config, pool, verifyGoogleToken });
  const authenticate = auth.authenticate;
  if (['on','drain'].includes(timerMode) && termTestAssetService) {
    mountTerm1TimerTeacher(app, { pool, assets:termTestAssetService, authenticate, auth, requireContext,
      readLimiter:testReadLimiter, writeLimiter:testWriteLimiter, mode:timerMode, logEvent:logTermTestEvent });
  }
  mountTeacherAnswerExplanations(app, {
    pool, config, limiter: testReadLimiter, authenticate, requireContext,
    readAuthorization: auth.readAuthorization, querySchema: teacherAttemptReviewQuerySchema
  });
  mountDesignDemo(app, { pool, requireContext, limiter: testReadLimiter, assets: termTestAssetService });
  const authLoginLimiter = rateLimit({
    windowMs: 10 * 60_000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { ok: false, error: 'RATE_LIMITED', message: 'Có quá nhiều lần đăng nhập; vui lòng thử lại sau.' }
  });
  
  
  
  
  app.get('/api/auth/me', authenticate, requireContext, (req, res) => {
    res.json({ ok: true, reviewer: req.reviewer });
  });
  app.post('/api/auth/session', authLoginLimiter, requireContext, asyncRoute(auth.login));
  app.get('/api/auth/session', authenticate, requireContext, (req, res) => {
    res.json({ ok: true, reviewer: req.reviewer });
  });
  app.delete('/api/auth/session', authenticate, asyncRoute(auth.logout));

  mountTeacherSavedProgress(app,{pool,authenticate,requireContext,limiter:testReadLimiter,auth});
  mountTeacherSubmissionHoldExport(app,{pool,authenticate,requireContext,limiter:testReadLimiter,auth,
    reviewersByTest:{'term-test-1':config.term1HoldExportReviewers,'term-test-2':config.term2HoldExportReviewers},
    logEvent:logTermTestEvent});
  mountTeacherLrSubmissionHoldExport(app,{pool,authenticate,requireContext,limiter:testReadLimiter,auth,
    reviewers:config.lrHoldExportReviewers,logEvent:logTermTestEvent});
  mountTeacherAudioRecovery(app,{pool,authenticate,requireContext,limiter:testReadLimiter,
    readScope:(db,input,req)=>readTeacherSavedProgress(db,input,req.reviewer.email,auth.readAuthorization(req))});
  mountReadinessTeacher(readinessTeacherRoutes,{pool,config,authenticate,requireContext,limiter:testReadLimiter,auth});
  app.get('/api/term-tests/teacher/options', testReadLimiter, authenticate, requireContext, asyncRoute(async (req, res) => {
    const sql = req.query.view === 'pretest' ? termTestTeacherOptionsSql(true) : listTermTestTeacherOptionsSql;
    const result = await pool.query(sql, [
      req.reviewer.email,
      auth.readAuthorization(req)
    ]);
    const response = result.rows[0]?.response || { classes: [], tests: [] };
    return res.json({ ok: true, reviewer: req.reviewer, ...response });
  }));

  app.post('/api/mini-tests/results', testReadLimiter, asyncRoute(async (req, res) => {
    if (!config.miniTestSyncSecret) {
      return res.status(503).json({ ok: false, error: 'MINI_TEST_SYNC_DISABLED', message: 'Chức năng lưu Mini Test chưa được cấu hình.' });
    }
    if (!hasValidSharedSecret(req.get('x-mini-test-sync'), config.miniTestSyncSecret)) {
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: 'Khóa đồng bộ không hợp lệ.' });
    }
    const parsed = miniTestSubmissionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_MINI_TEST_RESULT', message: 'Kết quả Mini Test không hợp lệ.' });
    }

    const studentResult = await pool.query(findStudentForMiniTestSql, [
      parsed.data.classCode,
      parsed.data.studentName
    ]);
    if (studentResult.rowCount !== 1) {
      return res.status(404).json({ ok: false, error: 'STUDENT_NOT_FOUND', message: 'Không tìm thấy duy nhất một học viên phù hợp trong lớp.' });
    }
    const student = studentResult.rows[0];
    const result = buildMiniTestResult({
      testSlug: parsed.data.testSlug,
      listeningCorrect: parsed.data.scores.listeningCorrect,
      readingCorrect: parsed.data.scores.readingCorrect,
      typeStats: parsed.data.typeStats
    });
    const saved = await pool.query(upsertMiniTestResultSql, [
      parsed.data.sourceSubmissionKey,
      parsed.data.testSlug,
      student.class_id,
      student.class_name,
      student.student_id,
      student.student_name,
      parsed.data.sourceSubmittedAt,
      parsed.data.scores.listeningCorrect,
      parsed.data.scores.readingCorrect,
      JSON.stringify(result)
    ]);
    if (saved.rowCount !== 1) throw new Error('Không thể lưu kết quả Mini Test.');
    return res.status(201).json({
      ok: true,
      status: 'stored',
      sourceSubmissionKey: parsed.data.sourceSubmissionKey
    });
  }));

  function authenticateWritingSync(req, res) {
    if (!config.writingTestSyncSecret) {
      res.status(503).json({ ok: false, error: 'WRITING_SYNC_DISABLED', message: 'Chức năng đồng bộ Writing chưa được cấu hình.' });
      return false;
    }
    if (!hasValidSharedSecret(req.get('x-writing-test-sync'), config.writingTestSyncSecret)) {
      res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: 'Khóa đồng bộ không hợp lệ.' });
      return false;
    }
    return true;
  }

  function requireTermTestWritingGrading(res) {
    if (termTestWritingGradingService) return true;
    res.status(503).json({
      ok: false,
      error: 'TERM_TEST_WRITING_GRADING_DISABLED',
      message: 'Chức năng chấm Writing bài thi máy chưa được bật.'
    });
    return false;
  }

  app.post('/api/term-tests/writing-grading/jobs/claim', testWriteLimiter, asyncRoute(async (req, res) => {
    if (!authenticateWritingSync(req, res) || !requireTermTestWritingGrading(res)) return;
    const parsed = writingGradingClaimSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_GRADING_CLAIM', message: 'Yêu cầu nhận việc chấm không hợp lệ.' });
    }
    const jobs = await termTestWritingGradingService.claimJobs(parsed.data);
    try {
      for (const job of jobs) termJournal?.job('job_claimed', {
        jobId: job.jobId, workerId: parsed.data.workerId, attemptNumber: job.attemptCount,
      }, { status: 'claimed' });
    } catch {}
    if (config.termTestPublicApiBaseUrl && config.writingTestSyncSecret) {
      for (const job of jobs) {
        if (!String(job.imageUrl || '').startsWith('data:image/')) continue;
        const token = buildTermTestWritingImageToken(config.writingTestSyncSecret, job.jobId);
        job.imageUrl = `${config.termTestPublicApiBaseUrl}/api/term-tests/writing-grading/assets/${encodeURIComponent(job.jobId)}?token=${token}`;
      }
    }
    return res.json({ ok: true, jobs });
  }));

  app.get('/api/term-tests/writing-grading/assets/:jobId', testReadLimiter, asyncRoute(async (req, res) => {
    if (!config.writingTestSyncSecret || !requireTermTestWritingGrading(res)) return;
    const params = writingGradingImageParamsSchema.safeParse(req.params);
    const query = writingGradingImageQuerySchema.safeParse(req.query);
    if (!params.success || !query.success || !verifyTermTestWritingImageToken(
      config.writingTestSyncSecret,
      params.success ? params.data.jobId : '',
      query.success ? query.data.token : ''
    )) {
      return res.status(403).json({ ok: false, error: 'WRITING_GRADING_IMAGE_FORBIDDEN', message: 'Liên kết ảnh đề không hợp lệ.' });
    }
    const dataUrl = await termTestWritingGradingService.getJobImage(params.data.jobId);
    if (!dataUrl) {
      return res.status(404).json({ ok: false, error: 'WRITING_GRADING_IMAGE_NOT_FOUND', message: 'Không tìm thấy ảnh đề.' });
    }
    const image = decodeTermTestWritingImageDataUrl(dataUrl);
    res.set('Cache-Control', 'private, no-store');
    return res.type(image.mimeType).send(image.body);
  }));

  app.post('/api/term-tests/writing-grading/jobs/dispatch-complete', testWriteLimiter, asyncRoute(async (req, res) => {
    if (!authenticateWritingSync(req, res) || !requireTermTestWritingGrading(res)) return;
    const parsed = writingGradingDispatchCompleteSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_GRADING_DISPATCH', message: 'Kết quả gửi bài chấm không hợp lệ.' });
    }
    const result = await termTestWritingGradingService.completeDispatch(parsed.data);
    try { termJournal?.job('callback_received', parsed.data, result); } catch {}
    return res.json({ ok: true, ...result });
  }));

  app.post('/api/term-tests/writing-grading/jobs/result', testWriteLimiter, asyncRoute(async (req, res) => {
    if (!authenticateWritingSync(req, res) || !requireTermTestWritingGrading(res)) return;
    const v2=Object.hasOwn(req.body??{},'resultV2');
    if (!v2 && req.body?.result?.protocol!==undefined && req.body.result.protocol!=='legacy-v1') {
      return res.status(400).json({ok:false,error:'INVALID_GRADING_PROTOCOL'});
    }
    const parsed = (v2 ? writingGradingV2Schema : writingGradingResultSchema).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_GRADING_RESULT', message: 'Bài chấm Writing không đủ dữ liệu bắt buộc.' });
    }
    const input=v2 ? {...parsed.data,result:parsed.data.resultV2} : parsed.data;
    if (v2) delete input.resultV2;
    const result = await termTestWritingGradingService.completeResult(input);
    try { termJournal?.job('job_completed', input, result); } catch {}
    return res.json({ ok: true, ...result });
  }));

  app.post('/api/term-tests/writing-grading/jobs/fail', testWriteLimiter, asyncRoute(async (req, res) => {
    if (!authenticateWritingSync(req, res) || !requireTermTestWritingGrading(res)) return;
    const parsed = writingGradingFailSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_GRADING_FAILURE', message: 'Thông tin lỗi chấm Writing không hợp lệ.' });
    }
    const result = await termTestWritingGradingService.failJob(parsed.data);
    try { termJournal?.job('job_failed', parsed.data, result); } catch {}
    return res.json({ ok: true, ...result });
  }));

  

  

  

  

  

  app.get('/api/term-tests/teacher/results', testReadLimiter, authenticate, requireContext, asyncRoute(async (req, res) => {
    const parsed = teacherResultsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_QUERY', message: 'Tên lớp hoặc mã bài test không hợp lệ.' });
    }
    const withRetakes = Boolean(termTestWritingGradingService?.getInheritedStatus)
      && ['term-test-1','term-test-2'].includes(parsed.data.test);
    const result = await pool.query(teacherResultsQuery(withRetakes), [
      parsed.data.class,
      parsed.data.test,
      req.reviewer.email,
      auth.readAuthorization(req)
    ]);
    const row = result.rows[0];
    if (!row) {
      return res.status(404).json({ ok: false, error: 'TEST_NOT_FOUND', message: 'Bài test chưa được mở.' });
    }
    if (Number(row.class_count) !== 1) {
      return res.status(404).json({ ok: false, error: 'CLASS_NOT_FOUND', message: 'Không tìm thấy duy nhất một lớp phù hợp.' });
    }
    if (Number(row.authorized_class_count) !== 1) {
      return res.status(403).json({ ok: false, error: 'ACCESS_DENIED', message: 'Tài khoản Google này chưa được cấp quyền cho lớp.' });
    }
    return res.json({
      ok: true,
      reviewer: req.reviewer,
      test: { slug: row.test_slug, title: row.test_title, version: Number(row.definition_version) },
      class: {
        id: row.class_id,
        name: row.class_name,
        accessMode: row.access_mode,
        isAssignedTeacher: Boolean(row.is_assigned_teacher)
      },
      students: row.students || []
    });
  }));

  app.get('/api/term-tests/teacher/writing-detail', testReadLimiter, authenticate, requireContext, asyncRoute(async (req, res) => {
    const parsed = teacherWritingDetailQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_QUERY', message: 'Yêu cầu xem bài chấm Writing không hợp lệ.' });
    }
    const result = await pool.query(fetchTermTestTeacherWritingDetailSql, [
      parsed.data.class,
      parsed.data.test,
      req.reviewer.email,
      auth.readAuthorization(req),
      parsed.data.student,
      parsed.data.task
    ]);
    const row = result.rows[0];
    if (!row) {
      return res.status(404).json({ ok: false, error: 'TEST_NOT_FOUND', message: 'Bài test chưa được mở.' });
    }
    if (Number(row.class_count) !== 1) {
      return res.status(404).json({ ok: false, error: 'CLASS_NOT_FOUND', message: 'Không tìm thấy duy nhất một lớp phù hợp.' });
    }
    if (Number(row.authorized_class_count) !== 1) {
      return res.status(403).json({ ok: false, error: 'ACCESS_DENIED', message: 'Tài khoản Google này chưa được cấp quyền cho lớp.' });
    }
    if (!row.writing_detail) {
      return res.status(404).json({ ok: false, error: 'WRITING_DETAIL_NOT_READY', message: 'Bài chấm Writing chi tiết chưa sẵn sàng.' });
    }
    return res.json({
      ok: true,
      studentName: row.student_name,
      writing: teacherWritingReview(row.writing_detail)
    });
  }));

  app.get('/api/term-tests/teacher/attempt-review', testReadLimiter, authenticate, requireContext, asyncRoute(async (req, res) => {
    if (!requireTermTestAssets(res)) return;
    const parsed = teacherAttemptReviewQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'INVALID_QUERY', message: 'Yêu cầu xem lại bài làm không hợp lệ.' });
    }
    const result = await pool.query(fetchTermTestTeacherAttemptReviewSql, [
      parsed.data.class,
      parsed.data.test,
      req.reviewer.email,
      auth.readAuthorization(req),
      parsed.data.student
    ]);
    const row = result.rows[0];
    if (!row) {
      return res.status(404).json({ ok: false, error: 'TEST_NOT_FOUND', message: 'Bài test chưa được mở.' });
    }
    if (Number(row.class_count) !== 1) {
      return res.status(404).json({ ok: false, error: 'CLASS_NOT_FOUND', message: 'Không tìm thấy duy nhất một lớp phù hợp.' });
    }
    if (Number(row.authorized_class_count) !== 1) {
      return res.status(403).json({ ok: false, error: 'ACCESS_DENIED', message: 'Tài khoản Google này chưa được cấp quyền cho lớp.' });
    }
    if (!row.student_name) {
      return res.status(404).json({
        ok: false,
        error: 'ATTEMPT_REVIEW_NOT_READY',
        message: 'Học viên chưa hoàn thành mọi kỹ năng của đề để xem lại toàn bộ bài.'
      });
    }
    const content = await termTestAssetService.getContent(row.test_slug);
    return res.json({ ok: true, review: serializeAttemptReview(row, content) });
  }));

  

  

  app.use((_req, res) => {
    res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Không tìm thấy endpoint.' });
  });

  app.use((error, _req, res, _next) => {
    if (error instanceof Term1ContinuationError) return res.status(error.status).json({ok:false,error:error.code,message:error.message});
    const protectedSubmission = term1SubmissionGuardError(error);
    if (protectedSubmission) return res.status(409).json({ok:false,error:protectedSubmission.code,message:protectedSubmission.message});
    if(error?.code==='P6740')return res.status(409).json({ok:false,error:'TIMER_SESSION_REQUIRED',message:'Lượt đang làm ở trang Listening không audio.'});
    if(error?.code==='P6730')return res.status(409).json({ok:false,error:'AUDIO_END_NOT_CONFIRMED',message:'Audio chưa được xác nhận phát hết. Bài làm vẫn được giữ.'});
    if(error?.code==='P6731')return res.status(409).json({ok:false,error:'LISTENING_REVIEW_ACTIVE',message:'Bạn vẫn còn thời gian rà bài Listening sau khi nghe hết audio.'});
    if(error?.code==='P6703')return res.status(409).json({ok:false,error:'AUDIO_OWNER_REQUIRED',message:'Tab hoặc thiết bị này không còn quyền sửa/nộp Listening. Quay lại nơi đang thi.'});
    if(error?.code==='P6701')return res.status(409).json({ok:false,error:'AUDIO_INCIDENT_OPEN',message:'Bài đang được giữ để xử lý sự cố audio. Chưa thu bài hoặc nhận thay đổi đáp án.'});
    if(error?.code==='P6721')return res.status(409).json({ok:false,error:'MINI_OFFLINE_JOURNEY_ACTIVE',message:'Lượt đang được giữ ở chế độ offline. Hãy mở lại trên thiết bị đã bắt đầu.'});
    if(error?.code==='P6722')return res.status(409).json({ok:false,error:'TERM_OFFLINE_JOURNEY_ACTIVE',message:'Lượt đang được giữ ở chế độ offline. Hãy mở lại trên thiết bị đã bắt đầu.'});
    if(error?.code==='P6702')return res.status(409).json({ok:false,error:'AUDIO_SESSION_REQUIRED',message:'Hãy dùng đúng phiên Listening đang mở để nộp bài.'});
    if(error instanceof AudioRecoveryError)return res.status(error.status).json({ok:false,error:error.code,message:error.message});
    if (error instanceof TermTestWritingGradingError) {
      return res.status(error.httpStatus).json({ ok: false, error: error.code, message: error.message });
    }
    const requestId = crypto.randomUUID();
    // Chỉ log mã tra cứu và loại lỗi; không ghi token, payload hoặc dữ liệu học viên.
    console.error(`API error request_id=${requestId} type=${error?.name || 'Error'}`);
    res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: 'Hệ thống gặp lỗi tạm thời.', requestId });
  });

  return app;
}
