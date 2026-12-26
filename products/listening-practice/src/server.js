import {loadListeningPreparation} from './listening-preparation.js';
import {readFile} from 'node:fs/promises';
import {hash} from './domain.js';
import crypto from 'node:crypto';
import pg from 'pg';
import {OAuth2Client,GoogleAuth} from 'google-auth-library';
import {readConfig} from './config.js';
import {createContext} from './context.js';
import {createListeningService} from './service.js';
import {createApp} from './app.js';
import {createDocsAdapter,createDocsWorker,planDocWrite} from './docs.js';
import {createOwnerVerifier,createOwnerResolver,readOwnerSource} from './owner.js';
import {createCtaRegistrar} from './cta-registration.js';
import {loadReview} from './review.js';
import {loadMediaCatalog} from './media-catalog.js';
import {createSharedHomeworkResolver} from './shared-homework.js';
import {classroomPracticeSource} from './classroom-practice-source.js';
import {publisherFromEnv,verifyClassroomCopy} from './cta-confirmation-client.js';
import {startPracticeJournal,stopPracticeJournal} from './learning-journal-runtime.js';

// Nhận cấu hình riêng, kết nối kho riêng, mở API và hàng Docs. Không chạy migration lúc khởi động.
const c=readConfig();
const journalRuntime=await startPracticeJournal({productId:'listening-practice',origins:c.origins,env:process.env});
const pool=new pg.Pool({connectionString:c.LISTENING_DATABASE_URL,max:8,connectionTimeoutMillis:5000,statement_timeout:5000});
const role=(await pool.query('SELECT current_database() AS db,current_user AS role,rolsuper FROM pg_roles WHERE rolname=current_user')).rows[0];
if(role.db!=='listening_practice_db'||role.role!=='listening_practice_app'||role.rolsuper)throw new Error('Reading requires its own non-superuser database role');
await pool.query('SELECT 1 FROM listening_practice.content LIMIT 1');
const context=createContext({url:c.LISTENING_CONTEXT_URL,key:c.LISTENING_CONTEXT_KEY});
await context.snapshot();
let auth;
if(c.GOOGLE_APPLICATION_CREDENTIALS)auth=await new GoogleAuth({scopes:['https://www.googleapis.com/auth/documents','https://www.googleapis.com/auth/classroom.coursework.students.readonly']}).getClient();
else{auth=new OAuth2Client(c.LISTENING_DOCS_CLIENT_ID,c.LISTENING_DOCS_CLIENT_SECRET);auth.setCredentials({refresh_token:c.LISTENING_DOCS_REFRESH_TOKEN});}
const docs=createDocsAdapter(auth);
const verifyBinding=createOwnerVerifier({url:c.LISTENING_OWNER_SOURCE_URL,key:c.LISTENING_OWNER_SOURCE_KEY,auth,docs});
const verifyClassroomEntry=classroomPracticeSource();
const preHomework=await loadListeningPreparation({context,Pool:pg.Pool});
const service=createListeningService({pool,context,preHomework,pageBase:c.LISTENING_PAGE_BASE,resolveCurrentOwner:input=>readOwnerSource({url:c.LISTENING_OWNER_SOURCE_URL,key:c.LISTENING_OWNER_SOURCE_KEY},input),verifyBinding,verifyClassroomEntry,journal:journalRuntime?.metadata});
const registerCta=createCtaRegistrar({pool,service,context,docs,entryKey:c.LISTENING_ADMIN_KEY,
 resolveOwner:createOwnerResolver({url:c.LISTENING_OWNER_SOURCE_URL,key:c.LISTENING_OWNER_SOURCE_KEY}),
 pageBase:c.LISTENING_PAGE_BASE,verifyClassroomCopy:verifyClassroomCopy(auth),
 publishPending:publisherFromEnv(process.env,{product:'listening-practice',docs,planWrite:planDocWrite}),
 contentVersion:'cam19-t3-p3-approved-20261014-v1'});
const verifier=new OAuth2Client(c.LISTENING_GOOGLE_CLIENT_ID);
const audioHash=crypto.createHash('sha256').update(await readFile(c.LISTENING_AUDIO_FILE)).digest('hex');
const review=await loadReview(c.LISTENING_REVIEW_FILE,audioHash);
const mediaCatalog=await loadMediaCatalog(c.LISTENING_MEDIA_CATALOG);
if(preHomework)Object.assign(mediaCatalog,await loadMediaCatalog(process.env.LISTENING_PRE_HOMEWORK_DIR+'/media.json'));
if(process.env.K67_SUPPORT_MEDIA)Object.assign(mediaCatalog,await loadMediaCatalog(process.env.K67_SUPPORT_MEDIA));
const app=createApp({pool,service,registerCta,review,mediaCatalog,audioFile:c.LISTENING_AUDIO_FILE,audioHash,origins:c.origins,googleClientId:c.LISTENING_GOOGLE_CLIENT_ID,adminKey:c.LISTENING_ADMIN_KEY,journal:journalRuntime?.intake,
 verifyGoogle:async credential=>(await verifier.verifyIdToken({idToken:credential,audience:c.LISTENING_GOOGLE_CLIENT_ID})).getPayload()});
const resolveSharedHomework=createSharedHomeworkResolver({url:c.LISTENING_OWNER_SOURCE_URL,key:c.LISTENING_OWNER_SOURCE_KEY,auth,docs});
const sharedDocsConfig=process.env.LISTENING_PRACTICE_SHARED_DOCS_CONFIG;
const sharedDocs=sharedDocsConfig?await (await import('/opt/izone-docs-write/leased-practice.js')).loadLeasedPracticeWriter(
 sharedDocsConfig,{Pool:pg.Pool,pool,product:'listening-practice'}):null;
const worker=createDocsWorker({pool,docs,resolveSharedHomework,journal:journalRuntime?.metadata,sharedDocs,verifyClassroomDocument:verifyClassroomEntry});
let stopping=false;
const workerLoop=async()=>{while(!stopping){try{await worker.once();}catch(error){console.error(JSON.stringify({event:'reading_docs_worker_error',type:error.name}));}await new Promise(resolve=>setTimeout(resolve,1000));}};
const workerDone=workerLoop();
const server=app.listen(c.LISTENING_PORT,'0.0.0.0',()=>console.log(JSON.stringify({event:'reading_started',port:c.LISTENING_PORT})));
async function stop(){if(stopping)return;stopping=true;await new Promise(resolve=>server.close(resolve));await workerDone;await stopPracticeJournal(journalRuntime);await sharedDocs?.close();await pool.end();}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
