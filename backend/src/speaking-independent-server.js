import {mountDrafts} from './speaking-drafts.js';
import {mountResume} from './speaking-resume.js';
import express from 'express';
import helmet from 'helmet';
import pg from 'pg';
import { rateLimit,ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import { pathToFileURL } from 'node:url';
import { OAuth2Client } from 'google-auth-library';
import { createIndependentSpeaking } from './speaking-independent.js';
import {requireSpeakingAccount} from './speaking-course67.js';
import { SpeakingHomeworkError } from './speaking-homework.js';
import { readSpeakingShare } from './speaking-share-reader.js';
import { runSpeakingCheckJob } from './speaking-check-worker.js';
import { runPracticeCheckJob,runPracticeAnalysisJob } from './speaking-practice-worker.js';
import { runSpeakingDoctorJob } from './speaking-doctor-worker.js';
import { timingSafeEqual,createHash } from 'node:crypto';
import { createIndependentDocuments,createDocsGateway,writeIndependentDocument } from './speaking-independent-documents.js';
import { createOpeningDocsGateway,loadDocsReadCredentials,createDirectDocsReader } from './speaking-docs-read.js';
import { startSpeakingProgressDocsWorker } from './speaking-progress-docs.js';
import { createSpeakingClassroomSource,createSpeakingClassroomGoogle,withSpeakingClassroomReadFallback } from './speaking-classroom-source.js';
import { createSpeakingClassroomRegistry } from './speaking-classroom-registry.js';
import { createSpeakingClassroomEntry } from './speaking-classroom-entry.js';
import { createSpeakingClassroomCtaWriter } from './speaking-classroom-cta.js';
import { createSpeakingClassroomTeacher } from './speaking-classroom-teacher.js';
import { createSpeakingClassroomCopyBoundary } from './speaking-classroom-copy-boundary.js';
import { createSpeakingProgressGoogle } from './speaking-progress-google.js';
import { isNativeDocsClass, loadSpeakingNativeDocs } from './speaking-native-docs-config.js';
import { createNativeIndependentReceiptWriter } from './speaking-native-docs.js';
import { createSpeakingTeacherProgress,mountSpeakingTeacherProgress } from './speaking-teacher-progress.js';
import {createSpeakingSelfMatch, speakingSelfMatchMailFromEnv, startSpeakingSelfMatchMailer} from './speaking-self-match.js';

// Đầu vào: cấu hình riêng và API nguồn chỉ đọc. Đường mới có container/pool/hàng việc riêng.
// Chạy bộ kiểm hiện hành với giới hạn bốn việc đồng thời; lỗi không mất biên nhận.
// Không khởi động các worker Writing, Progress Log hoặc Speaking bài cũ.
export function createIndependentApp({accountFetch=fetch,service,teacher,documents,classroomRegistry,classroomEntry,classroomCtaWriter,classroomWriteScopes,workerSecret='',origin='https://tranhoangduc90.github.io',docsReadMode='queued'}) {
  const app=express();
  app.set('trust proxy',1);
  app.use(helmet());app.use(express.json({limit:'2mb'}));
  app.use((req,res,next)=>{
    if(req.headers.origin===origin) {
      res.set('Access-Control-Allow-Origin',origin);res.set('Vary','Origin');
      res.set('Access-Control-Allow-Credentials','true');
      res.set('Access-Control-Allow-Headers','content-type,authorization');
      res.set('Access-Control-Allow-Methods','GET,POST,OPTIONS');
    }
    if(req.method==='OPTIONS') return res.sendStatus(204);
    next();
  });
  app.get('/health',async(_req,res,next)=>{try{await service.pool.query('SELECT 1');res.json({ok:true,system:'speaking-independent',docsReadMode,build:process.env.BUILD_SHA||'unknown'});}catch(e){next(e);}});
  const router=express.Router();
  const quotaMessage={ok:false,error:'RATE_LIMITED',message:'Bạn đã gửi quá nhiều yêu cầu. Hãy chờ một phút rồi thử lại.'};
  // Giữ ngân sách thử sai theo mạng; token tự bịa không tạo đường né giới hạn này.
  router.use(rateLimit({windowMs:60000,limit:180,skipSuccessfulRequests:true,standardHeaders:'draft-8',legacyHeaders:false,message:quotaMessage}));
  // Tối đa 30 người chung mạng: mỗi người có ngân sách riêng, kèm trần tổng của mạng.
  router.use(rateLimit({windowMs:60000,limit:180*30,standardHeaders:'draft-8',legacyHeaders:false,message:quotaMessage}));
  router.use(rateLimit({windowMs:60000,limit:180,standardHeaders:'draft-8',legacyHeaders:false,message:quotaMessage,
    keyGenerator:req=>{
      const {accessToken,studentRef}=req.body||{};
      if(typeof accessToken==='string'&&/^[A-Za-z0-9_-]{43}$/.test(accessToken)&&typeof studentRef==='string'&&/^[0-9a-f-]{36}$/i.test(studentRef))
        return 'student:'+createHash('sha256').update(accessToken+':'+studentRef).digest('hex');
      return 'guest:'+ipKeyGenerator(req.ip);
    }}));
  if(teacher) mountSpeakingTeacherProgress(router,{teacher,z});
  const code=z.string().trim().min(3).max(100);
  const selected=z.object({assignmentCode:code,classCode:z.string().regex(/^[A-Za-z0-9_-]{2,32}$/),documentId:z.string().regex(/^[A-Za-z0-9_-]{5,120}$/).optional()}).strict();
  const identity=z.object({accessToken:z.string().regex(/^[A-Za-z0-9_-]{32,200}$/),studentRef:z.string().uuid()}).strict();
  function route(method,path,schema,fn,key='',status=200) {
    router[method](path,async(req,res,next)=>{try{
      const data=schema.parse(method==='get'?req.query:req.body);
      const result=await fn(data,req);
      if(key==='assignment' && result.selfMatch) res.set('Cache-Control','no-store');
      res.status(status).json(key?{ok:true,[key]:result}:{ok:true,...result});
    }catch(e){next(e);}});
  }
  if(classroomEntry) {
    router.use('/classroom-entry',(_req,res,next)=>{res.set('Cache-Control','no-store');next();});
    const classroomInput=z.object({
      documentId:selected.shape.documentId.unwrap(),assignmentCode:code,
      version:z.string().regex(/^[a-f0-9]{64}$/),
    }).strict();
    route('post','/classroom-entry/challenge',classroomInput,classroomEntry.challenge);
    route('post','/classroom-entry/login',classroomInput.extend({credential:z.string().min(50).max(10000)}),classroomEntry.login,'session');
    route('post','/classroom-entry/logout',identity,classroomEntry.logout);
  }
  route('get','/classes',z.object({assignmentCode:code}).strict(),async input=>(await service.classes(input)).map(c=>({...c,accountRequired:true})),'classes');
  route('post','/assignment/roster',selected,service.roster,'assignment');
  route('post','/assignment/open',selected.omit({classCode:true}).extend({classCode:selected.shape.classCode.optional(),documentId:selected.shape.documentId.unwrap()}),service.roster,'assignment');
  route('post','/session/start-selected',selected.extend({studentRef:z.string().uuid(),identityConfirmed:z.literal(true),
    selfMatchToken:z.string().regex(/^\d{13}\.[A-Za-z0-9_-]{43}$/).optional(),
    selfMatchStudentRefs:z.array(z.string().uuid()).min(1).max(100).optional()})
    .refine(i=>Boolean(i.selfMatchToken)===Boolean(i.selfMatchStudentRefs)),async(input,req)=>{
      await requireSpeakingAccount(input,req.headers.authorization,service,(...args)=>{throw new SpeakingHomeworkError(...args);},accountFetch);
      return service.startSelected(input);
    },'session');
  route('post','/identity/resolve',z.object({assignmentCode:code,studentRef:z.string().uuid()}).strict(),service.resolveIdentity);
  route('post','/open',identity,service.open);
  mountResume(router,identity,service);
  mountDrafts(router,identity,service,service.pool,'speaking_independent');
  route('post','/doctor/list',identity,service.listDoctor);
  const previousLinkId=z.string().uuid().optional();
  route('post','/checks/request',identity.extend({part:z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),url:z.url().max(500),previousLinkId}).strict(),i=>service.requestCheck({...i,rawUrl:i.url}),'check',202);
  if(service.requestReviewRetry) route('post','/checks/retry',identity.extend({
    linkId:z.string().uuid(),requestId:z.string().uuid()
  }).strict(),service.requestReviewRetry,'check',202);
  route('post','/doctor/practice/request',identity.extend({slot:z.number().int().min(1).max(2),exerciseId:z.string().uuid(),url:z.url().max(500),previousLinkId}).strict(),i=>service.requestPracticeCheck({...i,rawUrl:i.url}),'check',202);
  route('post','/doctor/practice/extra/request',identity.extend({exerciseId:z.string().uuid(),url:z.url().max(500),previousLinkId}).strict(),i=>service.requestPracticeCheck({...i,slot:null,rawUrl:i.url}),'check',202);
  route('post','/finish',identity.extend({manualSubmit:z.literal(true).optional(),voiceConfirmedParts:z.array(z.string()).max(2).default([])}).strict(),service.finish,'receipt');
  router.get('/teacher/receipts/:id',async(req,res,next)=>{try{
    const id=z.string().uuid().parse(req.params.id);
    res.json({ok:true,receipt:await service.teacherReceipt(id,{cookie:req.get('cookie')||'',authorization:req.get('authorization')||'',origin:req.get('origin')||''})});
  }catch(e){next(e);}});
  router.use('/internal',(req,res,next)=>{
    const actual=Buffer.from(req.get('x-speaking-worker-secret')||'');
    const expected=Buffer.from(workerSecret);
    if(!expected.length||actual.length!==expected.length||!timingSafeEqual(actual,expected)) return res.status(401).json({ok:false,error:'UNAUTHORIZED'});
    next();
  });
  const native=z.object({courseId:z.string().regex(/^\d+$/),courseWorkId:z.string().regex(/^\d+$/)}).strict();
  if(classroomRegistry) {
    const googleId=z.string().regex(/^[1-9][0-9]{0,31}$/);
    const fileId=z.string().regex(/^[A-Za-z0-9_-]{5,120}$/);
    const sourceKey=z.object({courseId:googleId,courseWorkId:googleId,assignmentCode:code}).strict();
    const bounded=classroomWriteScopes===undefined||classroomWriteScopes==='all'?null:
      new Set(z.array(sourceKey.pick({courseId:true,courseWorkId:true})).parse(classroomWriteScopes)
        .map(({courseId,courseWorkId})=>`${courseId}/${courseWorkId}`));
    function requireClassroomWrite({courseId,courseWorkId}) {
      if(bounded&&!bounded.has(`${courseId}/${courseWorkId}`))
        throw new SpeakingHomeworkError('SPEAKING_CLASSROOM_WRITE_SCOPE_DISABLED','Bài Classroom này chưa bật tự đăng ký hoặc gắn link Speaking.',403);
    }
    route('post','/internal/classroom-native/assignment',sourceKey.extend({
      sourceVersion:z.iso.datetime(),templateDocumentId:fileId,checkOnly:z.boolean().default(true),
    }),input=>{
      if(!input.checkOnly)requireClassroomWrite(input);
      return classroomRegistry.register(input);
    },'result');
    const copyKey=sourceKey.extend({
      submissionId:z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),googleUserId:googleId,
      documentId:fileId,version:z.string().regex(/^[a-f0-9]{64}$/),
    });
    route('post','/internal/classroom-native/copy/check',copyKey.extend({
      checkOnly:z.literal(true).optional(),sourceVersion:z.iso.datetime().optional(),templateDocumentId:fileId.optional(),
    }).refine(input=>!input.checkOnly||Boolean(input.sourceVersion&&input.templateDocumentId)),classroomRegistry.inspectCopy,'result');
    if(classroomCtaWriter) {
      route('post','/internal/classroom-native/copy/verify',copyKey,classroomCtaWriter.verify,'result');
      route('post','/internal/classroom-native/copy/write',copyKey,input=>{
        requireClassroomWrite(input);
        return classroomCtaWriter.write(input);
      },'result');
    }
  }
  route('get','/internal/assignments/scopes',z.object({}).strict(),()=>documents.scopes(),'assignments');
  route('post','/internal/assignments/register',native.extend({assignmentCode:code,title:z.string().max(500).optional(),classroomState:z.enum(['PUBLISHED','DRAFT','DELETED'])}),i=>documents.register(i),'result');
  route('post','/internal/classroom-copies/sync',native.extend({snapshotComplete:z.literal(true),submissions:z.array(z.object({id:z.string().min(1).max(200),userId:z.string().min(1).max(200),documentId:z.string().regex(/^[A-Za-z0-9_-]{5,120}$/).nullable()}).strict()).max(100)}),i=>documents.sync(i),'result');
  const doc=z.object({documentId:z.string().regex(/^[A-Za-z0-9_-]{5,120}$/),document:z.record(z.string(),z.unknown())}).strict();
  route('post','/internal/classroom-copies/plan',doc,i=>documents.plan(i),'plan');
  route('post','/internal/classroom-copies/verify',doc,i=>documents.verify(i),'result');
  route('post','/internal/alerts/scan',native.extend({snapshotComplete:z.literal(true),notBefore:z.iso.datetime().optional(),
    submissions:z.array(z.object({id:z.string().min(1).max(200),userId:z.string().min(1).max(200),
      state:z.enum(['NEW','CREATED','TURNED_IN','RETURNED','RECLAIMED_BY_STUDENT']),updateTime:z.iso.datetime().optional(),alternateLink:z.string().max(1000).default('')}).strict()).max(100)}),i=>documents.scan(i),'scan');
  route('post','/internal/alerts/claim',native,i=>documents.claimAlert(i),'batch');
  route('post','/internal/alerts/ack',z.object({batchId:z.string().uuid()}).strict(),i=>documents.ackAlert(i),'alert');
  app.use('/api/speaking-homework-independent',router);
  app.use((e,_req,res,_next)=>{
    if(e instanceof z.ZodError) return res.status(400).json({ok:false,error:'INVALID_INPUT',message:'Dữ liệu gửi lên chưa hợp lệ.'});
    if(e instanceof SpeakingHomeworkError) return res.status(e.httpStatus).json({ok:false,error:e.code,message:e.message});
    console.error('Speaking độc lập lỗi:',String(e.code||'INTERNAL_ERROR'));
    res.status(503).json({ok:false,error:'SERVICE_UNAVAILABLE',message:'Hệ thống tạm chưa xử lý được. Bài đã lưu vẫn được giữ; hãy thử lại.'});
  });
  return app;
}

