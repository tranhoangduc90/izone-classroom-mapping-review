import {startDeliveryMonitor} from './learning-delivery-monitor.js';
import {deliveryRosterSource} from './learning-delivery-roster.js';
import {formExchange} from './learning-form-exchange.js';
import { learningTestSlugPattern } from './learning-test-slugs.js';
import {createLearningAssignmentRoster} from './learning-assignment-roster.js';
import {classIdsForRosterRefresh,createIntradayClassRoster,readIntradayRoster,readIntradayRosterClassIds} from './learning-intraday-class-roster.js';
import {observePortalRequest} from './learning-portal-context.js';
import { calendarCounts } from './learning-portal-assignment-schedule.js';
import { selectionCounts } from './learning-selection-rules.js';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {createResultsRollout} from './learning-speaking-results.js';
import { LearningError, createLearningService } from './learning-service.js';
import { createScheduleMonitor } from './learning-schedule-reconciliation.js';
import { watchUpcomingAssignments } from './learning-read-warmup.js';
import { fetchLearningDemoSourceSql, fetchTeacherLearningDemoGrantSql } from './learning-sql.js';
import { createLearningDemoGrant,createLearningDraftDemoGrant,createLearningLibraryDemoGrant,verifyLearningDemoGrant } from './learning-demo-grant.js';
import {createLearningFormDraftService} from './learning-form-drafts.js';
import {sharedCourseCapabilities} from './learning-shared-course-policy.js';
import {AUTHORING_TYPES,FormAuthoringError} from './learning-form-authoring.js';
import {createLearningPeerLibrary} from './learning-peer-library.js';
import {createProgressLinkCipher} from './learning-journey-comments.js';
import {createLearningAssignmentManagement} from './learning-assignment-management.js';
import {createLearningFormLibrary} from './learning-form-library.js';
import {archiveCatalog,isCatalogAdmin} from './learning-catalog-archive.js';
import {createFrontendReleaseReader} from './learning-frontend-release.js';
import {withAssignmentOrigins} from './learning-assignment-origin.js';
import {createLearningPortalTestReader} from './learning-portal-tests.js';
import {createLearningLiveUpdates} from './learning-realtime.js';
import {registerDraftDisplayTimings, draftDisplayReadTiming} from './learning-draft-display-timings.js';
import {registerTeacherWritingResultRoutes} from './learning-teacher-writing.js';
import {registerStudentPortalRoutes} from './learning-student-portal.js';

import {responseMapSchema} from './learning-contracts.js';
import {observeResponseWrite,parseResponseWrite,rejectResponseInput} from './learning-response-input.js';

const uuidSchema = z.string().uuid();
const publicAssignmentSchema = z.object({ publicToken: uuidSchema }).strict();
const startAttemptSchema = z.object({
  publicToken: uuidSchema,
  studentRef: uuidSchema,
  clientIdempotencyKey: uuidSchema,
  identityConfirmed: z.literal(true)
}).strict();
const draftSchema = z.object({
  attemptToken: uuidSchema,
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  definitionHash: z.string().regex(/^[0-9a-f]{64}$/),
  responses: responseMapSchema
}).strict();
const checkpointSubmitSchema = z.object({
  attemptToken: uuidSchema,
  checkpointSubmissionId: uuidSchema,
  blockId: uuidSchema,
  checkpoint: z.number().int().min(1).max(20),
  draftRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  definitionHash: z.string().regex(/^[0-9a-f]{64}$/),
  responses: draftSchema.shape.responses,
  idempotencyKey: z.string().trim().min(10).max(300)
}).strict();
const submitSchema = z.object({
  attemptToken: uuidSchema,
  submissionId: uuidSchema,
  definitionHash: z.string().regex(/^[0-9a-f]{64}$/),
  draftRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  responses: draftSchema.shape.responses
}).strict();
const resultSchema = z.object({ attemptToken: uuidSchema }).strict();
const studentJourneySchema = z.union([
  z.object({ accessToken: z.string().trim().regex(/^[A-Za-z0-9_-]{32,200}$/),includeSkills:z.boolean().optional() }).strict(),
  z.object({
    publicToken: uuidSchema,
    studentRef: uuidSchema,
    identityConfirmed: z.literal(true),includeSkills:z.boolean().optional()
  }).strict()
]);
const studentSessionDetailSchema = z.union([
  z.object({accessToken:z.string().trim().regex(/^[A-Za-z0-9_-]{32,200}$/),
    sessionNumber:z.number().int().min(1).max(100)}).strict(),
  z.object({publicToken:uuidSchema,studentRef:uuidSchema,identityConfirmed:z.literal(true),
    sessionNumber:z.number().int().min(1).max(100)}).strict()
]);
const publishReflectionSchema = z.object({
  title: z.string().trim().min(3).max(200),
  courseCode: z.string().trim().max(80).optional().default(''),
  classId: z.string().regex(/^\d+$/),
  sessionNumber: z.number().int().min(1).max(100),
  opensAt: z.iso.datetime().nullable().optional(),
  closesAt: z.iso.datetime().nullable().optional(),
  items: z.array(z.object({
    libraryItemId: uuidSchema,
    checkpoint: z.number().int().min(1).max(3),
    required: z.boolean().default(true)
  }).strict()).min(2).max(20)
}).strict().superRefine((value, context) => {
  if (value.opensAt && value.closesAt && new Date(value.closesAt) <= new Date(value.opensAt)) {
    context.addIssue({ code: 'custom', path: ['closesAt'], message: 'Thời gian đóng phải sau thời gian mở.' });
  }
});
const publishQuizSchema = z.object({
  title: z.string().trim().min(3).max(200),
  courseCode: z.string().trim().max(80).optional().default(''),
  classId: z.string().regex(/^\d+$/),
  sessionNumber: z.number().int().min(1).max(100),
  opensAt: z.iso.datetime().nullable().optional(),
  closesAt: z.iso.datetime().nullable().optional(),
  definition: z.record(z.string(), z.unknown()),
  gradingKey: z.record(z.string(), z.unknown())
}).strict().superRefine((value, context) => {
  if (value.opensAt && value.closesAt && new Date(value.closesAt) <= new Date(value.opensAt)) {
    context.addIssue({ code: 'custom', path: ['closesAt'], message: 'Thời gian đóng phải sau thời gian mở.' });
  }
});
const dashboardQuerySchema = z.object({ assignment: uuidSchema }).strict();
const journeyContextQuerySchema = z.object({assignment:uuidSchema.optional(),
  classId:z.string().regex(/^\d{1,18}$/u).optional()}).strict()
  .refine(value=>Boolean(value.assignment)!==Boolean(value.classId),'Chọn đúng một lớp hoặc phiếu.');
const teacherJourneyPlanSchema = z.object({
  assignmentId: uuidSchema.optional(),
  classId:z.string().regex(/^\d{1,18}$/u).optional(),
  totalSessions: z.number().int().min(1).max(100),
  testSessionNumbers: z.array(z.number().int().min(1).max(100)).max(100),
  testSources: z.array(z.object({
    sessionNumber: z.number().int().min(1).max(100),
    testSlug: z.string().regex(learningTestSlugPattern)
  }).strict()).max(100).optional(),
  sessionDates: z.array(z.object({
    sessionNumber: z.number().int().min(1).max(100),
    date: z.iso.date(),
    erpSessionId: z.string().regex(/^\d{1,18}$/).optional()
  }).strict()).max(100).optional(),
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  expectedScheduleFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  operationId: uuidSchema.optional()
}).strict().superRefine((value, context) => {
  if(Boolean(value.assignmentId)===Boolean(value.classId)) context.addIssue({code:'custom',path:['classId'],message:'Chọn đúng một lớp hoặc phiếu.'});
  const numbers = value.testSessionNumbers;
  if (numbers.some((number, index) => number > value.totalSessions
    || (index > 0 && number <= numbers[index - 1]))) {
    context.addIssue({ code: 'custom', path: ['testSessionNumbers'],
      message: 'Các buổi Test phải tăng dần, không trùng và nằm trong tổng số buổi.' });
  }
  if ((value.sessionDates || []).some((item, index) => item.sessionNumber > value.totalSessions
    || (index > 0 && item.sessionNumber <= value.sessionDates[index - 1].sessionNumber))) {
    context.addIssue({ code: 'custom', path: ['sessionDates'],
      message: 'Ngày học phải gắn với buổi tăng dần, không trùng và nằm trong tổng số buổi.' });
  }
  const erpIds = (value.sessionDates || []).map(item => item.erpSessionId).filter(Boolean);
  if (new Set(erpIds).size !== erpIds.length) {
    context.addIssue({ code: 'custom', path: ['sessionDates'],
      message: 'Một dòng lịch ERP chỉ được ghép với một buổi.' });
  }
  const testSources = value.testSources || [];
  if (testSources.some((item, index) => item.sessionNumber > value.totalSessions
    || !numbers.includes(item.sessionNumber)
    || (index > 0 && item.sessionNumber <= testSources[index - 1].sessionNumber))
    || new Set(testSources.map(item => item.testSlug)).size !== testSources.length) {
    context.addIssue({ code: 'custom', path: ['testSources'],
      message: 'Mỗi bài Test phải ghép với một buổi Test duy nhất, theo thứ tự tăng dần.' });
  }
});
const attendanceOverrideSchema = z.object({
  assignmentId: uuidSchema,
  studentRef: uuidSchema,
  status: z.enum(['teacher_confirmed', 'not_eligible', 'pending_teacher']),
  reason: z.string().trim().min(3).max(500),
  operationId: uuidSchema
}).strict();
const blockReleaseSchema = z.object({
  assignmentId: uuidSchema,
  blockId: uuidSchema,
  status: z.enum(['locked', 'open', 'closed']),
  operationId: uuidSchema
}).strict();
const reportDeliverySchema = z.object({
  reportId: uuidSchema,
  assignmentId: uuidSchema,
  studentRef: uuidSchema,
  operationId: uuidSchema
}).strict();
const teacherHumanNoteSchema = z.object({
  reportId: uuidSchema,
  assignmentId: uuidSchema,
  studentRef: uuidSchema,
  noteText: z.string().trim().min(1).max(500)
}).strict();
const teacherSessionFeedbackSchema = z.object({
  assignmentId: uuidSchema,
  studentRef: uuidSchema,
  noteText: z.string().trim().min(1).max(500),
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  operationId: uuidSchema
}).strict();
const studentProgressLinkSchema = z.object({
  assignmentId: uuidSchema,
  studentRef: uuidSchema,
  accessToken: z.string().trim().regex(/^[A-Za-z0-9_-]{32,200}$/),
  expiresInDays: z.number().int().min(1).max(365).default(90),
  operationId: uuidSchema
}).strict();
const commentTarget={classId:z.string().regex(/^[1-9]\d{0,17}$/u),studentRef:uuidSchema,
  sessionNumber:z.coerce.number().int().min(1).max(100),
  assignmentId:uuidSchema.optional(),portalSessionId:z.string().regex(/^[1-9]\d{0,17}$/u).optional()};
const commentWriteSchema=z.object({...commentTarget,noteText:z.string().trim().min(1)
  .refine(value=>[...value].length<=1000),expectedRevision:z.number().int().min(0),operationId:uuidSchema}).strict();
const commentHideSchema=z.object({...commentTarget,expectedRevision:z.number().int().min(0),operationId:uuidSchema}).strict();
const commentHistorySchema=z.object(commentTarget).strict();
const speakingSchema=z.object({
  strengths:z.string().max(2000),improvements:z.string().max(2000),
  review:z.object({sessionNumber:z.number().int().min(1).max(100),revision:z.number().int().positive(),
    digest:z.string().regex(/^[a-f0-9]{64}$/u),fixed:z.boolean().nullable()}).strict().optional()
}).strict();
const commentDraftSchema=commentWriteSchema.extend({
  expectedDraftRevision:z.number().int().min(0),speaking:speakingSchema.optional()
});
const commentCheckSchema=z.union([
  commentDraftSchema.extend({action:z.enum(['draft','send'])}),
  commentHideSchema.extend({action:z.literal('delete')})
]);
const progressResolveSchema=z.object({classId:commentTarget.classId,studentRef:uuidSchema,operationId:uuidSchema}).strict();
const progressChangeSchema=progressResolveSchema.extend({expectedAccessId:uuidSchema.nullable()}).strict();
const studentCommentsSchema=z.union([studentJourneySchema,z.object({attemptToken:uuidSchema}).strict()]);

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function parseOrReply(schema, value, res, errorCode) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: errorCode, message: 'Dữ liệu gửi lên không hợp lệ.' });
    return null;
  }
  return parsed.data;
}

