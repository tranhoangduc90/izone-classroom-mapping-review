import {config14} from './lesson14-pre.js';
import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {buildPreHomework} from './support-reader.js';
import {frozenFoodConfig} from './frozen-food.js';
import {createClassroomMappingAuthority} from './classroom-mapping-authority.js';
import {OAuth2Client,GoogleAuth} from 'google-auth-library';
import {readConfig} from './config.js';
import {createContext} from './context.js';
import {createReadingService} from './service.js';
import {createApp} from './app.js';
import {createDocsAdapter,createDocsWorker,planDocWrite} from './docs.js';
import {createOwnerVerifier,createOwnerResolver,readOwnerSource} from './owner.js';
import {createCtaRegistrar} from './cta-registration.js';
import {createSharedHomeworkResolver} from './shared-homework.js';
import {classroomPracticeSource} from './classroom-practice-source.js';
import {publisherFromEnv,verifyClassroomCopy} from './cta-confirmation-client.js';
import {startPracticeJournal,stopPracticeJournal} from './learning-journal-runtime.js';

// Nhận cấu hình riêng, kết nối kho riêng, mở API và hàng Docs. Không chạy migration lúc khởi động.
const c=readConfig();
const journalRuntime=await startPracticeJournal({productId:'reading-practice',origins:c.origins,env:process.env});
const pool=new pg.Pool({connectionString:c.READING_DATABASE_URL,max:8,connectionTimeoutMillis:5000,statement_timeout:5000});
const role=(await pool.query('SELECT current_database() AS db,current_user AS role,rolsuper FROM pg_roles WHERE rolname=current_user')).rows[0];
if(role.db!=='reading_practice_db'||role.role!=='reading_practice_app'||role.rolsuper)throw new Error('Reading requires its own non-superuser database role');
await pool.query('SELECT 1 FROM reading_practice.content LIMIT 1');
const context=createContext({url:c.READING_CONTEXT_URL,key:c.READING_CONTEXT_KEY});
await context.snapshot();
let auth;
if(c.GOOGLE_APPLICATION_CREDENTIALS)auth=await new GoogleAuth({scopes:['https://www.googleapis.com/auth/documents','https://www.googleapis.com/auth/classroom.coursework.students.readonly']}).getClient();
else{auth=new OAuth2Client(c.READING_DOCS_CLIENT_ID,c.READING_DOCS_CLIENT_SECRET);auth.setCredentials({refresh_token:c.READING_DOCS_REFRESH_TOKEN});}
const docs=createDocsAdapter(auth);
const verifyBinding=createOwnerVerifier({url:c.READING_OWNER_SOURCE_URL,key:c.READING_OWNER_SOURCE_KEY,auth,docs});
const verifyClassroomEntry=classroomPracticeSource();
const scopePath=process.env.READING_PRE_HOMEWORK_SCOPE_PATH;
const fixedClasses=(process.env.READING_PRE_HOMEWORK_CLASSES||'').split(',').map(item=>item.trim()).filter(Boolean);
function enabledPreClasses(){
 if(!scopePath)return fixedClasses;
 const scope=JSON.parse(readFileSync(scopePath,'utf8'));
 if(!Array.isArray(scope)||scope.length>150||scope.some(code=>typeof code!=='string'||!code.trim()||code.length>80))
  throw new Error('Reading Pre-homework class scope is invalid');
 return scope;
}
enabledPreClasses();
const classes={has:classCode=>enabledPreClasses().includes(classCode)};
const lesson14=config14(process.env);
const frozenFood=frozenFoodConfig({
 scopePath:process.env.READING_FROZEN_FOOD_SCOPE_PATH,
 packPath:process.env.READING_FROZEN_FOOD_PACK_PATH
});
let preHomework,supportPool,mappingPool;
if(scopePath||fixedClasses.length||frozenFood||lesson14) {
 if(!process.env.READING_PRE_HOMEWORK_SUPPORT_DATABASE_URL||!process.env.READING_PRE_HOMEWORK_MAPPING_DATABASE_URL)
  throw new Error('Reading Pre-homework requires scoped database readers');
 supportPool=new pg.Pool({connectionString:process.env.READING_PRE_HOMEWORK_SUPPORT_DATABASE_URL,max:2,connectionTimeoutMillis:2500,statement_timeout:2500,allowExitOnIdle:true});
 mappingPool=new pg.Pool({connectionString:process.env.READING_PRE_HOMEWORK_MAPPING_DATABASE_URL,max:2,connectionTimeoutMillis:2500,statement_timeout:2500,allowExitOnIdle:true});
 const pack=scopePath||fixedClasses.length?JSON.parse(await readFile(process.env.READING_PRE_HOMEWORK_PACK_PATH,'utf8')):null;
 if(pack&&(!pack.version||!pack.contentVersion||typeof pack.document!=='string'||pack.vocabulary?.length!==6||pack.practice?.length!==4))
  throw new Error('Reading Pre-homework deployment configuration is invalid');
 await supportPool.query('SELECT erp_course_class_id,erp_student_contact_id,decision FROM assessment_support.k67_effective_classification LIMIT 0');
 const mappingAuthority=createClassroomMappingAuthority({pool:mappingPool});
 await mappingAuthority.ready();
 await pool.query('SELECT marks FROM reading_practice.pre_homework_progress LIMIT 0');
 preHomework=buildPreHomework({pool,supportPool,mappingAuthority,context,pack,activeClasses:classes,lesson14,frozenFood,mappingPool,
  report:entry=>console.info(JSON.stringify(entry))});
}
const service=createReadingService({pool,context,preHomework,pageBase:c.READING_PAGE_BASE,resolveCurrentOwner:input=>readOwnerSource({url:c.READING_OWNER_SOURCE_URL,key:c.READING_OWNER_SOURCE_KEY},input),verifyBinding,verifyClassroomEntry,journal:journalRuntime?.metadata});
const registerCta=createCtaRegistrar({pool,service,context,docs,entryKey:c.READING_ADMIN_KEY,resolveOwner:createOwnerResolver({url:c.READING_OWNER_SOURCE_URL,key:c.READING_OWNER_SOURCE_KEY}),contentVersion:'legacy-unused',
 pageBase:c.READING_PAGE_BASE,verifyClassroomCopy:verifyClassroomCopy(auth),
 publishPending:publisherFromEnv(process.env,{product:'reading-practice',docs,planWrite:planDocWrite})});