export function createIndependentSourceClient({base,secret,call=fetch}) {
  const url=new URL(base);
  if(!['http:','https:'].includes(url.protocol)||secret.length<32) throw new Error('SOURCE_CONFIG_INVALID');
  async function request(path,body,headers={}) {
    const response=await call(base.replace(/\/$/,'')+path,{method:body?'POST':'GET',headers:{
      'content-type':'application/json','x-speaking-worker-secret':secret,...headers},
      ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(10000)});
    const data=await response.json();
    if(!response.ok||data.ok!==true) throw new SpeakingHomeworkError(data.error||'SOURCE_UNAVAILABLE',data.message||'Chưa kiểm được nguồn lớp và mẫu bài.',response.status>=500?503:response.status);
    return data;
  }
  const legacyCodes=new Set(['67-speaking-paraphrase','67-speaking-lam_ro','67-speaking-diem_giua','67-speaking-on_tap_lam_ro_diem_giua']);
  const pendingContexts=new Map();
  async function context(input){
    const body={assignmentCode:input.assignmentCode,...(input.classCode?{classCode:input.classCode}:{}),...(input.studentRef?{studentRef:input.studentRef}:{}),...(input.webEntry===true?{webEntry:true}:{})};
    // Chỉ gộp lượt đọc đang chờ của đúng bài/lớp/học viên; không giữ quyền sau phản hồi.
    const key=JSON.stringify(body);
    if(pendingContexts.has(key))return pendingContexts.get(key);
    const pending=request('/internal/independent/context',body);
    pendingContexts.set(key,pending);
    try{return await pending;}finally{pendingContexts.delete(key);}
  }
  return {legacyOpen:async input=>legacyCodes.has(input.assignmentCode)?(await request('/internal/independent/legacy-open',input)).assignment:null,
    legacySession:async input=>legacyCodes.has(input.assignmentCode)?(await request('/internal/independent/legacy-session',input)).session:null,
    context,
    classroomMapping:(courseId,courseWorkId)=>request('/internal/independent/classroom-mapping',{courseId,courseWorkId}),
    classroomMember:input=>request('/internal/independent/classroom-member',input),
    legacyProgress:async(method,input,headers)=>['students','entry'].includes(method)
      ?request('/internal/independent/teacher-progress/'+method+'?'+new URLSearchParams(input),null,headers)
      :request('/internal/independent/teacher-progress/units/'+encodeURIComponent(input.id),null,headers),
    teacherIdentity:headers=>request('/internal/independent/classroom-teacher-identity',null,headers),
    teacher:async(classId,headers)=>(await request(`/internal/independent/teacher-access/${classId||'unlinked'}`,null,headers)).allowed===true};
}

