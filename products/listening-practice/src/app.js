import {SupportError} from './support67.js';
import {legacyPreparationBytes} from './audio-r2.js';
import express from 'express';
import helmet from 'helmet';
import {rateLimit} from 'express-rate-limit';
import {z} from 'zod';
import {timingSafeEqual} from 'node:crypto';
import {CODE,ListeningError,uuid} from './domain.js';
import {createTeacherSessions} from './teacher-session.js';
import {mountTeacherProgress} from './teacher-progress.js';
import {matchingReview} from './review.js';
import {lessonFor} from './lessons.js';
import {sendPublicAudioMetadata} from './public-audio.js';
import {listeningPracticeRecovery} from './journal-cloud-recovery.mjs';

// API của Reading: kiểm đầu vào và quyền trước khi gọi dịch vụ. Lỗi chỉ trả mã và thông điệp an toàn.
export function createApp({service,pool,origins,googleClientId,verifyGoogle,adminKey,registerCta,staticRoot,audioFile,audioHash,review=null,mediaCatalog={},teacherCookiePath='/listening-practice-api/api',journal=null,classroomPracticeRegistrationEnabled=process.env.LISTENING_PRACTICE_CLASSROOM_REGISTRATION_ENABLED==='true',classroomPracticeWriteScopes=JSON.parse(process.env.LISTENING_PRACTICE_CLASSROOM_WRITE_SCOPES??'null')}){
 const teacherSessions=createTeacherSessions({pool,cookiePath:teacherCookiePath});
 const app=express();app.disable('x-powered-by');app.set('trust proxy',1);
 app.use(helmet({contentSecurityPolicy:false,referrerPolicy:{policy:'no-referrer'}}));
 app.use((req,res,next)=>{
  const origin=req.headers.origin;
  if(origin&&!origins.includes(origin))return res.status(403).json({error:{code:'ORIGIN_DENIED',message:'Trang gọi API không được phép.'}});
  if(origin){res.set('Access-Control-Allow-Origin',origin);res.set('Vary','Origin');res.set('Access-Control-Allow-Credentials','true');}
  res.set('Access-Control-Allow-Headers','Content-Type, Authorization, X-Izone-Audio-Transport, X-Izone-Document, X-Izone-Assignment, X-Listening-Admin, X-Izone-Csrf, X-Izone-Practice-Account');res.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');
  if(req.method==='OPTIONS')return res.sendStatus(204);next();
 });
 app.use(express.json({limit:'512kb'}));
 app.use('/api',rateLimit({windowMs:60000,limit:3000,standardHeaders:'draft-8',legacyHeaders:false}));
 const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next);
 const recoverJournal=listeningPracticeRecovery({journal,
  report:errorCode=>console.error(JSON.stringify({type:'learning_journal_health',status:'degraded',errorCode}))});
 const withJournal=value=>{
  if(!journal)return value;
  try{
   const a=value.attempts?.at(-1),identity=value.identity;
   if(!a||!identity)return value;
   const listeningJournal=journal.context({code:value.lesson?.code||CODE,classCode:identity.classCode,
    studentRef:identity.studentRef,attemptId:a.id,attemptNo:a.no});
   return listeningJournal?{...value,listeningJournal}:value;
  }catch{return value;}
 };
 if(journal)app.post('/api/journal-events',wrap(async(req,res)=>{
  const reply=await journal.collect({method:req.method,headers:req.headers,body:req.body});
  res.set(reply.headers).status(reply.status).json(reply.body);
 }));
 app.post('/api/classroom-login',wrap(async(req,res)=>{
  const input=z.object({bindingId:z.uuid(),credential:z.string().min(10).max(10000)}).strict().parse(req.body);
  let account;
  try{account=await verifyGoogle(input.credential);}
  catch{throw new ListeningError('GOOGLE_IDENTITY_INVALID','Phiên đăng nhập Google không hợp lệ. Hãy đăng nhập lại.',401);}
  res.set('Cache-Control','no-store');
  res.json(await service.classroomLogin({bindingId:input.bindingId,account}));
 }));
 const token=req=>/^Bearer ([\w-]{43})$/.exec(req.headers.authorization||'')?.[1];
 // Chỉ ghép transcript sau khi dịch vụ gốc đã xác nhận đúng người và bài đã nộp.
 const mediaFor=hash=>mediaCatalog[hash]||(hash===audioHash?{audioFile,review}:null);
 const withReview=(result,path)=>{const review=mediaFor(result.definition?.audio?.sha256)?.review;return matchingReview(review,result)?{...result,review,reviewAudioUrl:path}:result;};
 const sendReviewAudio=(result,res,req)=>{
  const media=mediaFor(result.definition?.audio?.sha256),review=media?.review,audioFile=media?.audioFile;
  if(!matchingReview(review,result)||!audioFile)throw new ListeningError('REVIEW_UNAVAILABLE','Audio xem lại chưa sẵn sàng.',503);
  if(sendPublicAudioMetadata(req,res,result.definition?.audio?.sha256,result.attempt?.audioDeliveryPolicy==='r2-direct-v1'))return;
  res.set('Cache-Control','private, no-store');res.sendFile(audioFile);
 };
 const entry=z.object({entryToken:z.string().regex(/^[\w-]{43}$/)}).strict();
 const session=z.object({attemptId:z.uuid()});
 const lease=z.object({id:z.uuid(),token:z.string().regex(/^[\w-]{43}$/),owner:z.string().min(1).max(100)}).strict();
 const operation=z.object({operationId:z.uuid(),owner:z.string().min(1).max(100)});
 const schemas={
  open:entry,login:entry.extend({studentRef:z.uuid(),classCode:z.string().min(1).max(80)}),
  begin:operation.extend({variant:z.enum(['full','parts34']).optional()}).strict(),
  resume:operation.extend({variant:z.enum(['full','parts34']).optional(),attemptId:z.uuid(),recovery:z.object({snapshot:z.unknown(),lease}).strict().optional()}).strict(),
  activate:session.extend({lease}).strict(),pulse:session.extend({snapshot:z.unknown(),lease}).strict(),pause:session.extend({snapshot:z.unknown(),lease}).strict(),
  reset:operation.extend({variant:z.enum(['full','parts34']).optional(),attemptId:z.uuid(),lease:lease.optional(),snapshot:z.unknown().optional()}).strict(),
  submit:z.object({operationId:z.uuid(),attemptId:z.uuid(),lease,snapshot:z.unknown(),method:z.enum(['manual','timeout'])}).strict()
 };
 app.get('/api/health',wrap(async(req,res)=>{await pool.query('SELECT 1');res.json({product:'PRODUCT-LISTENING-PRACTICE-K67',ready:true});}));
 app.get('/api/config',(req,res)=>res.json({googleClientId}));
 app.get('/api/library/:lessonId',wrap(async(req,res)=>{
  res.set('Cache-Control','no-store');res.json(await service.lessonCatalog({code:lessonFor(req.params.lessonId).code}));
 }));
 app.get('/api/library/:lessonId/classes/:classId',wrap(async(req,res)=>{
  res.set('Cache-Control','no-store');res.json(await service.lessonRoster({code:lessonFor(req.params.lessonId).code,classId:z.string().regex(/^-?\d{1,19}$/).parse(req.params.classId)}));
 }));
 app.post('/api/shared-login',wrap(async(req,res)=>{
  const input=z.object({code:z.string().min(1).max(100),classId:z.string().regex(/^-?\d{1,19}$/),studentRef:z.uuid()}).strict().parse(req.body);
  res.set('Cache-Control','no-store');res.json(withJournal(await service.sharedLogin({...input,ticket:req.headers['x-izone-practice-account'],code:lessonFor(input.code).code,...(req.headers['x-izone-document']?{documentId:z.string().regex(/^[\w-]{20,150}$/).parse(req.headers['x-izone-document'])}:{})})));
 }));
 const documentContext=req=>({documentId:z.string().regex(/^[\w-]{20,150}$/).parse(req.headers['x-izone-document']),code:z.string().min(1).max(100).parse(req.headers['x-izone-assignment'])});
 app.get('/api/entry-context',wrap(async(req,res)=>{
  const input=z.object({documentId:z.string().regex(/^[\w-]{20,150}$/),code:z.string().min(1).max(100)}).strict().parse(req.query);
  res.set('Cache-Control','no-store');res.json(await service.entryContext({...input,code:input.code===CODE?CODE:lessonFor(input.code).code}));
 }));
 app.use('/api',(req,res,next)=>{
  if(!req.headers['x-izone-document']||!/^\/(?:open|login|state|result(?:\/|$)|pre-homework|begin|resume|activate|pulse|pause|reset|submit|journal-context|audio(?:\/|$))/.test(req.path))return next();
  Promise.resolve().then(()=>service.guardEntry({...documentContext(req),token:token(req),entryToken:req.body?.entryToken})).then(()=>next(),next);
 });
 const studyScope={attemptId:z.uuid().optional(),lease:lease.optional()};
 const studyInput=z.object({...studyScope,
  action:z.enum(['inspect','start','heard','draft','compare','meaning','pick','next','mini','check','summary','finish','mark','ack']),
  guided:z.boolean().optional(),item:z.number().int().min(0).max(3).optional(),
  listened:z.array(z.tuple([z.number().min(0).max(41),z.number().min(0).max(41)])).max(96).optional(),
  audioHash:z.string().regex(/^[0-9a-f]{64}$/).optional(),
  playback:z.object({source:z.enum(['pages','r2','memory','error']),reason:z.enum(['primary','offline','network','integrity','expired','decode','cache','unavailable']),ms:z.number().int().min(0).max(900000),bytes:z.number().int().min(0).max(4000000)}).strict().optional(),
  revision:z.number().int().nonnegative().optional(),choice:z.number().int().min(0).max(2).optional(),text:z.string().max(140).optional(),
  answers:z.array(z.string().regex(/^[A-F]?$/)).length(4).optional(),seek:z.number().min(0).max(45).optional(),
  marks:z.array(z.number().int().min(0).max(3)).max(2).optional()
 }).strict();
 app.post('/api/pre-homework/k67',wrap(async(req,res)=>{
  res.set('Cache-Control','no-store');
  res.json(await service.supportRequest({token:token(req),input:req.body}));
 }));
 app.post('/api/pre-homework',wrap(async(req,res)=>{
  const data=await service.study({...studyInput.parse(req.body),token:token(req)});
  res.set('Cache-Control','private, no-store').json(data);
 }));
 app.post('/api/pre-homework/audio',wrap(async(req,res)=>{
  const data=z.object({...studyScope,direct:z.boolean().optional(),id:z.enum(['0','1','2','3','cycling']),backup:z.boolean().optional()}).strict().parse(req.body);
  const clip=await service.study({...data,token:token(req)},true);
  res.set('Cache-Control','private, no-store');
  if(clip.grant&&data.direct)return res.json(clip.grant);
  res.type('audio/wav');
  if(clip.grant)return res.send(await legacyPreparationBytes(clip.grant,data.backup));
  if(clip.bytes)res.send(clip.bytes);else res.sendFile(clip.file);
 }));
 app.get('/api/audio/:attemptId',wrap(async(req,res)=>{
  const access=await service.audioAccess({token:token(req),attemptId:z.uuid().parse(req.params.attemptId)});
  const file=mediaFor(access.sha256)?.audioFile;
  if(!file)throw new ListeningError('AUDIO_UNAVAILABLE','Audio chưa sẵn sàng.',503);
  if(sendPublicAudioMetadata(req,res,access.sha256,access.r2Direct))return;
  res.set('Cache-Control','private, no-store');res.sendFile(file);
 }));
 if(recoverJournal)app.post('/api/journal-context',wrap(async(req,res)=>{
  const value=token(req);
  if(!value)throw new ListeningError('UNAUTHORIZED','Phiên học viên không còn hợp lệ.',401);
  const input=z.object({bindingIds:z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(16),
   lane:z.enum(['preferred','collector','cloud']).optional(),
   previousCloudGrants:z.array(z.object({ticket:z.string().min(1).max(8192),
    ticketId:z.uuid(),issuedAt:z.number().int().positive()}).strict()).max(16).optional()}).strict().parse(req.body);
  res.set('Cache-Control','no-store');
  res.json({contexts:await recoverJournal({...input,loadScopes:()=>service.journalScopes({token:value})})});
 }));
 for(const action of Object.keys(schemas))app.post(`/api/${action}`,wrap(async(req,res)=>{
  const input=schemas[action].parse(req.body);res.set('Cache-Control','no-store');
  const value=await service[action]({...input,token:action==='login'?req.headers['x-izone-practice-account']:token(req)});
  res.json(['login','begin','resume','reset'].includes(action)?withJournal(value):value);
 }));
 app.get('/api/state',wrap(async(req,res)=>{res.set('Cache-Control','no-store');res.json(withJournal(await service.read({token:token(req)})));}));
 app.get('/api/result/:attemptId',wrap(async(req,res)=>{
  const id=z.uuid().parse(req.params.attemptId),result=await service.result({token:token(req),attemptId:id});
  res.set('Cache-Control','no-store');res.json(withReview(result,`review-audio/${id}`));
 }));
 app.get('/api/review-audio/:attemptId',wrap(async(req,res)=>{
  const result=await service.result({token:token(req),attemptId:z.uuid().parse(req.params.attemptId)});
  sendReviewAudio(result,res,req);
 }));
 app.use('/api/teacher',(req,res,next)=>{res.set('Cache-Control','no-store');next();});
 mountTeacherProgress(app,{service:service.teacherProgress,teacherSessions,z,wrap});
 app.post('/api/teacher/login',wrap(async(req,res)=>{
  const {credential,remember}=z.object({credential:z.string().min(10).max(10000),remember:z.boolean().default(true)}).strict().parse(req.body);
  let identity;
  try{identity=await verifyGoogle(credential);}catch(error){
   // Thư viện Google có thể chứa token trong lỗi: chỉ nhận diện lỗi xác minh, không trả nội dung gốc.
   // Lỗi lấy chứng chỉ/kết nối vẫn đi qua xử lý lỗi hệ thống, không bị gọi nhầm là tài khoản sai.
   const invalidToken=/^(Wrong recipient,|Wrong number of segments in token:|Can't parse token (?:envelope|payload):|No pem found for envelope:|Invalid token signature:|No (?:issue|expiration) time in token:|(?:iat|exp) field using invalid format|Expiration time too far in future:|Token used too (?:early|late),|Invalid issuer,)/.test(error?.message||'');
   if(!invalidToken)throw error;
   throw new ListeningError('GOOGLE_IDENTITY_INVALID','Phiên đăng nhập Google không hợp lệ hoặc đã hết hạn. Hãy đăng nhập lại.',401);
  }
  if(!identity?.email_verified||!identity.email||!identity.sub)throw new ListeningError('GOOGLE_IDENTITY_INVALID','Google chưa xác minh tài khoản.',401);
  res.json(await teacherSessions.create(req,res,identity,remember));
 }));
 app.post('/api/teacher/logout',wrap(async(req,res)=>{
  if(!origins.includes(req.headers.origin)||req.headers['x-izone-csrf']!=='1')throw new ListeningError('CSRF_REJECTED','Yêu cầu đăng xuất không hợp lệ.',403);
  await teacherSessions.logout(req,res);res.json({ok:true});
 }));
 app.get('/api/teacher/result/:submissionId',wrap(async(req,res)=>{
  const identity=await teacherSessions.read(req);
  const id=z.uuid().parse(req.params.submissionId),result=await service.teacherResult({submissionId:id,email:identity.email,subject:identity.google_subject});
  await teacherSessions.refresh(req,res,identity);res.json(withReview(result,`teacher/review-audio/${id}`));
 }));
 app.get('/api/teacher/review-audio/:submissionId',wrap(async(req,res)=>{
  const identity=await teacherSessions.read(req);
  const result=await service.teacherResult({submissionId:z.uuid().parse(req.params.submissionId),email:identity.email,subject:identity.google_subject});
  await teacherSessions.refresh(req,res,identity);sendReviewAudio(result,res,req);
 }));
 app.use('/api/admin',(req,res,next)=>{
  const value=req.headers['x-listening-admin'];
  if(typeof value!=='string'||Buffer.byteLength(value)!==Buffer.byteLength(adminKey)||!timingSafeEqual(Buffer.from(value),Buffer.from(adminKey)))return next(new ListeningError('ACCESS_DENIED','Không có quyền vận hành Reading.',403));
  res.set('Cache-Control','no-store');next();
 });
 app.get('/api/admin/status',wrap(async(req,res)=>res.json(await service.operationsStatus())));
 const practiceSourceId=z.string().regex(/^[1-9][0-9]{0,19}$/);
 const practiceWriteScope=z.object({courseId:practiceSourceId,courseWorkId:practiceSourceId,
  code:z.string().regex(/^67-practice-listening_[a-z0-9_-]+$/)}).strict();
 const allowedPracticeWrites=classroomPracticeWriteScopes===null?null:
  new Set(z.array(practiceWriteScope).parse(classroomPracticeWriteScopes)
   .map(({courseId,courseWorkId,code})=>`${courseId}/${courseWorkId}/${code}`));
 function requirePracticeWriteScope({courseId,courseWorkId,code}){
  if(allowedPracticeWrites&&!allowedPracticeWrites.has(`${courseId}/${courseWorkId}/${code}`))
   throw new ListeningError('CLASSROOM_PRACTICE_WRITE_SCOPE_DISABLED','Bài Classroom này chưa được bật tự gắn link thực chiến.',403);
 }
 app.post('/api/admin/classroom-practice/assignment',wrap(async(req,res)=>{
  const id=z.string().regex(/^[1-9][0-9]{0,19}$/);
  const schema=z.object({courseId:id,courseWorkId:id,code:z.string().regex(/^67-practice-listening_[a-z0-9_-]+$/),
   templateDocumentId:z.string().regex(/^[A-Za-z0-9_-]{20,200}$/),sourceVersion:z.iso.datetime({offset:true}),
   className:z.string().trim().min(1).max(500),classroomReleaseAt:z.iso.datetime().nullable(),checkOnly:z.boolean().default(true)}).strict();
  const input=schema.parse(req.body);
  if(!input.checkOnly&&!classroomPracticeRegistrationEnabled)
    throw new ListeningError('CLASSROOM_PRACTICE_REGISTRATION_DISABLED','Chưa mở tự đăng ký bài thực chiến.',503);
  if(!input.checkOnly) requirePracticeWriteScope(input);
  res.json(await service.classroomDelivery(input));
 }));
 app.post('/api/admin/classroom-practice/copy',wrap(async(req,res)=>{
  if(!classroomPracticeRegistrationEnabled)
   throw new ListeningError('CLASSROOM_PRACTICE_REGISTRATION_DISABLED','Chưa mở tự đăng ký bài thực chiến.',503);
  const decimal=z.string().regex(/^[1-9][0-9]{0,19}$/),file=z.string().regex(/^[A-Za-z0-9_-]{20,200}$/);
  const input=z.object({courseId:decimal,courseWorkId:decimal,code:z.string().regex(/^67-practice-listening_[a-z0-9_-]+$/),
   version:z.string().min(1).max(80),templateDocumentId:file,documentId:file,tabId:z.string().regex(/^[\w.-]{1,120}$/),
   submissionId:z.string().regex(/^[\w-]{1,200}$/),googleUserId:z.string().regex(/^[1-9][0-9]{0,39}$/),
   checkOnly:z.literal(true).optional(),observedUrl:z.string().url().max(1500).optional(),boundary:z.string().regex(/^[a-f0-9]{64}$/).optional(),
   revision:z.string().min(1).max(200).optional()}).strict().parse(req.body);
  if(!input.checkOnly) requirePracticeWriteScope(input);
  res.json(await service.classroomCopy(input));
 }));
 app.post('/api/admin/register-cta',wrap(async(req,res)=>{
  if(!registerCta)throw new ListeningError('CTA_UNAVAILABLE','Chưa cấu hình đăng ký CTA.',503);
  const input=z.object({schema_version:z.enum(['course67_cta_registration_v1','course67_cta_registration_v2']),course:z.literal(67),
   doc_id:z.string().regex(/^[\w-]{20,150}$/),submission_id:z.string().min(1).max(200),
   classroom_course_id:z.string().regex(/^\d{1,30}$/),coursework_id:z.string().regex(/^\d{1,30}$/),student_id:z.string().regex(/^\d{1,30}$/),class_name:z.string().min(1).max(80),
   check_only:z.literal(true).optional()}).parse(req.body);
  res.json(await registerCta(input));
 }));
 app.post('/api/admin/shared-lesson',wrap(async(req,res)=>res.json(await service.configureSharedLesson(z.object({code:z.string().min(1).max(100),contentVersion:z.string().min(1).max(80),status:z.enum(['open','closed'])}).strict().parse(req.body)))));
 app.post('/api/admin/assignment',wrap(async(req,res)=>res.json(await service.configureAssignment(z.object({assignmentId:z.uuid(),status:z.enum(['open','closed'])}).strict().parse(req.body)))));
 app.post('/api/admin/retry-docs',wrap(async(req,res)=>res.json(await service.retryDocJob(z.object({jobId:z.uuid()}).strict().parse(req.body)))));
 app.post('/api/admin/register',wrap(async(req,res)=>{
  const input=z.object({code:z.string().min(1).max(100).optional(),classId:z.string().min(1).max(30),classCode:z.string().min(1).max(80),studentRef:z.uuid(),documentId:z.string().regex(/^[\w-]{20,150}$/),tabId:z.string().regex(/^[\w.-]{1,100}$/),contentVersion:z.string().min(1).max(80),entryToken:z.string().regex(/^[\w-]{43}$/),courseId:z.string().min(1),courseWorkId:z.string().min(1),submissionId:z.string().min(1)}).strict().parse(req.body);
  res.json(await service.register(input));
 }));
 if(staticRoot)app.use(express.static(staticRoot,{index:'index.html',dotfiles:'deny'}));
 app.use((error,req,res,next)=>{
  const requestId=uuid(),known=error instanceof ListeningError||error instanceof SupportError;
  if(error.draftDiagnostic)console.warn(JSON.stringify({event:'listening_draft_rejected',requestId,action:req.path.slice(5),code:error.code,...error.draftDiagnostic}));
  if(error.type==='entity.too.large'&&/^\/api\/(pulse|pause|resume|reset|submit)$/.test(req.path)){
   console.warn(JSON.stringify({event:'listening_draft_rejected',requestId,action:req.path.slice(5),code:'DRAFT_TOO_LARGE',requestBytes:Number.isSafeInteger(error.length)?error.length:undefined}));
   return res.status(413).json({error:{code:'DRAFT_TOO_LARGE',message:'Bản nháp vượt dung lượng máy chủ.',requestId}});
  }
  const invalid=error instanceof z.ZodError||error.type==='entity.parse.failed';
  if(!known&&!invalid)console.error(JSON.stringify({event:'reading_request_error',requestId,type:error.name}));
  const ctaDiagnostic=known&&req.path==='/api/admin/register-cta'?error.ctaDiagnostic:undefined;
  res.status(known?error.status:invalid?400:500).json({error:{code:known?error.code:invalid?'INVALID_INPUT':'INTERNAL_ERROR',message:known?error.message:invalid?'Dữ liệu gửi lên chưa hợp lệ.':'Chưa xử lý được thao tác. Hãy thử lại.',requestId,...(ctaDiagnostic?{ctaDiagnostic}:{})}});
 });
 return app;
}