function attemptRateKey(req) {
  const token = req.body?.attemptToken;
  return typeof token === 'string' && /^[0-9a-f-]{36}$/i.test(token)
    ? `attempt:${token}`
    : `ip:${ipKeyGenerator(req.ip)}`;
}

// Chỉ ghi nhóm thiết bị ước tính, không lưu chuỗi nhận diện trình duyệt.
function screenDevice(req){
  const ua=String(req.get('User-Agent')||'').slice(0,520);
  if(/iPad|Tablet|Android(?!.*Mobile)/i.test(ua))return 'tablet';
  if(req.get('Sec-CH-UA-Mobile')==='?1'||/iPhone|Mobile|iPod/i.test(ua))return 'mobile';
  return /Windows|Macintosh|X11|CrOS/i.test(ua)?'desktop':'unknown';
}

export function createLearningRouter({ pool, authenticate:sharedAuthenticate, erpScheduleReader = null, classPolicy=null,
  portalAssignmentScheduleReader = null,portalClassRosterReader = null,
  portalFirstClasses=process.env.LEARNING_PORTAL_FIRST_CLASSES||'',
  portalFirstCourses=process.env.LEARNING_PORTAL_FIRST_COURSES||'',
  commentPortalSessionClassIds=process.env.LEARNING_COMMENT_PORTAL_SESSION_CLASS_IDS||'',
  testSourceReader = null, testResultReader = null, portalTestReader = null, demoSourceSecret = '', logger = null,
  journeyCommentsEnabled=false,progressLinkKeys={},progressLinkKeyVersion='v1',
  realtimeEnabled=false,realtimeStreamEnabled=true,realtimeClassIds=null,revalidate=null,checkpointAnalyticsClassIds=[],draftAnalyticsClassIds=[],draftDisplayTimingClassIds=[],
  sharedRevisionCatalog=process.env.LEARNING_SHARED_REVISION_CATALOG==='true',
  sharedEditingEnabled=sharedRevisionCatalog&&process.env.LEARNING_SHARED_EDITING!=='false' }) {
  const router = express.Router();
  router.use(observePortalRequest);
  // A limiter or an early permission check can end a read before learningReadTiming.
  router.use((req,res,next)=>{
    const context=res.locals.portalContext;
    if(context.clientRequest&&logger?.info){
      const started=performance.now();
      const record=cancelled=>{
        if(res.locals.progressLogTiming)return;
        try{logger.info(JSON.stringify({type:'progress_log_transport',...context,method:req.method,
          status:cancelled?0:res.statusCode,cancelled,durationMs:Math.round(performance.now()-started),
          serverOccurredAt:new Date().toISOString()}));}catch{/* Diagnostic only. */}
      };
      res.once('finish',()=>record(false));
      res.once('close',()=>{if(!res.writableFinished)record(true);});
    }
    next();
  });
  const displayTimingClassIds = logger?.info ? draftDisplayTimingClassIds.filter(id=>draftAnalyticsClassIds.includes(id)) : [];
  const authenticate=classPolicy?((req,res,next)=>sharedAuthenticate(req,res,error=>{
    if(error)return next(error);
    Promise.resolve(classPolicy.reviewer(req.reviewer)).then(actor=>{req.reviewer=actor;next();},next);
  })):sharedAuthenticate;
  const classRead=(actor,classId)=>classPolicy?classPolicy.classRead(actor,classId):actor;
  const assignmentRead=(actor,assignmentId,database)=>classPolicy?classPolicy.assignmentRead(actor,assignmentId,database):actor;
  const journeyRead=(actor,input)=>input.classId?classRead(actor,input.classId):assignmentRead(actor,input.assignment);
  const refreshReviewer=revalidate&&classPolicy?async req=>{
    const actor=await revalidate(req);
    return actor?classPolicy.reviewer(actor):null;
  }:revalidate;
  // Quan sát đường đọc/ghi mới bằng metadata; không ghi email, query, body, key hoặc token.
  router.use((req,res,next)=>{
    if(logger?.info&&/^\/teacher\/(erp-schedule|assignment-sessions|journey-plan|form-drafts|form-library|form-exchange|peer-library|form-publications|form-catalog|classes\/|assignments\/|session-comments|student-progress-links)/u.test(req.path)) {
      const started=performance.now(),correlation=res.locals.portalContext.correlation;
      res.on('finish',()=>{
        try {logger.info(JSON.stringify({type:'progress_log_operation',correlation,...res.locals.portalContext,
          operation:typeof req.route?.path==='string'?req.route.path:'teacher_request',method:req.method,
          status:res.statusCode,...res.locals.classDraftDelivery,...res.locals.sharedDraft,...res.locals.questionResponses,
          ...res.locals.submittedPartRead,...res.locals.peerLibrary,durationMs:Math.round(performance.now()-started),serverOccurredAt:new Date().toISOString()}));}
        catch { /* Lỗi logger không được làm hỏng nộp bài hoặc mutation đã commit. */ }
      });
    }
    next();
  });
  // Thí điểm IC2305; một lần đọc/lớp/5 phút, tối đa 10 lớp, không gọi AI.
  const warmClasses=[...new Set(String(process.env.LEARNING_SCHEDULE_MONITOR_CLASSES ??
    (process.env.NODE_ENV==='production'?'1294':'')).split(',').filter(id=>/^[1-9]\d{0,17}$/.test(id)))].slice(0,10);
  const monitoredReader = createScheduleMonitor(erpScheduleReader, {classIds:warmClasses});
  const configuredIds=value=>new Set(value.split(',').map(id=>id.trim()).filter(id=>/^[1-9]\d{0,17}$/u.test(id)));
  const portalClassIds=configuredIds(portalFirstClasses),portalCourseIds=configuredIds(portalFirstCourses);
  const portalFirstForClass=async (classId,timing)=>portalClassIds.has(String(classId))
    ||Boolean(portalCourseIds.size&&portalCourseIds.has(await classPolicy?.sourceCourseId?.(classId,timing)));
  const resultsForClass=createResultsRollout(classPolicy);
  const commentSessionIds=configuredIds(commentPortalSessionClassIds);
  const commentPortalSessionForClass=async classId=>(commentSessionIds.has(String(classId))||
    (await resultsForClass(classId)).speaking===true)&&await portalFirstForClass(classId);
  const portalWindowIds=configuredIds(process.env.LEARNING_PORTAL_WINDOW_CLASS_IDS||'');
  const portalWindowCourses=configuredIds(process.env.LEARNING_PORTAL_WINDOW_COURSES||'');
  const portalWindowForClass=async (classId,timing)=>{
    if(portalWindowIds.has(String(classId))){
      if(timing)timing.classMetadataRoute='pinned_class';
      return true;
    }
    const lookup=portalWindowCourses.size&&classPolicy?.sourceCourseId;
    if(timing)timing.classMetadataRoute=lookup?'course_lookup':portalWindowCourses.size?'no_directory':'no_course_filter';
    return Boolean(portalWindowCourses.size&&portalWindowCourses.has(await classPolicy?.sourceCourseId?.(classId,timing)));
  };
  const readPortal=portalAssignmentScheduleReader&&(async (classId,{background=false}={})=>{
    const started=performance.now();
    let status='ok';
    const sourceTiming={};
    try { return await portalAssignmentScheduleReader(classId,{sourceTiming,background}); }
    catch (error) { status='failed';sourceTiming.httpStatus??=error.httpStatus;throw error; }
    finally {
      try { logger?.info?.(JSON.stringify({type:'progress_log_read',operation:'portal_schedule',
        classId,background,status,...sourceTiming,durationMs:Math.round(performance.now()-started),serverOccurredAt:new Date().toISOString()})); }
      catch { /* Keep the API outcome independent of logging. */ }
    }
  });
  const warmIds=configuredIds(process.env.LEARNING_PORTAL_SCHEDULE_WARM_CLASSES||'');
  const refreshAhead=Boolean(readPortal&&process.env.LEARNING_PORTAL_SCHEDULE_WARMING_ENABLED==='1');
  const portalAssignmentReader=createScheduleMonitor(readPortal,{
    cacheMs:30000,displayCacheMs:30000,cacheFromStart:true,maxClasses:portalCourseIds.size?512:80+portalClassIds.size,
    refreshAhead,allowed:id=>!warmIds.size||warmIds.has(id),logger
  });
  const upcoming=refreshAhead||classPolicy?.warmDirectory?watchUpcomingAssignments({
    pool,monitor:portalAssignmentReader,warmDirectory:classPolicy?.warmDirectory,logger
  }):null;
  router.closeWarmup=()=>{
    deliveryMonitor?.close();
    upcoming?.close();portalAssignmentReader?.close();monitoredReader?.close();classPolicy?.close?.();
  };
  const intradayIds=readIntradayRosterClassIds();
  const intradayEnabled=classId=>Boolean(portalClassRosterReader&&intradayIds.has(String(classId)));
  const classRoster=portalClassRosterReader?createIntradayClassRoster({pool,portalRoster:portalClassRosterReader,logger}):null;
  const deliveryMonitor=startDeliveryMonitor({pool,classPolicy,portalAssignmentReader,classRoster,logger});
  const rosterActivity=new Map();
  const refreshClassRoster=(classId,options={})=>{
    const id=String(classId);
    if(!intradayEnabled(id)&&!options.deliveryLive)return Promise.resolve(null);
    if(!options.background)rosterActivity.set(id,Date.now());
    return classRoster(id,options);
  };
  const verifyAssignmentRoster=async (classId,options)=>{
    const observed=await portalClassRosterReader(classId,options);
    await refreshClassRoster(classId,{observed,background:options.background});
    return observed;
  };
  const assignmentRoster=createLearningAssignmentRoster({pool,portalRoster:verifyAssignmentRoster,
    portalSchedule:portalAssignmentReader,enabled:intradayEnabled,logger,
    validateSource:async(db,id,source)=>{
      const current=await readIntradayRoster(db,id);
      return Boolean(current?.fresh&&current.revision===source.revision);
    }});
  const automaticRosterIds=configuredIds(process.env.LEARNING_PORTAL_AUTO_ROSTER_CLASS_IDS||'');
  if(portalClassRosterReader&&intradayIds.size){
    let updating=false;
    const updateRosters=async()=>{
      if(updating)return;
      updating=true;
      try{
        const gate=classPolicy?.deliveryCheck(),recent=[],cutoff=Date.now()-5400000;
        for(const [id,openedAt] of rosterActivity)if(openedAt>=cutoff)recent.push(id);else rosterActivity.delete(id);
        const watching=await classIdsForRosterRefresh(pool,[...intradayIds],recent);
        for(const id of watching){
          try{
            await gate?.(id);
            await refreshClassRoster(id,{background:true});
            const autoMode=process.env.LEARNING_PORTAL_AUTO_ROSTER_MODE||'';
            if(automaticRosterIds.has(id))await assignmentRoster.reconcileAutomatic(id,autoMode);
          }catch(error){
            try{logger?.warn?.(JSON.stringify({type:'progress_log_operation',operation:'class_roster_refresh',
              classId:id,status:'failed',error:error.code||'ROSTER_REFRESH_FAILED'}));}catch{}
          }
        }
      }catch(error){
        try{logger?.warn?.(JSON.stringify({type:'progress_log_operation',operation:'class_roster_watch',
          status:'failed',error:error.code||'ROSTER_WATCH_FAILED'}));}catch{}
      }finally{updating=false;}
    };
    setInterval(updateRosters,120000).unref();
  }
  const checkedDelivery=()=>{
    const rule=classPolicy?.deliveryCheck({fresh:true});
    return async id=>{
      const sources=deliveryRosterSource(id,await rule?.(id));
      const fresh=await refreshClassRoster(id,{fresh:true,deliveryLive:Boolean(sources)});
      return sources ? {sources,revision:fresh.revision,verifySession:fresh.verifySession} : null;
    };
  };
  const service = createLearningService({ resultsForClass,
    pool,refreshClassRoster, erpScheduleReader: monitoredReader, portalAssignmentReader, portalFirstForClass, portalWindowForClass, testSourceReader, testResultReader,
    checkpointAnalyticsClassIds, draftAnalyticsClassIds, logger,
    portalTestReader:portalTestReader||createLearningPortalTestReader({pool}),
    journeyJitOff:process.env.LEARNING_JOURNEY_JIT_OFF!=='false',
    publicWindowSnapshot:Boolean(portalAssignmentReader&&(portalWindowIds.size||portalWindowCourses.size))
      && process.env.LEARNING_PUBLIC_WINDOW_SNAPSHOT_DISABLED!=='1',
    publicDefinitionCacheBytes:process.env.LEARNING_PUBLIC_DEFINITION_CACHE==='false'?0:undefined,
    journeyCommentsEnabled,commentPortalSessionForClass,progressLinkCipher:journeyCommentsEnabled?
      createProgressLinkCipher({keys:progressLinkKeys,activeVersion:progressLinkKeyVersion}):null });
  if(warmClasses.length&&process.env.LEARNING_PUBLIC_DEFINITION_CACHE!=='false'){
    let warming=false;
    const warm=async()=>{
      if(warming)return;
      warming=true;
      try{
        const result=await service.warmPublicDefinitions(warmClasses);
        if(result?.candidates)logger?.info?.(JSON.stringify({type:'progress_log_read',operation:'definition_warmup',
          status:result.failed?'partial':'ok',...result,serverOccurredAt:new Date().toISOString()}));
      }
      catch{try{logger?.info?.(JSON.stringify({type:'progress_log_read',operation:'definition_warmup',status:'failed',serverOccurredAt:new Date().toISOString()}));}catch{}}
      finally{warming=false;}
    };
    setInterval(warm,60000+Math.floor(Math.random()*10000)).unref();
  }
  const drafts=createLearningFormDraftService({pool,erpScheduleReader:monitoredReader,portalAssignmentReader,
    portalFirstForClass,portalWindowForClass,sharedRevisionCatalog,sharedEditingEnabled});
  const management=createLearningAssignmentManagement({pool});
  const formLibrary=createLearningFormLibrary({pool,drafts,sharedRevisionCatalog,sharedEditingEnabled});
  const peerLibrary=createLearningPeerLibrary({pool});
  const liveUpdates=createLearningLiveUpdates({pool,service,revalidate:refreshReviewer,assignmentRead,enabled:realtimeEnabled,streamEnabled:realtimeStreamEnabled,classIds:realtimeClassIds,checkpointAnalyticsClassIds,draftAnalyticsClassIds,logger});
  router.liveUpdates=liveUpdates;
  const coarseLimiter = rateLimit({
    windowMs: 60_000,
    limit: 12_000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: req => ipKeyGenerator(req.ip),
    message: { ok: false, error: 'RATE_LIMITED', message: 'Hệ thống đang nhận quá nhiều yêu cầu; vui lòng thử lại.' }
  });
  const startLimiter = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: req => {
      const publicToken = String(req.body?.publicToken || 'unknown');
      const studentRef = String(req.body?.studentRef || 'unknown');
      return `start:${publicToken}:${studentRef}`;
    },
    message: { ok: false, error: 'RATE_LIMITED', message: 'Bạn đã mở phiếu quá nhiều lần; hãy chờ một phút.' }
  });
  const draftLimiter = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: attemptRateKey,
    message: { ok: false, error: 'RATE_LIMITED', message: 'Draft đang được gửi quá thường xuyên; nội dung vẫn còn trên màn hình.' }
  });
  const submitLimiter = rateLimit({
    windowMs: 60_000,
    limit: 6,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: attemptRateKey,
    message: { ok: false, error: 'RATE_LIMITED', message: 'Phiếu đang được nộp lại quá nhiều lần; hãy chờ một chút.' }
  });
  // Đọc biên nhận sau lỗi không được tiêu hao quyền gửi lại bài.
  const resultLimiter = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: attemptRateKey,
    message: { ok: false, error: 'RATE_LIMITED', message: 'Kết quả đang được kiểm tra quá thường xuyên; hãy chờ một chút.' }
  });
  // Mỗi phần có quota riêng, để phiếu nhiều phần vẫn nộp cuối được.
  const checkpointLimiter = rateLimit({
    windowMs: 60_000,
    limit: 6,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: req => `${attemptRateKey(req)}:checkpoint:${String(req.body?.blockId || 'invalid')}`,
    message: { ok: false, error: 'RATE_LIMITED', message: 'Phần này đang được nộp lại quá nhiều lần; hãy chờ một chút.' }
  });
  const journeyLimiter = rateLimit({
    windowMs: 60_000,
    limit: req=>(req.body?.accessToken||req.body?.studentRef)?90:600,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: req => {
      const scope = req.body?.accessToken || (req.body?.publicToken && req.body?.studentRef
        ? `${req.body.publicToken}:${req.body.studentRef}` : '');
      if (!scope) return `journey-ip:${req.path}:${ipKeyGenerator(req.ip)}`;
      return `journey:${req.path}:${createHash('sha256').update(scope, 'utf8').digest('hex')}`;
    },
    message: { ok: false, error: 'RATE_LIMITED', message: 'Link đang được mở quá nhiều lần; hãy chờ một phút.' }
  });

  const frontendRelease=createFrontendReleaseReader({storage:{
    read:async()=>(await pool.query('SELECT version FROM learning.frontend_release_state WHERE id=true')).rows[0],
    write:async({version})=>pool.query(`INSERT INTO learning.frontend_release_state(id,version) VALUES(true,$1)
      ON CONFLICT(id) DO UPDATE SET version=EXCLUDED.version,verified_at=now()`,[version])
  }});
  // Public, tiny release pointer; only promote after every immutable asset is available.
  router.get('/frontend-release',asyncRoute(async(req,res)=>{
    const timing=learningReadTiming('frontend_release',req,res);
    res.set('Cache-Control','no-store');
    try{
      const release=frontendRelease();
      if(!/^[a-f0-9]{16}$/.test(release.version))throw Error('Invalid release');
      if(timing)timing.releaseVersion=release.version;
      return res.json({ok:true,version:release.version});
    }catch{return res.status(503).json({ok:false,error:'FRONTEND_RELEASE_UNAVAILABLE'});}
  }));
  router.use(coarseLimiter);

  if (demoSourceSecret) router.post('/assignments/demo-source', asyncRoute(async (req, res) => {
    const supplied = Buffer.from(String(req.get('x-learning-demo-source') || ''));
    const expected = Buffer.from(demoSourceSecret);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND' });
    }
    const inboundTrace=String(req.get('x-progress-preview-id')||'');
    const traceId=uuidSchema.safeParse(inboundTrace).success?inboundTrace:randomUUID();
    const started=performance.now();
    let sourceKind='assignment',sourceId=null,revision=null;
    res.on('finish',()=>{
      try{logger?.info?.(JSON.stringify({type:'progress_log_preview_source',traceId,sourceKind,sourceId,revision,
        status:res.statusCode,durationMs:Math.round(performance.now()-started)}));}catch{/* Chỉ ghi tín hiệu vận hành. */}
    });
    if(req.body?.grant) {
      const grant=verifyLearningDemoGrant(req.body.grant,demoSourceSecret);
      sourceKind=grant?.kind||'invalid';sourceId=grant?.entryId||grant?.draftId||null;revision=grant?.revision??null;
      if(!grant||!['draft','library'].includes(grant.kind)) return res.status(403).json({ok:false,error:'DRAFT_PREVIEW_DENIED'});
      res.set('Cache-Control','no-store');return res.json({ok:true,source:grant.kind==='library'?await formLibrary.demoSource({grant}):await drafts.demoSource({grant})});
    }
    const input = parseOrReply(publicAssignmentSchema, req.body, res, 'INVALID_ASSIGNMENT_TOKEN');
    if (!input) return;
    const source = await pool.query(fetchLearningDemoSourceSql, [input.publicToken]);
    if (source.rowCount !== 1) {
      return res.status(404).json({ ok: false, error: 'ASSIGNMENT_NOT_AVAILABLE' });
    }
    const row = source.rows[0];
    sourceId=row.source_assignment_id;
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, source: {
      sourceAssignmentId: row.source_assignment_id,
      className: row.class_name,
      courseCode: row.course_code,
      sessionNumber: Number(row.session_number),
      title: row.title,
      answerReleaseOverride: row.answer_release_override,
      blockReleases: row.block_releases,
      definitionHash: row.definition_hash,
      definition: row.public_definition,
      gradingKey: row.private_definition
    } });
  }));

  router.post('/assignments/open', asyncRoute(async (req, res) => {
    const input = parseOrReply(publicAssignmentSchema.extend({verifyPortalSchedule:z.boolean().optional()}), req.body, res, 'INVALID_ASSIGNMENT_TOKEN');
    if (!input) return;
    const assignment = await service.getPublicAssignment(input.publicToken,learningReadTiming('assignment_open',req,res),
      {verifyPortalSchedule:input.verifyPortalSchedule===true});
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, assignment });
  }));

  function compactRead(req,res,next){
    res.set('Cache-Control','no-store');
    if(process.env.LEARNING_COMPACT_READS_DISABLED==='1')return res.status(404).json({ok:false,error:'USE_FULL_READ'});
    return next();
  }
  router.post('/assignments/status',compactRead,asyncRoute(async(req,res)=>{
    const input=parseOrReply(publicAssignmentSchema.extend({
      verifyPortalSchedule:z.boolean().optional(),studentRef:uuidSchema.optional()
    }),req.body,res,'INVALID_ASSIGNMENT_TOKEN');
    if(!input)return;
    const assignment=await service.getPublicAssignment(input.publicToken,learningReadTiming('assignment_status',req,res),{
      statusOnly:true,studentRef:input.studentRef,verifyPortalSchedule:input.verifyPortalSchedule===true
    });
    return res.json({ok:true,assignment});
  }));
  router.post('/student/submission-status',compactRead,journeyLimiter,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({publicToken:uuidSchema,studentRef:uuidSchema,identityConfirmed:z.literal(true),
      sessionNumber:z.number().int().min(1).max(100)}).strict(),req.body,res,'INVALID_SESSION_DETAIL');
    if(!input)return;
    const status=await service.getSubmissionStatus(input,learningReadTiming('submission_status',req,res));
    return res.json({ok:true,status});
  }));

  router.post('/student/journey-context', journeyLimiter, asyncRoute(async (req, res) => {
    const input = parseOrReply(publicAssignmentSchema, req.body, res, 'INVALID_ASSIGNMENT_TOKEN');
    if (!input) return;
    const assignment = await service.getLearningJourneyContext(input.publicToken);
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, assignment });
  }));

  router.post('/attempts/start', startLimiter, asyncRoute(async (req, res) => {
    const input = parseOrReply(startAttemptSchema, req.body, res, 'INVALID_ATTEMPT_START');
    if (!input) return;
    const attempt = await service.startAttempt(input,learningReadTiming('attempt_start',req,res));
    res.set('Cache-Control', 'no-store');
    return res.status(201).json({ ok: true, attempt });
  }));
  router.post('/attempts/resume',journeyLimiter,asyncRoute(async(req,res)=>{
    const input=parseOrReply(startAttemptSchema,req.body,res,'INVALID_ATTEMPT_START');if(!input)return;
    const timing=learningReadTiming('attempt_resume',req,res);
    res.set('Cache-Control','no-store');return res.json({ok:true,attempt:await service.startAttempt({...input,resumeOnly:true},timing)});
  }));

  registerDraftDisplayTimings({router,pool,authenticate,assignmentRead,displayTimingClassIds,logger});

  router.patch('/attempts/draft', observeResponseWrite('draft_save',learningReadTiming), draftLimiter, asyncRoute(async (req, res) => {
    const input = parseResponseWrite(draftSchema, req.body, res, 'INVALID_DRAFT');
    if (!input) return;
    const {telemetry,...draft} = await service.saveDraft({...input,includeTelemetry:!!logger?.info,displayTimingClassIds},learningReadTiming('draft_save',req,res));
    if(telemetry)res.on('finish',()=>{
      try {logger.info(JSON.stringify({type:'progress_log_draft_ack',schemaVersion:1,status:res.statusCode,
        ...telemetry,draftRevision:draft.revision,serverOccurredAt:new Date().toISOString()}));}
      catch { /* Giữ ACK đã lưu nếu nơi ghi log tạm lỗi. */ }
    });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, draft });
  }));

  router.post('/attempts/submit', observeResponseWrite('submit_final',learningReadTiming), submitLimiter, asyncRoute(async (req, res) => {
    const input = parseResponseWrite(submitSchema, req.body, res, 'INVALID_SUBMISSION');
    if (!input) return;
    const timing=learningReadTiming('submit_final',req,res);
    const submission = await service.submit(input,timing);
    if(timing)timing.replayed=Boolean(submission.replayed);
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, ...submission });
  }));

  router.post('/attempts/checkpoints/submit', observeResponseWrite('submit_part',learningReadTiming), checkpointLimiter, asyncRoute(async (req, res) => {
    const input = parseResponseWrite(checkpointSubmitSchema, req.body, res, 'INVALID_CHECKPOINT_SUBMISSION');
    if (!input) return;
    const timing=learningReadTiming('submit_part',req,res);
    const checkpointSubmission = await service.submitCheckpoint(input,timing);
    if(timing)timing.replayed=Boolean(checkpointSubmission.replayed);
    if(logger?.info)res.on('finish',()=>{
      try {logger.info(JSON.stringify({type:'progress_log_checkpoint_ack',schemaVersion:1,status:res.statusCode,
        checkpointSubmissionId:checkpointSubmission.checkpointSubmissionId,blockId:checkpointSubmission.blockId,
        replayed:checkpointSubmission.replayed,serverOccurredAt:new Date().toISOString()}));}
      catch { /* Giữ biên nhận nếu nơi ghi log tạm lỗi. */ }
    });
    res.set('Cache-Control', 'no-store');
    return res.status(201).json({ ok: true, checkpointSubmission });
  }));

  router.post('/attempts/result', resultLimiter, asyncRoute(async (req, res) => {
    const input = parseOrReply(resultSchema, req.body, res, 'INVALID_RESULT_REQUEST');
    if (!input) return;
    const result = await service.getResult(input);
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, ...result });
  }));

  registerStudentPortalRoutes(router,{pool,service,testResultReader,limiter:journeyLimiter});
  registerTeacherWritingResultRoutes(router,{authenticate,service,testResultReader,classRead});
  const ms=z.number().int().min(0).max(86400000);
  const randomKey=z.string().regex(/^[a-f0-9]{24}$/u);
  const revisionNumber=z.string().regex(/^\d{1,18}$/u);
  const screenTiming=z.object({
    role:z.enum(['student','teacher']),
    source:z.enum(['direct','journey','restore','login','background','resume','retry','navigation','reload']),
    screen:z.enum(['picker','worksheet','journey','session','classes','dashboard','overview','statistics','editor','calendar','comments','status','save_ack','part_ack','final_ack']),
    version:z.string().regex(/^[0-9a-f]{16}$/u),
    correlation:uuidSchema.optional(),elapsedMs:z.number().int().min(0).max(86400000),
    requests:z.number().int().min(0).max(10000),bytes:z.number().int().min(0).max(1000000000),
    retries:z.number().int().min(0).max(100),outcome:z.enum(['ready','failed','cancelled','timeout']),
    status:z.number().int().min(0).max(599).optional()
  }).strict();
  const screenWithSteps=screenTiming.extend({
    action:randomKey,entry:z.enum(['direct','reload','journey','teacher']),sentAfterMs:ms,
    hiddenStart:z.boolean(),hiddenEnd:z.boolean(),paint:z.enum(['frame','unavailable']),
    interactiveMs:ms.optional(),frameMs:ms.optional(),applyMs:ms.optional(),sessionWaitMs:ms.optional(),
    controllerMs:ms.optional(),documentMs:ms.optional(),assets:z.number().int().min(0).max(10000).optional(),
    transferred:z.number().int().min(0).max(1000000000).optional(),cached:z.number().int().min(0).max(10000).optional(),
    mode:z.enum(['live','poll']).optional(),revision:revisionNumber.optional(),
    reason:z.enum(['pagehide','deadline','abort','offline','hidden','http','failure',
      'class_change','superseded','signed_out']).optional()
  }).strict();
  const requestStep=z.object({
    kind:z.literal('request'),action:randomKey,sequence:z.number().int().min(1).max(999),key:randomKey,
    waitMs:ms,sentAfterMs:ms,stage:z.enum(['start','headers','body','parsed']),hidden:z.boolean(),
    status:z.number().int().min(0).max(599).optional(),correlation:uuidSchema.optional(),
    network:z.enum(['unavailable','observed']),problem:z.enum(['timeout','offline','abort','invalid','failed']).optional(),
    endMs:ms.optional(),headerMs:ms.optional(),bodyMs:ms.optional(),parseMs:ms.optional(),apiMs:ms.optional(),
    preRequestMs:ms.optional(),dnsMs:ms.optional(),connectMs:ms.optional(),ttfbMs:ms.optional(),downloadMs:ms.optional()
  }).strict();
  const timingLimiter=rateLimit({windowMs:60000,limit:2400,standardHeaders:false,legacyHeaders:false});
  // No cookies are needed. Accept only bounded, typed measurements, never a URL, name or free-form error.
  router.post('/screen-timings',timingLimiter,express.text({type:'text/plain',limit:'6kb'}),(req,res)=>{
    res.set('Cache-Control','no-store');
    if(req.get('origin')!=='https://tranhoangduc90.github.io')return res.status(403).end();
    let input;
    try{input=JSON.parse(req.body);}catch{return res.status(400).end();}
    const parsed=z.array(z.union([requestStep,screenWithSteps,screenTiming])).min(1).max(12).safeParse(input);
    if(!parsed.success)return res.status(400).end();
    try{
      const device=screenDevice(req);
      for(const event of parsed.data)logger?.info?.(JSON.stringify({type:event.kind==='request'?'progress_log_request':'progress_log_screen',
        schemaVersion:event.action?2:1,...event,device,serverOccurredAt:new Date().toISOString()}));
    }catch{/* Optional measurements cannot block a lesson. */}
    return res.status(204).end();
  });
  function learningReadTiming(operation,req,res) {
    if (!logger?.info) return undefined;
    if(res.locals.progressLogTiming)return res.locals.progressLogTiming;
    const timing=res.locals.progressLogTiming={};
    const correlation=res.locals.responseWriteId || res.locals.portalContext.correlation;
    const started=performance.now();
    const json=res.json.bind(res);
    res.json=body=>{
      if(operation==='course_journey'||operation==='course_overview'||operation==='portal_calendar'){
        try{
          const view=body?.journey||body?.overview||body;
          if(view?.classId!=null)timing.classId=String(view.classId);
          Object.assign(timing,calendarCounts(view?.portalSchedule));
        }catch{/* Không ảnh hưởng phản hồi khi thiếu dữ liệu đo. */}
      }
      if(typeof body?.error==='string'&&/^[A-Z][A-Z_0-9]{1,63}$/u.test(body.error))timing.error=body.error;
      if (req.get('origin')==='https://tranhoangduc90.github.io') {
        res.vary('Origin');
        res.set('Timing-Allow-Origin','https://tranhoangduc90.github.io');
        const protocol=res.locals.portalContext.clientRequest?', progress_metrics_v2':'';
        res.set('Server-Timing',`progress_log;dur=${Math.round(performance.now()-started)}, progress_request;desc="${correlation}"${protocol}`);
        res.append('Access-Control-Expose-Headers','Server-Timing');
      }
      return json(body);
    };
    const record=cancelled=>{
      try {
        logger.info(JSON.stringify({type:'progress_log_read',operation,...res.locals.portalContext,correlation,status:cancelled?0:res.statusCode,
          cancelled,responseBytes:Number(res.get('Content-Length'))||0,method:req.method,
          durationMs:Math.round(performance.now()-started),...timing,serverOccurredAt:new Date().toISOString()}));
      } catch { /* Telemetry is independent of the response. */ }
    };
    res.once('finish',()=>record(false));
    res.once('close',()=>{if(!res.writableFinished)record(true);});
    return timing;
  }
  router.post('/student/course-journey', journeyLimiter, asyncRoute(async (req, res) => {
    const input = parseOrReply(studentJourneySchema, req.body, res, 'INVALID_PROGRESS_LINK');
    if (!input) return;
    const journey = await service.getStudentCourseJourney({...input,versioned:true},learningReadTiming('course_journey',req,res));
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, journey });
  }));
  router.post('/student/course-status',compactRead,journeyLimiter,asyncRoute(async(req,res)=>{
    const dig=z.string().regex(/^[0-9a-f]{64}$/u);
    const {version,dataVersion,skillsVersion,commentsVersion,...identity}=req.body||{};
    const known=parseOrReply(z.object({version:dig,dataVersion:dig.optional(),commentsVersion:dig.optional(),
      skillsVersion:dig.optional()}),{version,dataVersion,skillsVersion,commentsVersion},res,'INVALID_JOURNEY_VERSION');
    if(!known)return;
    const input=parseOrReply(studentJourneySchema,identity,res,'INVALID_PROGRESS_LINK');
    if(!input)return;
    const timing=learningReadTiming('course_status',req,res);
    const journey=await service.getStudentCourseJourney({...input,versioned:true,includeSkills:input.includeSkills!==false,
      knownSkills:skillsVersion},timing);
    if(known.version===journey.version){
      if(timing)timing.changes='none';
      return res.json({ok:true,unchanged:true,version:journey.version});
    }
    if(dataVersion===journey.dataVersion&&skillsVersion&&skillsVersion===journey.skillsVersion&&commentsVersion!==journey.commentsVersion){
      if(timing)timing.changes='comments';
      return res.json({ok:true,version:journey.version,commentsVersion:journey.commentsVersion,
        studentRef:journey.student.studentRef,classId:journey.class.classId,
        comments:journey.sessions.map(row=>row.sessionComment).filter(Boolean)});
    }
    if(timing)timing.changes=journey.skillForms?'journey_and_skills':'journey';
    return res.json({ok:true,journey});
  }));
  router.post('/student/course-calendar', journeyLimiter, asyncRoute(async (req,res)=>{
    const input=parseOrReply(studentJourneySchema,req.body,res,'INVALID_PROGRESS_LINK');
    if(!input)return;
    res.set('Cache-Control','no-store');
    return res.json({ok:true,...await service.getStudentPortalCalendar(input,learningReadTiming('portal_calendar',req,res))});
  }));

  router.post('/student/course-session-detail', journeyLimiter, asyncRoute(async (req, res) => {
    const input = parseOrReply(studentSessionDetailSchema, req.body, res, 'INVALID_SESSION_DETAIL');
    if (!input) return;
    const detail = await service.getStudentCourseSessionDetail(input,learningReadTiming('course_session_detail',req,res));
    res.set('Cache-Control', 'no-store');
    return res.json({ok:true, detail});
  }));
  router.post('/student/session-comments',journeyLimiter,asyncRoute(async(req,res)=>{
    res.set('Cache-Control','no-store');
    if(!journeyCommentsEnabled) return res.status(503).json({ok:false,error:'JOURNEY_COMMENTS_UNAVAILABLE',message:'Nhận xét theo buổi chưa được bật.'});
    const input=parseOrReply(studentCommentsSchema,req.body,res,'INVALID_COMMENT_IDENTITY');if(!input)return;
    learningReadTiming('session_comments',req,res);
    return res.json({ok:true,...await service.getStudentSessionComments(input)});
  }));
  const featureReady=(_req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(!journeyCommentsEnabled) return res.status(503).json({ok:false,error:'JOURNEY_COMMENTS_UNAVAILABLE',message:'Hành trình riêng và nhận xét đang được cập nhật.'});
    next();
  };
  router.put('/teacher/session-comments',authenticate,featureReady,asyncRoute(async(req,res)=>{
    const input=parseOrReply(commentWriteSchema,req.body,res,'INVALID_SESSION_COMMENT');if(!input)return;
    return res.json({ok:true,comment:await service.saveSessionComment({...input,reviewer:req.reviewer})});
  }));
  function commentReceipt(input) {
    const {classId,studentRef,sessionNumber,assignmentId,portalSessionId,operationId}=input;
    return {classId,studentRef,sessionNumber,assignmentId,portalSessionId,operationId};
  }
  const checkCommentOperations=process.env.LEARNING_COMMENT_RECONCILIATION!=='0';
  router.post('/teacher/session-comments/operation-status',authenticate,featureReady,asyncRoute(async(req,res)=>{
    if(!checkCommentOperations) return res.status(503).json({ok:false,error:'COMMENT_CHECK_PAUSED',message:'Tạm dừng đối chiếu nhận xét.'});
    const input=parseOrReply(commentCheckSchema,req.body,res,'INVALID_COMMENT_TARGET');if(!input)return;
    const checked=await service.checkSessionCommentOperation({...input,reviewer:req.reviewer});
    res.locals.portalContext.commentResult=checked.operationStatus;
    return res.json({ok:true,...checked});
  }));
  router.get('/teacher/session-comments/editor',authenticate,featureReady,asyncRoute(async(req,res)=>{
    const input=parseOrReply(commentHistorySchema,req.query,res,'INVALID_COMMENT_TARGET');if(!input)return;
    return res.json({ok:true,checkCommentOperations,...await service.getSessionCommentEditor({...input,reviewer:req.reviewer})});
  }));
  router.put('/teacher/session-comments/draft',authenticate,featureReady,asyncRoute(async(req,res)=>{
    const input=parseOrReply(commentDraftSchema,req.body,res,'INVALID_SESSION_COMMENT');if(!input)return;
    return res.json({ok:true,...commentReceipt(input),draft:await service.saveSessionCommentDraft({...input,reviewer:req.reviewer})});
  }));
  router.post('/teacher/session-comments/send',authenticate,featureReady,asyncRoute(async(req,res)=>{
    const input=parseOrReply(commentDraftSchema,req.body,res,'INVALID_SESSION_COMMENT');if(!input)return;
    return res.json({ok:true,...commentReceipt(input),comment:await service.sendSessionComment({...input,reviewer:req.reviewer})});
  }));
  router.post('/teacher/session-comments/delete',authenticate,featureReady,asyncRoute(async(req,res)=>{
    const input=parseOrReply(commentHideSchema,req.body,res,'INVALID_SESSION_COMMENT');if(!input)return;
    return res.json({ok:true,...commentReceipt(input),comment:await service.deleteSessionComment({...input,reviewer:req.reviewer})});
  }));
  router.post('/teacher/session-comments/hide',authenticate,featureReady,asyncRoute(async(req,res)=>{
    const input=parseOrReply(commentHideSchema,req.body,res,'INVALID_SESSION_COMMENT');if(!input)return;
    return res.json({ok:true,comment:await service.hideSessionComment({...input,reviewer:req.reviewer})});
  }));
  router.get('/teacher/session-comments/previous',authenticate,featureReady,asyncRoute(async(req,res)=>{
    const input=parseOrReply(commentHistorySchema,req.query,res,'INVALID_COMMENT_TARGET');if(!input)return;
    res.set('Cache-Control','no-store');
    return res.json({ok:true,previous:await service.getPreviousSessionComments({...input,reviewer:req.reviewer})});
  }));
  router.get('/teacher/session-comments/history',authenticate,featureReady,asyncRoute(async(req,res)=>{
    const input=parseOrReply(commentHistorySchema,req.query,res,'INVALID_COMMENT_TARGET');if(!input)return;
    return res.json({ok:true,history:await service.getSessionCommentHistory({...input,reviewer:req.reviewer})});
  }));
  for(const [action,method] of [['resolve','resolveStudentProgressLink'],['rotate','rotateStudentProgressLink'],['revoke','revokeStudentProgressLink']]) {
    router.post('/teacher/student-progress-links/'+action,authenticate,featureReady,asyncRoute(async(req,res)=>{
      const input=parseOrReply(action==='resolve'?progressResolveSchema:progressChangeSchema,req.body,res,'INVALID_PROGRESS_LINK_REQUEST');if(!input)return;
      return res.json({ok:true,link:await service[method]({...input,reviewer:req.reviewer})});
    }));
  }

  const liveForClass=classId=>realtimeEnabled&&(!realtimeClassIds||realtimeClassIds.includes(String(classId)));
  router.get('/teacher/options', authenticate, asyncRoute(async (req, res) => {
    const entry=req.query.view==='entry'&&req.query.includeOrigins!=='1';
    const timing=learningReadTiming(entry?'teacher_entry':req.query.view==='class-status'?'teacher_labels':'teacher_options',req,res);
    const options = classPolicy?await classPolicy.options(req.reviewer,service.listTeacherOptions,{entry})
      :await service.listTeacherOptions(req.reviewer);
    if(timing)timing.directoryStatus=options.assignmentClassStatus;
    res.set('Cache-Control', 'no-store');
    if(req.query.view==='class-status')return res.json({ok:true,reviewer:req.reviewer,
      assignmentClassStatus:options.assignmentClassStatus,
      classes:options.classes.map(({class_id,class_status,class_started_at})=>({class_id,class_status,class_started_at}))});
    return res.json({ ok: true, reviewer: req.reviewer, ...options,
      assignments:(req.query.includeOrigins==='1'?await withAssignmentOrigins(pool,options.assignments):options.assignments).map(assignment=>({...assignment,live_updates_enabled:liveForClass(assignment.class_id),
        draft_analytics_enabled:draftAnalyticsClassIds.includes(String(assignment.class_id))})),
      capabilities:{courseAnalytics:process.env.LEARNING_COURSE_ANALYTICS_DISABLED!=='1',rosterUpdateClasses:[...intradayIds].filter(intradayEnabled),liveUpdates:realtimeEnabled,questionResponses:true,submittedPartAnalytics:checkpointAnalyticsClassIds.length>0,draftAnalytics:draftAnalyticsClassIds.length>0} });
  }));

  router.get('/teacher/assignments/:assignmentId/live-updates',authenticate,asyncRoute(async(req,res)=>{
    const requestAtMs = Date.now();
    const timing=learningReadTiming('live_updates',req,res);
    const path=parseOrReply(z.object({assignmentId:uuidSchema}).strict(),req.params,res,'INVALID_ASSIGNMENT');if(!path)return;
    const input=parseOrReply(z.object({after:z.string().regex(/^\d{1,18}$/).default('0'),force:z.enum(['0','1']).default('0'),
      view:z.enum(['full','overview','roster']).default('full'),submittedParts:z.literal('1').optional(),draftAnalytics:z.literal('1').optional()}).strict(),req.query,res,'INVALID_LIVE_REVISION');if(!input)return;
    res.set('Cache-Control','no-store');
    const update=await liveUpdates.read({...path,reviewer:req.reviewer,after:input.after,force:input.force==='1',
      view:input.view,submittedParts:input.submittedParts==='1',draftAnalytics:input.draftAnalytics==='1',displayTimingClassIds});
    if(timing&&update.dashboard){
      timing.boardTrace=createHash('sha256').update(path.assignmentId.toLowerCase()).digest('hex').slice(0,16);
      timing.boardRevision=update.revision;
      timing.classId=update.dashboard.classId;
    }
    if(update.analytics?.parts)res.locals.submittedPartRead={assignmentId:path.assignmentId,
      analyticsRevision:update.revision,analyticsAfter:input.after,analyticsSubmitted:update.analytics.submittedCount,
      ...(update.analytics.draftAnalytics?{analyticsDrafts:true,analyticsDraftAnswers:update.analytics.items.reduce((total,item)=>total+item.counts.draftAnswered,0)}:{})};
    const {displayTimingEnabled,...payload} = update;
    const displayTiming = displayTimingEnabled && payload.analytics
      ? draftDisplayReadTiming(logger,{assignmentId:path.assignmentId,revision:payload.revision,screen:'overview',requestAtMs}) : undefined;
    return res.json({ok:true,update:{...payload,...(displayTiming ? {displayTiming} : {})}});
  }));
  router.get('/teacher/assignments/:assignmentId/events',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({assignmentId:uuidSchema}).strict(),req.params,res,'INVALID_ASSIGNMENT');if(!path)return;
    const query=parseOrReply(z.object({}).strict(),req.query,res,'INVALID_STREAM_QUERY');if(!query)return;
    await liveUpdates.subscribe(req,res,path);
  }));

  router.get('/teacher/question-library', authenticate, asyncRoute(async (_req, res) => {
    const items = await service.listQuestionLibrary();
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, items });
  }));

  router.post('/teacher/reflection-forms/publish', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(publishReflectionSchema, req.body, res, 'INVALID_REFLECTION_FORM');
    if (!input) return;
    const published = await service.publishReflectionForm({ ...input, reviewer: req.reviewer });
    res.set('Cache-Control', 'no-store');
    return res.status(201).json({ ok: true, published });
  }));

  router.post('/teacher/quiz-forms/publish', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(publishQuizSchema, req.body, res, 'INVALID_QUIZ_FORM');
    if (!input) return;
    const published = await service.publishQuizForm({ ...input, reviewer: req.reviewer });
    res.set('Cache-Control', 'no-store');
    return res.status(201).json({ ok: true, published });
  }));

  router.get('/teacher/journey-plan', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(journeyContextQuerySchema, req.query, res, 'INVALID_JOURNEY_PLAN_QUERY');
    if (!input) return;
    const plan = await service.getTeacherJourneyPlan({
      assignmentId: input.assignment, classId:input.classId, reviewer: await journeyRead(req.reviewer,input)
    });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, plan });
  }));
  router.get('/teacher/course-calendar',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({classId:z.string().regex(/^[1-9]\d{0,17}$/u)}).strict(),req.query,res,'INVALID_CLASS');
    if(!input)return;
    res.set('Cache-Control','no-store');
    return res.json({ok:true,...await service.getTeacherPortalCalendar({...input,reviewer:await classRead(req.reviewer,input.classId)},
      learningReadTiming('portal_calendar',req,res))});
  }));

  router.get('/teacher/assignment-sessions', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(z.object({ classId: z.string().regex(/^\d{1,18}$/u), source:z.literal('portal').optional(),refresh:z.literal('1').optional() }).strict(),
      req.query, res, 'INVALID_ASSIGNMENT_SESSIONS_QUERY');
    if (!input) return;
    const availability = await service.getTeacherAssignmentSessions({ ...input, reviewer: req.reviewer,
      assertAssignable:classPolicy?.deliveryCheck({fresh:input.refresh==="1"}) });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, availability });
  }));

  router.get('/teacher/erp-schedule', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(journeyContextQuerySchema, req.query, res, 'INVALID_ERP_SCHEDULE_QUERY');
    if (!input) return;
    const schedule = await service.getTeacherErpSchedule({
      assignmentId: input.assignment, classId:input.classId, reviewer: await journeyRead(req.reviewer,input)
    });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, schedule });
  }));

  router.get('/teacher/test-sources', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(journeyContextQuerySchema, req.query, res, 'INVALID_TEST_SOURCES_QUERY');
    if (!input) return;
    const sources = await service.getTeacherTestSources({
      assignmentId: input.assignment, classId:input.classId, reviewer: await journeyRead(req.reviewer,input)
    });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, sources });
  }));

  router.put('/teacher/journey-plan', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(teacherJourneyPlanSchema, req.body, res, 'INVALID_JOURNEY_PLAN');
    if (!input) return;
    const plan = await service.saveTeacherJourneyPlan({ ...input, reviewer: req.reviewer });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, plan });
  }));

  router.get('/teacher/classes/:classId/withdrawn-assignments',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({classId:z.string().regex(/^\d{1,18}$/u)}).strict(),req.params,res,'INVALID_CLASS');if(!input)return;
    res.set('Cache-Control','no-store');return res.json({ok:true,assignments:await management.history({...input,reviewer:await classRead(req.reviewer,input.classId)})});
  }));
  router.get('/teacher/assignments/:assignmentId/management',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({assignmentId:uuidSchema}).strict(),req.params,res,'INVALID_ASSIGNMENT');if(!input)return;
    res.set('Cache-Control','no-store');return res.json({ok:true,management:await management.get({...input,reviewer:await assignmentRead(req.reviewer,input.assignmentId)})});
  }));
  const assignmentRosterParams=z.object({assignmentId:uuidSchema}).strict();
  const assignmentRosterPath='/teacher/assignments/:assignmentId/roster-update';
  router.get(assignmentRosterPath,authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(assignmentRosterParams,req.params,res,'INVALID_ASSIGNMENT');if(!path)return;
    const preview=await assignmentRoster.preview({...path,reviewer:req.reviewer});
    return res.set('Cache-Control','no-store').json({ok:true,preview});
  }));
  router.post(assignmentRosterPath,authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(assignmentRosterParams,req.params,res,'INVALID_ASSIGNMENT');if(!path)return;
    const input=parseOrReply(z.object({operationId:uuidSchema,revision:z.string().regex(/^[a-f0-9]{64}$/u)}).strict(),
      req.body,res,'INVALID_ROSTER_UPDATE');if(!input)return;
    const receipt=await assignmentRoster.apply({...path,...input,reviewer:req.reviewer});
    return res.set('Cache-Control','no-store').json({ok:true,receipt});
  }));
  router.post('/teacher/assignments/:assignmentId/management',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({assignmentId:uuidSchema}).strict(),req.params,res,'INVALID_ASSIGNMENT');if(!path)return;
    const input=parseOrReply(z.object({action:z.enum(['extend','withdraw']),reason:z.string().trim().min(1).max(1000),
      closesAt:z.string().datetime({offset:true}).optional(),expectedRevision:z.number().int().nonnegative(),operationId:uuidSchema}).strict(),req.body,res,'INVALID_MANAGEMENT');if(!input)return;
    res.set('Cache-Control','no-store');return res.json({ok:true,management:await management.change({...path,...input,reviewer:req.reviewer})});
  }));
  router.use('/teacher/peer-library',(_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  const peerLibraryPath=z.object({source:z.string().transform(value=>value.split(':'))
    .pipe(z.tuple([z.enum(['draft','entry']),uuidSchema]))}).strict();
  router.get('/teacher/peer-library',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({courseCode:z.enum(['56','67']).optional(),
      ownerId:z.string().regex(/^[a-f0-9]{32}$/u).optional(),query:z.string().trim().max(120).optional(),
      offset:z.coerce.number().int().min(0).max(100000).optional()}).strict(),req.query,res,'INVALID_PEER_LIBRARY_QUERY');
    if(!input)return;
    res.locals.peerLibrary={courseCode:input.courseCode||'all'};
    return res.json({ok:true,...await peerLibrary.list({...input,reviewer:req.reviewer})});
  }));
  router.get('/teacher/peer-library/:source',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(peerLibraryPath,req.params,res,'INVALID_PEER_LIBRARY_SOURCE');
    if(!path)return;
    const [kind,id]=path.source;
    const entry=await peerLibrary.detail({kind,id,reviewer:req.reviewer});
    res.locals.peerLibrary={courseCode:entry.courseCode};
    return res.json({ok:true,entry});
  }));
  router.post('/teacher/peer-library/:source/copy',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(peerLibraryPath,req.params,res,'INVALID_PEER_LIBRARY_SOURCE');
    const input=path&&parseOrReply(z.object({operationId:uuidSchema,
      expectedVersion:z.string().regex(/^[a-f0-9]{64}$/u),title:z.string().trim().min(1).max(120)
    }).strict(),req.body,res,'INVALID_PEER_LIBRARY_COPY');
    if(!input)return;
    const [kind,id]=path.source;
    const {courseCode,...result}=await peerLibrary.copy({kind,id,...input,reviewer:req.reviewer});
    res.locals.peerLibrary={courseCode,replayed:result.replayed};
    return res.status(result.replayed?200:201).json({ok:true,...result});
  }));
  const exchange=formExchange(pool);
  router.get('/teacher/form-exchange',authenticate,asyncRoute(async(req,res)=>{
    res.set('Cache-Control','no-store').json({ok:true,items:await exchange.list(req.reviewer)});
  }));
  router.get('/teacher/form-ai-review',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({id:uuidSchema,kind:z.enum(['draft','publication'])}).strict(),req.query,res,'INVALID_REVIEW');
    if(!input)return;
    res.set('Cache-Control','no-store').json({ok:true,...await drafts.checkAiReview({...input,reviewer:req.reviewer})});
  }));
  router.post('/teacher/form-exchange',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({id:uuidSchema,sourceId:uuidSchema,revision:z.number().int().positive(),
      hash:z.string().regex(/^[a-f0-9]{64}$/u),recipient:z.string().trim().email().max(254).optional()}).strict(),req.body,res,'INVALID_EXCHANGE');
    if(!input)return;
    res.set('Cache-Control','no-store').json({ok:true,item:await exchange.send(input,req.reviewer)});
  }));
  router.post('/teacher/form-exchange/decision',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({id:uuidSchema,action:z.enum(['view','copied','review','returned']),
      reason:z.string().trim().max(1000).optional()}).strict(),req.body,res,'INVALID_EXCHANGE_DECISION');
    if(!input)return;
    res.set('Cache-Control','no-store').json({ok:true,...await exchange.decide(input,req.reviewer)});
  }));
  router.get('/teacher/form-library',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({scope:z.enum(['personal','izone']).default('personal'),skill:z.enum(['','listening','reading','speaking','writing']).default('')}).strict(),req.query,res,'INVALID_LIBRARY_QUERY');if(!input)return;
    const shared=input.scope==='izone'?await sharedCourseCapabilities(pool,req.reviewer.email):undefined;
    if(shared?.createCourses.length){
      const {rows}=await pool.query(`SELECT DISTINCT c.course_code FROM learning.course_content_authority c
        JOIN mapping.reviewer_account a ON lower(a.email)=lower(c.reviewer_email)
        WHERE c.status='active' AND a.status='active' AND c.course_code=ANY($1::text[])`,[shared.createCourses]);
      shared.configuredReviewCourses=rows.map(row=>row.course_code);
    }
    const canManageShared=await isCatalogAdmin(pool,req.reviewer.email);
    const canBrowsePeerLibrary=input.scope==='izone'&&await peerLibrary.canAccess(req.reviewer);
    res.set('Cache-Control','no-store');return res.json({ok:true,shared,canManageShared,canBrowsePeerLibrary,entries:await formLibrary.list({...input,reviewer:req.reviewer,worksheetHeads:true,canManageShared})});
  }));
  router.get('/teacher/form-library/:id',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_LIBRARY_ID');if(!input)return;
    res.set('Cache-Control','no-store');return res.json({ok:true,entry:await formLibrary.get({...input,reviewer:req.reviewer})});
  }));
  router.post('/teacher/form-catalog/:id/archive',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_CATALOG_ID');if(!path)return;
    const input=parseOrReply(z.object({source:z.enum(['personal','izone']),operationId:uuidSchema,
      expectedRevision:z.number().int().positive().optional(),expectedHash:z.string().regex(/^[a-f0-9]{64}$/u).optional()}).strict(),req.body,res,'INVALID_CATALOG_ARCHIVE');if(!input)return;
    const audit={scope:'izone',sourceKind:'published_library',action:'archive',libraryEntryId:path.id,
      revision:input.expectedRevision,operationId:input.operationId};
    if(input.source==='izone')res.locals.sharedDraft=audit;
    const result=await archiveCatalog({pool,...path,...input,reviewer:req.reviewer,sharedRevisionCatalog});
    Object.assign(audit,{courseCode:result.courseCode,replayed:result.replayed});
    res.set('Cache-Control','no-store');return res.json({ok:true,...result});
  }));
  router.post('/teacher/form-library',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({draftId:uuidSchema,expectedRevision:z.number().int().positive(),expectedHash:z.string().regex(/^[0-9a-f]{64}$/u),
      scope:z.enum(['personal','izone']),operationId:uuidSchema}).strict(),req.body,res,'INVALID_LIBRARY_ENTRY');if(!input)return;
    res.set('Cache-Control','no-store');return res.status(201).json({ok:true,entry:await formLibrary.store({...input,reviewer:req.reviewer})});
  }));
  router.post('/teacher/form-library/:id/copy-to-personal',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_LIBRARY_ID');if(!path)return;
    const input=parseOrReply(z.object({expectedRevision:z.number().int().positive(),expectedHash:z.string().regex(/^[0-9a-f]{64}$/u),
      title:z.string().trim().min(1).max(120),operationId:uuidSchema}).strict(),req.body,res,'INVALID_PERSONAL_COPY');if(!input)return;
    res.locals.sharedDraft={scope:'personal',operationId:input.operationId};
    const draft=await formLibrary.copyToPersonal({...path,...input,reviewer:req.reviewer});
    Object.assign(res.locals.sharedDraft,{draftId:draft.id,revision:draft.revision});
    res.set('Cache-Control','no-store');return res.status(201).json({ok:true,draft});
  }));
  router.post('/teacher/form-library/:id/edit',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_LIBRARY_ID');if(!path)return;
    const input=parseOrReply(z.object({expectedRevision:z.number().int().positive(),expectedHash:z.string().regex(/^[0-9a-f]{64}$/u),
      operationId:uuidSchema}).strict(),req.body,res,'INVALID_SHARED_EDIT');if(!input)return;
    res.locals.sharedDraft={scope:'izone',libraryEntryId:path.id,sourceRevision:input.expectedRevision,operationId:input.operationId};
    const draft=await formLibrary.editShared({...path,...input,reviewer:req.reviewer});
    Object.assign(res.locals.sharedDraft,{draftId:draft.id,revision:draft.revision,courseCode:draft.definition.courseCode});
    res.set('Cache-Control','no-store');return res.status(201).json({ok:true,draft});
  }));
  router.post('/teacher/form-library/:id/copy',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_LIBRARY_ID');if(!path)return;
    const input=parseOrReply(z.object({classId:z.string().regex(/^\d{1,18}$/u),sessionNumber:z.number().int().min(1).max(100),operationId:uuidSchema}).strict(),req.body,res,'INVALID_LIBRARY_COPY');if(!input)return;
    res.set('Cache-Control','no-store');return res.status(201).json({ok:true,draft:await formLibrary.copy({...path,...input,reviewer:req.reviewer})});
  }));
  router.post('/teacher/form-library/:id/preview-grant',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_LIBRARY_ID');if(!path)return;
    if(!demoSourceSecret)return res.status(503).json({ok:false,message:'Chưa cấu hình xem trước.'});
    const entry=await formLibrary.previewInfo({...path,reviewer:req.reviewer});res.set('Cache-Control','no-store');
    return res.json({ok:true,grant:createLearningLibraryDemoGrant({entry,reviewer:req.reviewer,secret:demoSourceSecret})});
  }));
  router.get('/teacher/form-publications',authenticate,asyncRoute(async(req,res)=>{
    res.set('Cache-Control','no-store');return res.json({ok:true,publications:await drafts.listPublications({reviewer:req.reviewer})});
  }));
  router.post('/teacher/form-publications/from-source',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({source:z.enum(['assignment','library']),id:uuidSchema,operationId:uuidSchema}).strict(),req.body,res,'INVALID_PUBLICATION_SOURCE');if(!input)return;
    res.set('Cache-Control','no-store');return res.status(201).json({ok:true,publication:await drafts.publicationFromSource({...input,reviewer:req.reviewer})});
  }));
  router.post('/teacher/form-publications/:id/assign',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_PUBLICATION_ID');if(!path)return;
    const input=parseOrReply(z.object({operationId:uuidSchema,confirmedHash:z.string().regex(/^[a-f0-9]{64}$/u).optional(),origin:z.object({source:z.enum(['draft','library']),id:uuidSchema}).strict().optional(),targets:z.array(z.object({
      classId:z.string().regex(/^\d{1,18}$/u),sessionNumber:z.number().int().min(1).max(100),
      rosterRevision:z.string().regex(/^[a-f0-9]{64}$/u).optional(),
        makeupReason:z.string().trim().min(1).max(300).optional(),
      portalTarget:z.object({id:z.string().regex(/^[1-9]\d{0,17}$/u),startsAt:z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u)}).strict().optional()
    }).strict()).min(1).max(100)}).strict(),req.body,res,'INVALID_DELIVERY');if(!input)return;
    res.locals.sharedDraft={publicationId:path.id,operationId:input.operationId,targetCount:input.targets.length,
      ...(input.origin?.source==='library'?{libraryEntryId:input.origin.id}:{})};
    const delivery=await drafts.assignPublication({...path,...input,reviewer:req.reviewer,assertAssignable:checkedDelivery()});
    Object.assign(res.locals.sharedDraft,{deliveryStatus:delivery.status,deliveryErrors:[...new Set(delivery.results.filter(result=>!result.ok).map(result=>result.error))]});
    res.set('Cache-Control','no-store');return res.json({ok:true,delivery});
  }));
  router.post('/teacher/form-drafts/:id/assign-to-classes',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_DRAFT_ID');if(!path)return;
    const input=parseOrReply(z.object({operationId:uuidSchema,expectedRevision:z.number().int().positive(),
      expectedHash:z.string().regex(/^[a-f0-9]{64}$/u),confirmedAnswers:z.literal(true),confirmedHash:z.string().regex(/^[a-f0-9]{64}$/u).optional(),
      targets:z.array(z.object({classId:z.string().regex(/^\d{1,18}$/u),sessionNumber:z.number().int().min(1).max(100),
        rosterRevision:z.string().regex(/^[a-f0-9]{64}$/u).optional(),
        makeupReason:z.string().trim().min(1).max(300).optional(),
      portalTarget:z.object({id:z.string().regex(/^[1-9]\d{0,17}$/u),startsAt:z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u)}).strict()
      }).strict()).min(1).max(100)}).strict(),req.body,res,'INVALID_CLASS_DRAFT_DELIVERY');if(!input)return;
    const delivery=await drafts.assignOwnedDraft({...path,...input,reviewer:req.reviewer,assertAssignable:checkedDelivery()});
    res.locals.classDraftDelivery={outcome:delivery.status,delivered:delivery.results.filter(result=>result.ok).length,
      rejected:delivery.results.filter(result=>!result.ok).map(result=>result.error)};
    res.set('Cache-Control','no-store');return res.json({ok:true,delivery,sourceRevision:input.expectedRevision,sourceHash:input.expectedHash});
  }));
  router.get('/teacher/form-drafts/types',authenticate,(_req,res)=>res.set('Cache-Control','no-store').json({ok:true,types:AUTHORING_TYPES}));
  for(const action of ['archive','copy-to-personal']) router.post('/teacher/form-drafts/:id/'+action,authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_DRAFT_ID');if(!path)return;
    const input=parseOrReply(z.object({operationId:uuidSchema,expectedRevision:z.number().int().positive(),
      expectedHash:z.string().regex(/^[a-f0-9]{64}$/u),...(action==='archive'
        ?{expectedStatus:z.enum(['draft','approved'])}:{title:z.string().trim().min(1).max(120)})}).strict(),req.body,res,'INVALID_SHARED_DRAFT_ACTION');if(!input)return;
    const audit={scope:'izone',sourceKind:'shared_draft',action,draftId:path.id,revision:input.expectedRevision,operationId:input.operationId};
    res.locals.sharedDraft=audit;
    const result=await drafts[action==='archive'?'archiveSharedDraft':'copySharedDraftToPersonal']({...path,...input,reviewer:req.reviewer});
    Object.assign(audit,{courseCode:result.courseCode,replayed:result.replayed});
    res.set('Cache-Control','no-store');return res.status(action==='archive'?200:201).json({ok:true,...result});
  }));
  router.post('/teacher/form-drafts/from-assignment/:id/edit',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_ASSIGNMENT_ID');if(!path)return;
    const input=parseOrReply(z.object({operationId:uuidSchema}).strict(),req.body,res,'INVALID_DRAFT_EDIT');if(!input)return;
    res.set('Cache-Control','no-store');return res.json({ok:true,draft:await drafts.editAssignedWorksheet({assignmentId:path.id,...input,reviewer:req.reviewer})});
  }));
  router.post('/teacher/form-drafts/:id/edit',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_DRAFT_ID');if(!path)return;
    const input=parseOrReply(z.object({operationId:uuidSchema}).strict(),req.body,res,'INVALID_DRAFT_EDIT');if(!input)return;
    res.set('Cache-Control','no-store');return res.json({ok:true,draft:await drafts.editWorksheet({...path,...input,reviewer:req.reviewer})});
  }));
  router.post('/teacher/form-drafts/:id/copy',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_DRAFT_ID');if(!path)return;
    const input=parseOrReply(z.object({classId:z.string().regex(/^\d{1,18}$/u),sessionNumber:z.number().int().min(1).max(100),operationId:uuidSchema}).strict(),req.body,res,'INVALID_DRAFT_COPY');if(!input)return;
    res.set('Cache-Control','no-store');return res.status(201).json({ok:true,draft:await drafts.copyDraft({...path,...input,reviewer:req.reviewer})});
  }));
  router.get('/teacher/form-drafts/review-queue',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.union([z.object({classId:z.string().regex(/^\d{1,18}$/u)}).strict(),z.object({scope:z.literal('izone')}).strict()]),req.query,res,'INVALID_DRAFT_QUERY');if(!input)return;
    res.set('Cache-Control','no-store');return res.json({ok:true,drafts:await drafts.reviewQueue({...input,reviewer:req.reviewer})});
  }));
  router.get('/teacher/form-drafts/:id/review',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_DRAFT_ID');if(!input)return;
    res.set('Cache-Control','no-store');return res.json({ok:true,draft:await drafts.getReview({...input,reviewer:req.reviewer})});
  }));
  for(const action of ['request-review','approve','publish','publish-library','preview-grant']) router.post('/teacher/form-drafts/:id/'+action,authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_DRAFT_ID');if(!path)return;
    const input=parseOrReply(z.object({expectedRevision:z.number().int().positive(),
      ...(action==='approve'?{expectedHash:z.string().regex(/^[0-9a-f]{64}$/),libraryOnly:z.boolean().optional()}:{}),
      ...(['publish','publish-library'].includes(action)?{operationId:uuidSchema}:{})}).strict(),req.body,res,'INVALID_DRAFT_ACTION');if(!input)return;
    res.set('Cache-Control','no-store');
    const args={...path,...input,reviewer:req.reviewer};
    res.locals.sharedDraft={draftId:path.id,revision:input.expectedRevision,...(input.operationId?{operationId:input.operationId}:{})};
    if(action==='request-review'||action==='approve'){
      const draft=await (action==='approve'?drafts.approve(args):drafts.requestReview(args));
      if(draft.scope==='izone')Object.assign(res.locals.sharedDraft,{scope:'izone',courseCode:draft.definition.courseCode});
      return res.json({ok:true,draft});
    }
    if(action==='publish') return res.status(201).json({ok:true,published:await drafts.publish(args)});
    if(action==='publish-library'){
      const publication=await drafts.publishLibrary(args);
      if(publication.libraryEntryId)Object.assign(res.locals.sharedDraft,{scope:'izone',libraryEntryId:publication.libraryEntryId,courseCode:publication.courseCode});
      return res.status(201).json({ok:true,publication});
    }
    if(!demoSourceSecret) return res.status(503).json({ok:false,message:'Chưa cấu hình xem thử.'});
    const draft=await drafts.getPreview(args);
    return res.json({ok:true,grant:createLearningDraftDemoGrant({draft,reviewer:req.reviewer,secret:demoSourceSecret})});
  }));
  router.get('/teacher/form-drafts',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.union([
      z.object({classId:z.string().regex(/^\d{1,18}$/u)}).strict(),
      z.object({scope:z.literal('izone')}).strict(),
      z.object({scope:z.literal('personal')}).strict(),
      z.object({scope:z.literal('personal'),afterUpdatedAt:z.string().datetime({precision:6}),afterId:uuidSchema}).strict()
    ]),req.query,res,'INVALID_DRAFT_QUERY');
    if(!input) return;
    res.set('Cache-Control','no-store');
    if(input.scope==='personal')return res.json({ok:true,...await drafts.listPersonal({...input,reviewer:req.reviewer})});
    return res.json({ok:true,drafts:await drafts.list({...input,reviewer:req.reviewer,worksheetHeads:true})});
  }));
  router.get('/teacher/form-drafts/:id',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_DRAFT_ID');if(!input) return;
    res.set('Cache-Control','no-store');return res.json({ok:true,draft:await drafts.get({...input,reviewer:req.reviewer})});
  }));
  router.post('/teacher/form-drafts',authenticate,asyncRoute(async(req,res)=>{
    const payload={definition:z.record(z.string(),z.unknown()),gradingKey:z.record(z.string(),z.unknown()),operationId:uuidSchema};
    const input=parseOrReply(z.union([z.object({...payload,classId:z.string().regex(/^\d{1,18}$/u),sessionNumber:z.number().int().min(1).max(100)}).strict(),
      z.object({...payload,scope:z.enum(['izone','personal'])}).strict()]),req.body,res,'INVALID_FORM_DRAFT');
    if(!input) return;
    if(input.scope==='izone')res.locals.sharedDraft={scope:'izone',operationId:input.operationId};
    const draft=await drafts.create({...input,reviewer:req.reviewer});
    if(draft.scope==='izone')Object.assign(res.locals.sharedDraft,{draftId:draft.id,revision:draft.revision,courseCode:draft.definition.courseCode});
    res.set('Cache-Control','no-store');return res.status(201).json({ok:true,draft});
  }));
  router.put('/teacher/form-drafts/:id',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_DRAFT_ID');if(!path) return;
    const input=parseOrReply(z.object({expectedRevision:z.number().int().positive(),sessionNumber:z.number().int().min(1).max(100).optional(),
      selectionVersion:z.literal(1).optional(),operationId:uuidSchema.optional(),
      definition:z.record(z.string(),z.unknown()),gradingKey:z.record(z.string(),z.unknown())}).strict(),req.body,res,'INVALID_FORM_DRAFT');
    if(!input) return;
    res.locals.sharedDraft={draftId:path.id,revision:input.expectedRevision};
    const saveAt=Date.now();
    let draft, outcome='failed';
    try{
      draft=await drafts.save({...path,...input,reviewer:req.reviewer});
      outcome='ok';
    }catch(err){
      if(err instanceof FormAuthoringError)outcome=err.code;
      throw err;
    }finally{
      if(input.operationId){
        try{logger?.info?.(JSON.stringify({type:'progress_log_ai_import',schemaVersion:1,stage:'save',
          operation:createHash('sha256').update(input.operationId).digest('hex').slice(0,16),
          status:outcome,...(draft?{replayed:!!draft.replayed,...selectionCounts(draft,input.operationId)}:{}),
          durationMs:Date.now()-saveAt,serverOccurredAt:new Date().toISOString()}));}catch{}
      }
    }
    if(draft.scope==='izone')Object.assign(res.locals.sharedDraft,{scope:'izone',revision:draft.revision,courseCode:draft.definition.courseCode});
    res.set('Cache-Control','no-store');return res.json({ok:true,draft});
  }));
  router.post('/teacher/form-drafts/copy',authenticate,asyncRoute(async(req,res)=>{
    const input=parseOrReply(z.object({assignmentId:uuidSchema,classId:z.string().regex(/^\d{1,18}$/u),
      sessionNumber:z.number().int().min(1).max(100),operationId:uuidSchema}).strict(),req.body,res,'INVALID_DRAFT_COPY');if(!input) return;
    const draft=await drafts.copyAssignment({...input,reviewer:req.reviewer});res.set('Cache-Control','no-store');return res.status(201).json({ok:true,draft});
  }));
  const aiImportLimiter=rateLimit({windowMs:60000,limit:3,standardHeaders:'draft-8',legacyHeaders:false,
    keyGenerator:req=>req.reviewer.email,message:{ok:false,error:'AI_IMPORT_RATE_LIMIT',message:'Tối đa ba lượt nhập AI mỗi phút; hãy chờ rồi thử lại.'}});
  router.post('/teacher/form-drafts/:id/ai-import-preview',authenticate,aiImportLimiter,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_DRAFT_ID');if(!path)return;
    const input=parseOrReply(z.object({text:z.string().min(1).max(60000),expectedRevision:z.number().int().positive(),
      operationId:uuidSchema.optional(),selectionVersion:z.literal(1).optional(),targetBlockId:uuidSchema.optional()}).strict(),req.body,res,'INVALID_AI_IMPORT');if(!input)return;
    const started=Date.now(), trace={type:'progress_log_ai_import',stage:'preview',schemaVersion:1,
      operation:createHash('sha256').update(input.operationId||randomUUID()).digest('hex').slice(0,16)};
    try{
      const preview=await drafts.previewAiImport({...path,...input,reviewer:req.reviewer});
      Object.assign(trace,{status:'ok',items:preview.rows.length,warnings:preview.warnings.length,
        ...selectionCounts(preview.payload,preview.requestId),
        attempts:preview.attempts,unmapped:Boolean(preview.unmappedText),...preview.timing,...preview.usage});
      res.set('Cache-Control','no-store');return res.json({ok:true,preview});
    }catch(err){
      trace.status=err instanceof FormAuthoringError?err.code:'failed';throw err;
    }finally{
      try{logger?.info?.(JSON.stringify({...trace,durationMs:Date.now()-started,serverOccurredAt:new Date().toISOString()}));}catch{}
    }
  }));
  router.post('/teacher/form-drafts/:id/import-preview',authenticate,asyncRoute(async(req,res)=>{
    const path=parseOrReply(z.object({id:uuidSchema}).strict(),req.params,res,'INVALID_DRAFT_ID');if(!path) return;
    const input=parseOrReply(z.object({text:z.string().max(240000),expectedRevision:z.number().int().positive()}).strict(),req.body,res,'INVALID_DRAFT_IMPORT');
    if(!input) return;
    const preview=await drafts.previewImport({...path,...input,reviewer:req.reviewer});res.set('Cache-Control','no-store');return res.json({ok:true,preview});
  }));

  router.get('/teacher/classes/:classId/analytics',authenticate,asyncRoute(async(req,res)=>{
    res.set('Cache-Control','no-store');
    if(process.env.LEARNING_COURSE_ANALYTICS_DISABLED==='1')return res.status(404).json({ok:false,error:'USE_FULL_READ'});
    const input=parseOrReply(z.object({classId:z.string().regex(/^[1-9]\d{0,17}$/u)}).strict(),req.params,res,'INVALID_CLASS');
    if(!input)return;
    const query=parseOrReply(z.object({view:z.enum(['skills','questions'])}).strict(),req.query,res,'INVALID_ANALYTICS_VIEW');
    if(!query)return;
    const timing=learningReadTiming('course_'+query.view,req,res);
    const data=await service.getCourseAnalytics({...input,...query,reviewer:await classRead(req.reviewer,input.classId)},timing);
    return res.json({ok:true,...data});
  }));

  router.get('/teacher/classes/:classId/overview', authenticate, asyncRoute(async (req,res) => {
    learningReadTiming('course_overview',req,res);
    const input=parseOrReply(z.object({classId:z.string().regex(/^\d{1,18}$/)}).strict(),req.params,res,'INVALID_CLASS');
    if (!input) return;
    let overview;
    try{overview=await service.getCourseOverview({...input,reviewer:await classRead(req.reviewer,input.classId)});}
    catch(error){
      if(error.code!=='CLASS_ACCESS_DENIED')throw error;
      const cls=await classPolicy?.courseClass(req.reviewer,input.classId);
      if(!cls)throw error;
      overview={classId:cls.class_id,className:cls.class_name,progressLogMapped:false,
        sessions:[],students:[],totalSessions:0,counts:{currentStudents:0,complete:0},testCoverage:'not_mapped'};
    }
    res.set('Cache-Control','no-store');
    return res.json({ok:true,overview});
  }));

  router.get('/teacher/assignments/:assignmentId/question-analytics', authenticate, asyncRoute(async (req,res) => {
    const input=parseOrReply(z.object({assignmentId:uuidSchema}).strict(),req.params,res,'INVALID_ASSIGNMENT');
    if (!input) return;
    const view=parseOrReply(z.object({view:z.enum(['full','summary']).default('full'),submittedParts:z.literal('1').optional(),draftAnalytics:z.literal('1').optional()}).strict(),req.query,res,'INVALID_ANALYTICS_VIEW');
    if (!view) return;
    const analytics=await service.getQuestionAnalytics({...input,summaryOnly:view.view==='summary',submittedParts:view.submittedParts==='1',draftAnalytics:view.draftAnalytics==='1',
      reviewer:await assignmentRead(req.reviewer,input.assignmentId)});
    res.set('Cache-Control','no-store');
    return res.json({ok:true,analytics});
  }));

  router.get('/teacher/assignments/:assignmentId/question-analytics/:itemVersionId/responses', authenticate, asyncRoute(async (req,res) => {
    const requestAtMs = Date.now();
    res.set('Cache-Control','no-store');
    const input=parseOrReply(z.object({assignmentId:uuidSchema,itemVersionId:uuidSchema}).strict(),req.params,res,'INVALID_QUESTION');
    if (!input) return;
    const reviewer=await assignmentRead(req.reviewer,input.assignmentId);
    const {displayRevision,...detail}=await service.getQuestionAnalytics({...input,reviewer,
      submittedParts:req.query.submittedParts==='1',draftAnalytics:req.query.draftAnalytics==='1',displayTimingClassIds});
    const displayTiming = displayRevision ? draftDisplayReadTiming(logger,{...input,revision:displayRevision,screen:'question',requestAtMs}) : undefined;
    const body=JSON.stringify({ok:true,detail,...(displayTiming ? {displayTiming} : {})});
    res.locals.questionResponses={rowCount:detail.students.length,responseBytes:Buffer.byteLength(body)};
    return res.type('json').send(body);
  }));

  router.get('/teacher/classes/:classId/sessions/:sessionNumber/students/:studentRef', authenticate, asyncRoute(async (req,res) => {
    const input=parseOrReply(z.object({classId:z.string().regex(/^\d{1,18}$/u),
      sessionNumber:z.coerce.number().int().min(1).max(100),studentRef:uuidSchema}).strict(),req.params,res,'INVALID_JOURNEY_DETAIL');
    if (!input) return;
    const detail=await service.getCourseSessionDetail({...input,reviewer:await classRead(req.reviewer,input.classId)});
    res.set('Cache-Control','no-store');
    return res.json({ok:true,detail});
  }));

  router.get('/teacher/dashboard', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(dashboardQuerySchema, req.query, res, 'INVALID_DASHBOARD_QUERY');
    if (!input) return;
    const timing=learningReadTiming('teacher_dashboard',req,res)||{};
    const dashboard = await service.getTeacherDashboard({ assignmentId: input.assignment, reviewer: await assignmentRead(req.reviewer,input.assignment) },timing);
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, dashboard, ...(timing.boardRevision?{boardRevision:timing.boardRevision}:{}), liveUpdatesEnabled:liveForClass(timing.classId??dashboard.classId) });
  }));

  if (demoSourceSecret) router.post('/teacher/demo-grants', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(z.object({ assignmentId: uuidSchema }).strict(), req.body, res, 'INVALID_ASSIGNMENT');
    if (!input) return;
    const actor=await assignmentRead(req.reviewer,input.assignmentId);
    const result = await pool.query(fetchTeacherLearningDemoGrantSql,
      [input.assignmentId, actor.email, actor.canAccessAllClasses]);
    if (result.rowCount !== 1) return res.status(404).json({ ok: false, error: 'ASSIGNMENT_NOT_AVAILABLE' });
    const row = result.rows[0];
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, grant: createLearningDemoGrant({ assignmentId: row.assignment_id,
      publicToken: row.public_token, definitionHash: row.definition_hash, secret: demoSourceSecret }) });
  }));

  router.get('/teacher/live-drafts', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(dashboardQuerySchema, req.query, res, 'INVALID_DASHBOARD_QUERY');
    if (!input) return;
    const live = await service.getTeacherLiveDrafts({ assignmentId: input.assignment, reviewer: await assignmentRead(req.reviewer,input.assignment) });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, live });
  }));

  router.post('/teacher/attendance/override', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(attendanceOverrideSchema, req.body, res, 'INVALID_ATTENDANCE_OVERRIDE');
    if (!input) return;
    const attendance = await service.overrideAttendance({
      ...input,
      reviewer: req.reviewer,
      operationKey: `attendance-override:${input.operationId}`
    });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, attendance });
  }));

  router.post('/teacher/blocks/answers', authenticate, asyncRoute(async (req,res) => {
    const input = parseOrReply(z.object({assignmentId:uuidSchema,blockId:uuidSchema}).strict(),req.body,res,'INVALID_ANSWER_RELEASE');
    if (!input) return;
    const release = await service.releasePartAnswers({...input,reviewer:req.reviewer});
    res.set('Cache-Control','no-store');
    return res.json({ok:true,release});
  }));

  router.post('/teacher/blocks/release', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(blockReleaseSchema, req.body, res, 'INVALID_BLOCK_RELEASE');
    if (!input) return;
    const blockRelease = await service.setBlockRelease({ ...input, reviewer: req.reviewer });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, blockRelease });
  }));

  router.post('/teacher/reports/delivery', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(reportDeliverySchema, req.body, res, 'INVALID_REPORT_DELIVERY');
    if (!input) return;
    const delivery = await service.markReportDelivered({ ...input, reviewer: req.reviewer });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, delivery });
  }));

  router.put('/teacher/reports/human-note', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(teacherHumanNoteSchema, req.body, res, 'INVALID_TEACHER_NOTE');
    if (!input) return;
    const note = await service.saveTeacherHumanNote({ ...input, reviewer: req.reviewer });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, note });
  }));

  router.put('/teacher/session-feedback', authenticate, asyncRoute(async (req, res) => {
    const input = parseOrReply(teacherSessionFeedbackSchema, req.body, res, 'INVALID_SESSION_FEEDBACK');
    if (!input) return;
    const feedback = await service.sendTeacherSessionFeedback({ ...input, reviewer: req.reviewer });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, feedback });
  }));

  router.post('/teacher/student-progress-links', authenticate, asyncRoute(async (req, res) => {
    // Client cũ tự tạo token: cần tải trang mới trước thao tác thay link.
    res.set('Cache-Control','no-store');
    return res.status(409).json({ok:false,error:'PROGRESS_LINK_CLIENT_UPGRADE_REQUIRED',message:'Tải lại trang để lấy link Hành trình riêng. Link đã gửi vẫn được giữ nguyên.'});
  }));

  router.use((error, _req, res, next) => {
    if (rejectResponseInput(error,_req,res,logger)) return;
    if (!(error instanceof LearningError) && !(error instanceof FormAuthoringError)) return next(error);
    if(res.locals.sharedDraft)res.locals.sharedDraft.errorCode=error.code;
    if(res.locals.sharedDraft){
      res.locals.sharedDraft.errorCode=error.code;
      if(error instanceof FormAuthoringError&&['DRAFT_ANSWER_REQUIRED','DRAFT_IMPORT_REVIEW_REQUIRED'].includes(error.code)){
        const issues=error.issues.filter(issue=>['answer','importReview'].includes(issue.field)&&uuidSchema.safeParse(issue.itemVersionId).success);
        if(issues.length){
          res.locals.sharedDraft.answerIssueCount=issues.length;
          res.locals.sharedDraft.answerIssues=issues.slice(0,20).map(({itemVersionId,field})=>({itemVersionId,field}));
        }
      }
    }
    return res.status(error.httpStatus).json({ ok: false, error: error.code, message: error.message,
      ...(error instanceof FormAuthoringError?{issues:error.issues}:{}) });
  });

  return router;
}