export function startIndependentWorker({service,enabled=true,pollMs=2000,dependencies={}}) {
  let stopped=!enabled,running=false,timer,nextReviewPurge=0;
  async function tick() {
    if(stopped||running) return;
    running=true;
    try {
      if(service.purgeReviewSnapshots && Date.now()>=nextReviewPurge) {
        nextReviewPurge=Date.now()+60_000;
        try { await service.purgeReviewSnapshots(); }
        catch(e) { console.error('Speaking review retention:',String(e.code||'REVIEW_PURGE_FAILED')); }
      }
      const jobs=[];
      for(let i=0;i<4;i++){const j=await service.claimJob();if(!j)break;jobs.push(j);}
      await Promise.all(jobs.map(async job=>{
        const adapter=service.workerService(job);
        if(job.kind==='check_main') return runSpeakingCheckJob(adapter,job,dependencies.check);
        if(job.kind==='check_practice') return runPracticeCheckJob(adapter,job,dependencies.practice);
        if(job.kind==='analyze_practice') return runPracticeAnalysisJob(adapter,job,dependencies.doctor);
        if(job.kind==='analyze_homework') return runSpeakingDoctorJob(adapter,job,dependencies.doctor);
        if(job.kind==='write_doc'&&dependencies.writeDocument) return dependencies.writeDocument(service,job);
        await service.failJob(job,'DOCUMENT_WRITER_UNAVAILABLE');
      }));
    } catch(e) { console.error('Hàng Speaking độc lập lỗi:',String(e.code||'WORKER_ERROR')); }
    finally {running=false;if(!stopped) timer=setTimeout(tick,pollMs).unref();}
  }
  if(enabled) timer=setTimeout(tick,0).unref();
  return {async stop(){stopped=true;clearTimeout(timer);while(running)await new Promise(r=>setTimeout(r,100));}};
}