const verifier=new OAuth2Client(c.READING_GOOGLE_CLIENT_ID);
const app=createApp({pool,service,registerCta,origins:c.origins,googleClientId:c.READING_GOOGLE_CLIENT_ID,adminKey:c.READING_ADMIN_KEY,journal:journalRuntime?.intake,
 verifyGoogle:async credential=>(await verifier.verifyIdToken({idToken:credential,audience:c.READING_GOOGLE_CLIENT_ID})).getPayload()});
const resolveSharedHomework=createSharedHomeworkResolver({url:c.READING_OWNER_SOURCE_URL,key:c.READING_OWNER_SOURCE_KEY,auth,docs});
const sharedDocsConfig=process.env.READING_PRACTICE_SHARED_DOCS_CONFIG;
const sharedDocs=sharedDocsConfig?await (await import('/opt/izone-docs-write/leased-practice.js')).loadLeasedPracticeWriter(
 sharedDocsConfig,{Pool:pg.Pool,pool,product:'reading-practice'}):null;
const worker=createDocsWorker({pool,docs,resolveSharedHomework,journal:journalRuntime?.metadata,sharedDocs,verifyClassroomDocument:verifyClassroomEntry});
let stopping=false;
const workerLoop=async()=>{while(!stopping){try{await worker.once();}catch(error){console.error(JSON.stringify({event:'reading_docs_worker_error',type:error.name}));}await new Promise(resolve=>setTimeout(resolve,1000));}};
const workerDone=workerLoop();
const server=app.listen(c.READING_PORT,'0.0.0.0',()=>console.log(JSON.stringify({event:'reading_started',port:c.READING_PORT})));
async function stop(){if(stopping)return;stopping=true;await new Promise(resolve=>server.close(resolve));await workerDone;await stopPracticeJournal(journalRuntime);await sharedDocs?.close();await Promise.all([supportPool?.end(),mappingPool?.end(),pool.end()]);}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