// Chỉ entrypoint này đọc cấu hình và mở HTTP; import khi kiểm thử không tạo side effect.
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const env=process.env;
  for(const key of ['INDEPENDENT_DATABASE_URL','INDEPENDENT_ACCESS_SECRET','SPEAKING_SOURCE_URL','SPEAKING_SOURCE_SECRET']) if(!env[key]) throw new Error(`MISSING_${key}`);
  const pool=new pg.Pool({connectionString:env.INDEPENDENT_DATABASE_URL,max:6,connectionTimeoutMillis:5000,application_name:'speaking_independent_api'});
  const nativeDocs = await loadSpeakingNativeDocs(env.SPEAKING_DOCS_NATIVE_CONFIG);
  const nativeReceipt = nativeDocs ? createNativeIndependentReceiptWriter({ pool, ...nativeDocs }) : null;
  const source=createIndependentSourceClient({base:env.SPEAKING_SOURCE_URL,secret:env.SPEAKING_SOURCE_SECRET});
  const classroomCopyBoundary=createSpeakingClassroomCopyBoundary(pool);
  const classroomReadFile=env.SPEAKING_CLASSROOM_READ_CREDENTIALS_FILE;
  const fallbackReadFile=env.SPEAKING_CLASSROOM_FALLBACK_READ_CREDENTIALS_FILE;
  if(fallbackReadFile&&!classroomReadFile)throw new Error('SPEAKING_CLASSROOM_PRIMARY_READ_REQUIRED');
  const classroomRegistry=classroomReadFile?(()=>{
    const primary=loadDocsReadCredentials(classroomReadFile);
    const fallback=fallbackReadFile?loadDocsReadCredentials(fallbackReadFile):null;
    if(fallback?.refreshToken===primary.refreshToken)throw new Error('SPEAKING_CLASSROOM_READ_ACCOUNTS_DUPLICATE');
    const scopeList=value=>value?value.split(',').map(part=>part.trim()):[];
    const reader=credentials=>createSpeakingClassroomSource({
      google:createSpeakingClassroomGoogle(credentials),
      documents:createDirectDocsReader({credentials,allowReadOnly:true}),catalogue:source,
      submittedReopenCourseIds:scopeList(env.SPEAKING_CLASSROOM_SUBMITTED_REOPEN_COURSES),
      submittedOwnerEmails:scopeList(env.SPEAKING_CLASSROOM_SUBMITTED_REOPEN_OWNERS),
    });
    const classroomSource=withSpeakingClassroomReadFallback(reader(primary),fallback?reader(fallback):null,
      event=>console.info(JSON.stringify(event)));
    return createSpeakingClassroomRegistry({pool,source:classroomSource,catalogue:source});
  })():undefined;
  const googleClientId=env.SPEAKING_CLASSROOM_GOOGLE_CLIENT_ID;
  if(googleClientId && (!classroomRegistry || !/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(googleClientId)))
    throw new Error('SPEAKING_CLASSROOM_OAUTH_CONFIG_INVALID');
  const studentOAuth=googleClientId?new OAuth2Client(googleClientId):undefined;
  const classroomEntry=studentOAuth?createSpeakingClassroomEntry({
    pool,registry:classroomRegistry,catalogue:source,copyBoundary:classroomCopyBoundary,googleClientId,
    verifyGoogle:async idToken=>(await studentOAuth.verifyIdToken({idToken,audience:googleClientId})).getPayload(),
    log:event=>console.info(JSON.stringify(event)),
  }):undefined;
  const classroomWriteCredentials=env.SPEAKING_CLASSROOM_DOCS_WRITE_CREDENTIALS_FILE;
  const configuredWriteScopes=env.SPEAKING_CLASSROOM_WRITE_SCOPES;
  const classroomWriteScopes=configuredWriteScopes==='all'?'all':JSON.parse(configuredWriteScopes||'[]');
  if(!classroomWriteCredentials&&(classroomWriteScopes==='all'||classroomWriteScopes?.length))
    throw new Error('SPEAKING_CLASSROOM_WRITE_CREDENTIALS_REQUIRED');
  const fallbackWriteFile=env.SPEAKING_CLASSROOM_FALLBACK_DOCS_WRITE_CREDENTIALS_FILE;
  if(fallbackWriteFile&&!classroomWriteCredentials)throw new Error('SPEAKING_CLASSROOM_PRIMARY_WRITE_REQUIRED');
  if(classroomWriteCredentials && !classroomEntry) throw new Error('SPEAKING_CLASSROOM_ENTRY_REQUIRED_FOR_WRITES');
  const classroomCtaWriter=classroomWriteCredentials?createSpeakingClassroomCtaWriter({
    pool,copyBoundary:classroomCopyBoundary,registry:classroomRegistry,
    gateway:createSpeakingProgressGoogle({credentialFile:classroomWriteCredentials}),
    fallbackGateway:fallbackWriteFile?createSpeakingProgressGoogle({credentialFile:fallbackWriteFile}):undefined,
    log:event=>console.info(JSON.stringify(event)),
  }):undefined;
  const gateway=env.SPEAKING_DOCS_GATEWAY_URL?createDocsGateway({url:env.SPEAKING_DOCS_GATEWAY_URL,secret:env.SPEAKING_DOCS_GATEWAY_SECRET}):null;
  const openingGateway=createOpeningDocsGateway({gateway,credentialFile:env.SPEAKING_DOCS_READ_CREDENTIALS_FILE});
  const progressGateway=env.SPEAKING_DOCS_READ_CREDENTIALS_FILE?createSpeakingProgressGoogle({credentialFile:env.SPEAKING_DOCS_READ_CREDENTIALS_FILE}):null;
  const progressWorker=startSpeakingProgressDocsWorker({pool,schema:'speaking_independent',gateway:env.WORKER_ENABLED==='false'?null:progressGateway});
  const csv=value=>(value||'').split(',').map(item=>item.trim()).filter(Boolean);
  const selfMatch=env.SPEAKING_SELF_MATCH_ENABLED==='true'?createSpeakingSelfMatch({pool,secret:env.INDEPENDENT_ACCESS_SECRET,
    registeredDocsEnabled:env.SPEAKING_SELF_MATCH_REGISTERED_DOCS_ENABLED==='true',
    eligibleRefs:z.array(z.string().uuid()).max(100).parse(csv(env.SPEAKING_SELF_MATCH_STUDENT_REFS)),
    eligibleDocuments:z.array(z.string().regex(/^[A-Za-z0-9_-]{5,120}$/)).max(100).parse(csv(env.SPEAKING_SELF_MATCH_DOCUMENT_IDS))}):null;
  const selfMatchMailer=startSpeakingSelfMatchMailer({pool,send:env.SPEAKING_SELF_MATCH_MAIL_ENABLED==='true'?speakingSelfMatchMailFromEnv(env):null});
  const documents=openingGateway?createIndependentDocuments({pool,source,accessSecret:env.INDEPENDENT_ACCESS_SECRET,gateway:openingGateway,selfMatch,classroomCopyBoundary}):null;
  const classroomTeacher=classroomRegistry?createSpeakingClassroomTeacher({pool,registry:classroomRegistry,portal:source}):undefined;
  const service=createIndependentSpeaking({pool,accessSecret:env.INDEPENDENT_ACCESS_SECRET,source,documents,
    classroomCopyBoundary,classroomEntry,classroomTeacher,readShareForRevision:readSpeakingShare});
  const worker=startIndependentWorker({service,enabled:env.WORKER_ENABLED!=='false',dependencies:{
    writeDocument: gateway || nativeReceipt ? (service, job) => writeIndependentDocument(service, job, progressGateway || gateway,
      isNativeDocsClass(nativeDocs?.scope, job.u.class_id) ? nativeReceipt : undefined) : null,
  }});
  const teacher=createSpeakingTeacherProgress({pool,source,classroomTeacher});
  const server=createIndependentApp({service,teacher,documents,classroomRegistry,classroomEntry,classroomCtaWriter,classroomWriteScopes,workerSecret:env.SPEAKING_SOURCE_SECRET,
    docsReadMode:env.SPEAKING_DOCS_READ_CREDENTIALS_FILE?'direct':'queued'}).listen(Number(env.PORT||4338));
  for(const signal of ['SIGTERM','SIGINT']) process.on(signal,async()=>{server.close();await worker.stop();await progressWorker.stop();await selfMatchMailer.stop();await Promise.all([pool.end(),nativeDocs?.close()]);});
}
