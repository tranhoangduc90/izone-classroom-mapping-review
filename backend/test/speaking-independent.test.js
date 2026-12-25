const proofFetch=async()=>({ok:true,json:()=>({verified:true})});
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import request from 'supertest';
import { createIndependentSpeaking } from '../src/speaking-independent.js';
import { createIndependentApp } from '../src/speaking-independent-server.js';
import { runSpeakingCheckJob } from '../src/speaking-check-worker.js';
import { checkSubmission } from '../src/speaking-checker.js';
import { checkObjectSubmission } from '../src/speaking-object-checker.js';
import { runPracticeCheckJob,runPracticeAnalysisJob } from '../src/speaking-practice-worker.js';
import { createIndependentDocuments,validateIndependentDocument,writeIndependentDocument } from '../src/speaking-independent-documents.js';
import { planSpeakingCopyCta } from '../src/speaking-classroom-copies.js';
import { createSpeakingTeacherProgress } from '../src/speaking-teacher-progress.js';
import { performance } from 'node:perf_hooks';
import {createSpeakingProgressDocsWorker} from '../src/speaking-progress-docs.js';
import { createNativeIndependentReceiptWriter } from '../src/speaking-native-docs.js';

const ref='60000000-0000-4000-8000-000000000006';
const code='67-speaking-ly_do_hanh_vi';
const exercise=n=>`60000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const url=n=>`https://chatgpt.com/share/${String(n).padStart(32,'0')}`;
const fingerprint=n=>String(n).repeat(64).slice(0,64);
const template={assignmentCode:code,title:'Lesson 6',lesson:6,requiredPracticeCount:2,doctorEnabled:true,digest:'a'.repeat(64),
  parts:[{part_key:'benefit_harm',min_questions:0},{part_key:'reason_action',min_questions:2},{part_key:'freestyle',min_questions:1}]};

test('100 HV gửi link trước nộp và 10 cửa sổ GV trên PostgreSQL native, không gọi AI',
 {skip:!process.env.SPEAKING_NATIVE_TEST_DATABASE_URL,timeout:60000},async t=>{
 const f=await fixture({start:false});t.after(()=>f.db.close());
 const members=Array.from({length:100},(_,i)=>({student_ref:exercise(100+i),name:'Học viên tải giả '+i}));
 const original=f.source.context;
 f.source.context=async input=>{
  const data=await original({...input,studentRef:undefined});
  const member=input.studentRef?members.find(row=>row.student_ref===input.studentRef):null;
  assert.ok(!input.studentRef||member);
  return {...data,students:members,selectionStudents:members,member};
 };
 f.source.legacyProgress=async()=>({students:[]});
 const teacher=createSpeakingTeacherProgress({pool:f.pool,source:f.source}),app=createIndependentApp({accountFetch:proofFetch,service:f.service,teacher});
 const prefix='/api/speaking-homework-independent',timing={student:[],teacher:[]};
 const post=async(index,path,input)=>{const start=performance.now();const response=await request(app).post(prefix+path).set("Authorization","Bearer "+"t".repeat(43))
  .set('X-Forwarded-For','192.0.2.'+(1+Math.floor(index/25))).send(input);timing.student.push(performance.now()-start);
  assert.ok([200,202].includes(response.status),path+': '+response.body.error);return response.body;};
 const get=async path=>{const start=performance.now();const response=await request(app).get(prefix+path).set('Cookie','teacher=allowed')
  .set('X-Forwarded-For','192.0.2.10');timing.teacher.push(performance.now()-start);assert.equal(response.status,200,response.body.error);return response.body;};
 const work=members.map(async(member,index)=>{
  const response=await post(index,'/session/start-selected',{assignmentCode:code,classCode:'IC2304',studentRef:member.student_ref,identityConfirmed:true});
  const identity={accessToken:response.session.accessToken,studentRef:member.student_ref};
  await post(index,'/checks/request',{...identity,part:'benefit_harm',url:url(1000+index)});
  await post(index,'/open',identity);
 });
 const readers=Array.from({length:10},async()=>{for(let i=0;i<3;i++){
  const list=await get('/teacher/progress/students?'+new URLSearchParams({assignmentCode:code,classCode:'IC2304'}));
  assert.equal(list.students.length,100);const unit=list.students.flatMap(student=>student.units)[0];
  if(unit)await get('/teacher/progress/units/'+unit.id);
 }});
 const settled=await Promise.allSettled([...work,...readers]);assert.deepEqual(settled.filter(row=>row.status==='rejected').map(row=>String(row.reason)),[]);
 const final=await get('/teacher/progress/students?'+new URLSearchParams({assignmentCode:code,classCode:'IC2304'}));
 assert.equal(final.students.filter(row=>row.units.some(unit=>unit.sentLinks===1)).length,100);
 for(const [index,member]of members.entries()){
  const unit=final.students.find(row=>row.studentRef===member.student_ref).units[0];
  const detail=await teacher.detail({id:unit.id},{cookie:'teacher=allowed'});
  assert.equal(detail.links[0].url,url(1000+index));
 }
 assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.receipt')).rows[0].n,0);
 assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.job')).rows[0].n,0);
 const stat=rows=>{const sorted=[...rows].sort((a,b)=>a-b);return{requests:rows.length,p95ms:Math.round(sorted[Math.ceil(sorted.length*.95)-1]),maxMs:Math.round(sorted.at(-1))};};
 t.diagnostic(JSON.stringify({environment:'local-HTTP-native-PostgreSQL-pool8',students:100,teacherReaders:10,
  simulatedNetworks:4,studentsPerNetwork:25,student:stat(timing.student),teacher:stat(timing.teacher),externalCalls:0,audioDownloads:0}));
});

async function fixture({start=true,recommendations=[],unapproved=false,templates=[template]}={}) {
  let db,nativePool;
  if(process.env.SPEAKING_NATIVE_TEST_DATABASE_URL) {
    const url=new URL(process.env.SPEAKING_NATIVE_TEST_DATABASE_URL);
    assert.match(url.pathname,/^\/speaking_independent_fixture_[a-z0-9_]+$/);
    nativePool=new pg.Pool({connectionString:url.href,max:8});
    await nativePool.query('DROP SCHEMA IF EXISTS speaking_independent CASCADE; DROP SCHEMA IF EXISTS speaking_homework CASCADE; DROP SCHEMA IF EXISTS mapping CASCADE');
    db={exec:sql=>nativePool.query(sql),query:(sql,params)=>nativePool.query(sql,params),close:()=>nativePool.end()};
  }else db=new PGlite();
  await db.exec(`CREATE SCHEMA mapping;
    CREATE TABLE mapping.classroom_course_mapping(erp_course_class_id bigint PRIMARY KEY);
    CREATE TABLE mapping.student_mapping_review(public_id uuid PRIMARY KEY);
    CREATE SCHEMA speaking_homework;
    CREATE TABLE speaking_homework.assignment_template(page_path text CONSTRAINT assignment_template_page_path_check CHECK(page_path='lesson-6.html'));
    DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='speaking_homework_api') THEN CREATE ROLE speaking_homework_api; END IF; END $$;`);
  for(const name of ['202609270001_speaking_homework_candidate.sql','202609290003_speaking_lesson4_practice.sql'])
    await db.exec(await readFile(new URL(`../ops/migrations/${name}`,import.meta.url),'utf8'));
  // Live còn khóa hội thoại nguồn legacy; migration phải giữ cả loại nguồn lịch sử này.
  await db.exec("ALTER TABLE speaking_homework.conversation_claim DROP CONSTRAINT conversation_claim_source_kind_check, ADD CONSTRAINT conversation_claim_source_kind_check CHECK(source_kind IN ('homework','practice','legacy'))");
  await db.exec(await readFile(new URL('../ops/migrations/202610080530_speaking_independent_intake.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../ops/migrations/202611030102_speaking_unmatched_sources.sql',import.meta.url),'utf8'));
  for(const name of ['202610250930_speaking_progress_docs.sql','202610250931_speaking_independent_progress_docs.sql'])
    await db.exec(await readFile(new URL('../ops/migrations/'+name,import.meta.url),'utf8'));
  await db.exec(`CREATE TABLE speaking_independent.conversation_snapshot(link_id uuid PRIMARY KEY,original_fingerprint text,fingerprint text,messages jsonb,source text DEFAULT 'accepted',recovery_job_id uuid)`);
  await db.exec(await readFile(new URL('../ops/migrations/202612070003_speaking_review_snapshot.sql',import.meta.url),'utf8'));
  const query=async(sql,params)=>{const r=await db.query(sql,params);return {...r,rowCount:r.rowCount??r.rows.length};};
  const pool=nativePool||{query,async connect(){return {query,release(){}};}};
  let active=true;
  const source={async context(i){
    const template=templates.find(candidate=>candidate.assignmentCode===i.assignmentCode);
    if(!template) throw Object.assign(new Error('Mã cũ'),{code:'UNSUPPORTED_ASSIGNMENT'});
    const classes=[{class_id:1293,class_code:'IC2304',course_id:'826336470852'}];
    const exercises=[{id:exercise(1),title:'Bài một',exercise_url:'https://example.invalid/1'},{id:exercise(2),title:'Bài hai',exercise_url:'https://example.invalid/2'}];
    if(!i.classCode) return {template,classes,exercises};
    if(i.classCode!=='IC2304'||(i.studentRef&&(i.studentRef!==ref||!active))) throw Object.assign(new Error('Hồ sơ không hoạt động'),{code:'STUDENT_NOT_ACTIVE'});
    return {template,scope:classes[0],students:[{student_ref:ref,name:'Học viên fixture',google_user_id:'fixture-user'}],member:i.studentRef?{student_ref:ref,name:'Học viên fixture'}:null,
      selectionStudents:active?[{student_ref:ref,name:'Học viên fixture'},...(unapproved?[{student_ref:exercise(88),name:'Tên ERP chưa ghép'}]:[])]:[],
      exercises,recommendations};},
    async teacher(_class,headers){return headers.cookie==='teacher=allowed';}};
  const service=createIndependentSpeaking({pool,source,accessSecret:'fixture-secret-32-characters-long-only',progressDocsEnabled:true});
  const session=start?await service.startSelected({assignmentCode:code,classCode:'IC2304',studentRef:ref}):null;
  const identity=session?{accessToken:session.accessToken,studentRef:ref}:null;
  return {db,pool,service,session,identity,source,drop:()=>{active=false;}};
}

test('the same main Share can be checked again after exhausted technical retries without duplicating an active retry',async()=>{
  const f=await fixture();try{
    const input={...f.identity,part:'reason_action',rawUrl:url(41)};
    const first=await f.service.requestCheck(input);
    await f.pool.query("UPDATE speaking_independent.job SET status='failed',attempts=4,last_error='AI_EVIDENCE_REFERENCE_INVALID' WHERE link_id=$1",[first.id]);
    const processing=(await f.service.open(f.identity)).links.find(l=>l.id===first.id);
    assert.equal(processing.retryable,false);
    assert.equal(processing.check_status,'pending');
    assert.equal((await f.service.requestCheck(input)).id,first.id);
    await f.pool.query("UPDATE speaking_independent.job SET status='review',attempts=5 WHERE link_id=$1",[first.id]);
    const opened=await f.service.open(f.identity);
    assert.equal(opened.links.find(l=>l.id===first.id).retryable,true);
    assert.match(opened.links.find(l=>l.id===first.id).evidence?.checkMessage||'',/dẫn chứng.*cùng link/i);
    const next=await f.service.requestCheck(input);
    assert.notEqual(next.id,first.id);
    assert.equal((await f.service.requestCheck(input)).id,next.id);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.job WHERE kind=$1',[ 'check_main' ])).rows[0].n,2);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.receipt')).rows[0].n,0);
    assert.equal((await f.pool.query('SELECT status FROM speaking_independent.job WHERE link_id=$1',[first.id])).rows[0].status,'review');
  }finally{await f.db.close();}
});

test('the same practice Share recovers exhausted checks while accepted and in-flight work remain idempotent',async()=>{
  const f=await fixture();try{
    const input={...f.identity,slot:1,exerciseId:exercise(1),rawUrl:url(42)};
    const first=await f.service.requestPracticeCheck(input);
    assert.equal((await f.service.requestPracticeCheck(input)).id,first.id);
    await f.pool.query("UPDATE speaking_independent.job SET status='review',attempts=5,last_error='PRACTICE_AI_EVIDENCE_INVALID' WHERE link_id=$1",[first.id]);
    const failed=(await f.service.open(f.identity)).practiceLinks[0];
    assert.equal(failed.retryable,true);
    assert.match(failed.evidence?.checkMessage||'',/dẫn chứng.*cùng link/i);
    const next=await f.service.requestPracticeCheck(input);
    assert.notEqual(next.id,first.id);
    await f.pool.query("UPDATE speaking_independent.link SET status='accepted',check_code=NULL WHERE id=$1",[next.id]);
    assert.equal((await f.service.requestPracticeCheck(input)).id,next.id);
    assert.equal((await f.service.open(f.identity)).practiceLinks[0].retryable,false);
    await assert.rejects(f.service.requestPracticeCheck({...input,studentRef:exercise(99)}));
  }finally{await f.db.close();}
});

test('native PostgreSQL: twenty concurrent retries create one new check and preserve accepted links',
  {skip:!process.env.SPEAKING_NATIVE_TEST_DATABASE_URL,timeout:60000},async()=>{
  const f=await fixture();try{
    const accepted=await f.service.requestCheck({...f.identity,part:'benefit_harm',rawUrl:url(601)});
    const input={...f.identity,part:'reason_action',rawUrl:url(602)};
    const first=await f.service.requestCheck(input);
    await f.pool.query("UPDATE speaking_independent.job SET status='review',attempts=5,last_error='CONTENT_CHECK_UNAVAILABLE' WHERE link_id=$1",[first.id]);
    const responses=await Promise.all(Array.from({length:20},()=>f.service.requestCheck(input)));
    assert.equal(new Set(responses.map(r=>r.id)).size,1);
    assert.notEqual(responses[0].id,first.id);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM speaking_independent.link WHERE part='reason_action'")).rows[0].n,2);
    assert.equal((await f.pool.query('SELECT status FROM speaking_independent.link WHERE id=$1',[accepted.id])).rows[0].status,'accepted');
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.receipt')).rows[0].n,0);
  }finally{await f.db.close();}
});

test('a submitted receipt is preserved while the same extra-practice Share gets one retry in its original slot',async()=>{
  const f=await fixture();try{
    await f.pool.query("UPDATE speaking_independent.work_unit SET status='submitted',submitted_at=now() WHERE id=$1",[f.session.workUnitId]);
    const receipt=(await f.pool.query('INSERT INTO speaking_independent.receipt(work_unit_id) VALUES($1) RETURNING id',[f.session.workUnitId])).rows[0].id;
    await assert.rejects(f.service.requestCheck({...f.identity,part:'reason_action',rawUrl:url(610)}));
    const input={...f.identity,slot:null,exerciseId:exercise(1),rawUrl:url(611)};
    const first=await f.service.requestPracticeCheck(input);
    await f.pool.query("UPDATE speaking_independent.job SET status='review',attempts=5,last_error='PRACTICE_CHECK_ERROR' WHERE link_id=$1",[first.id]);
    const retry=await f.service.requestPracticeCheck(input);
    assert.notEqual(retry.id,first.id);
    assert.equal((await f.service.requestPracticeCheck(input)).id,retry.id);
    assert.deepEqual((await f.pool.query('SELECT DISTINCT slot FROM speaking_independent.link')).rows,[{slot:3}]);
    assert.equal((await f.pool.query('SELECT id FROM speaking_independent.receipt WHERE work_unit_id=$1',[f.session.workUnitId])).rows[0].id,receipt);
  }finally{await f.db.close();}
});

test('independent syncs an accepted part before submission and recovers lost Google acknowledgement',async()=>{
  const f=await fixture();try{
    const id=f.session.workUnitId,documentId='progress-fixture-doc';
    await f.pool.query("UPDATE speaking_independent.work_unit SET document_id=$2,tab_id='t.0' WHERE id=$1",[id,documentId]);
    await f.service.requestCheck({...f.identity,part:'benefit_harm',rawUrl:url(700)});
    let text='',link='',writes=0;
    const get=async()=>({documentId,revisionId:'revision-'+writes,tabs:[{tabProperties:{tabId:'t.0'},documentTab:{body:{content:[
      {paragraph:{elements:[{textRun:{content:code+'\n'}}]}},
      {table:{tableRows:[{tableCells:[{content:[{paragraph:{elements:[{textRun:{content:'TÌNH TRẠNG NỘP BÀI SPEAKING\n'}}]}}]}]},
        {tableCells:[{content:[{paragraph:{elements:[{startIndex:100,endIndex:101+text.length,textRun:{content:text+'\n',textStyle:{link:{url:link}}}}]}}]}]}]}}
    ]}}}]});
    const worker=createSpeakingProgressDocsWorker({pool:f.pool,schema:'speaking_independent',gateway:{get,async write(_id,body){
      writes++;text=body.requests.find(r=>r.insertText).insertText.text;
      link=body.requests.find(r=>r.updateTextStyle?.textStyle?.link).updateTextStyle.textStyle.link.url;
      throw new Error('NETWORK_ACK_LOST');
    }}});
    await worker.once(id);
    let row=(await f.pool.query('SELECT * FROM speaking_independent.doc_progress WHERE unit_id=$1',[id])).rows[0];
    assert.equal(row.status,'pending');assert.match(row.payload.text,/1\/5 phần/);assert.equal(row.payload.receiptId,null);
    await f.pool.query('UPDATE speaking_independent.doc_progress SET available_at=now() WHERE unit_id=$1',[id]);
    await worker.once(id);
    row=(await f.pool.query('SELECT * FROM speaking_independent.doc_progress WHERE unit_id=$1',[id])).rows[0];
    assert.equal(row.status,'verified');assert.equal(writes,1);
    assert.equal((await f.service.open(f.identity)).docsProgress.status,'verified');
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_independent.receipt')).rows[0].n,0);
  }finally{await f.db.close();}
});

test('read-only progress waits for edit access without a write or acknowledgement and can recover after edit access returns',async()=>{
  const f=await fixture();try{
    const id=f.session.workUnitId,documentId='read-only-progress-doc';
    await f.pool.query("UPDATE speaking_independent.work_unit SET document_id=$2,tab_id='t.0' WHERE id=$1",[id,documentId]);
    await f.service.requestCheck({...f.identity,part:'benefit_harm',rawUrl:url(701)});
    const before=(await f.pool.query('SELECT * FROM speaking_independent.doc_progress WHERE unit_id=$1',[id])).rows[0];
    let writable=false,writes=0,text='',link='';
    const get=async()=>({documentId,...(writable?{revisionId:'current-revision'}:{}),tabs:[{tabProperties:{tabId:'t.0'},documentTab:{body:{content:[
      {paragraph:{elements:[{textRun:{content:code+'\n'}}]}},
      {table:{tableRows:[{tableCells:[{content:[{paragraph:{elements:[{textRun:{content:'TÌNH TRẠNG NỘP BÀI SPEAKING\n'}}]}}]}]},
        {tableCells:[{content:[{paragraph:{elements:[{startIndex:100,endIndex:101+text.length,textRun:{content:text+'\n',textStyle:{link:{url:link}}}}]}}]}]}]}}
    ]}}}]});
    const worker=createSpeakingProgressDocsWorker({pool:f.pool,schema:'speaking_independent',gateway:{get,async write(_id,body){
      writes++;assert.equal(body.writeControl.requiredRevisionId,'current-revision');
      text=body.requests.find(r=>r.insertText).insertText.text;
      link=body.requests.find(r=>r.updateTextStyle?.textStyle?.link).updateTextStyle.textStyle.link.url;
    }}});
    await worker.once(id);
    const waiting=(await f.pool.query('SELECT * FROM speaking_independent.doc_progress WHERE unit_id=$1',[id])).rows[0];
    assert.equal(waiting.status,'pending');assert.equal(waiting.error_code,'DOC_WRITE_UNAVAILABLE');assert.equal(writes,0);
    for(const key of ['sequence','applied_sequence','last_text','last_link','attempt_text','attempt_link','payload'])assert.deepEqual(waiting[key],before[key]);
    writable=true;
    await f.pool.query("UPDATE speaking_independent.doc_progress SET available_at=now() WHERE unit_id=$1",[id]);
    await worker.once(id);
    const synced=(await f.pool.query('SELECT * FROM speaking_independent.doc_progress WHERE unit_id=$1',[id])).rows[0];
    assert.equal(synced.status,'verified');assert.equal(synced.error_code,null);assert.equal(synced.applied_sequence,before.sequence);assert.equal(writes,1);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_independent.receipt')).rows[0].n,0);
  }finally{await f.db.close();}
});

test('final Docs jobs wait without consuming retries, including when new enrollment is disabled',async()=>{
  const f=await fixture();try{
    const id=f.session.workUnitId;
    await f.pool.query("UPDATE speaking_independent.work_unit SET document_id='wait-fixture-doc',tab_id='t.0' WHERE id=$1",[id]);
    for(const [part,n]of [['benefit_harm',1],['reason_action',2],['freestyle',3]])await f.service.requestCheck({...f.identity,part,rawUrl:url(800+n)});
    for(let slot=1;slot<=2;slot++)await f.service.requestPracticeCheck({...f.identity,slot,exerciseId:exercise(slot),rawUrl:url(810+slot)});
    const links=(await f.pool.query('SELECT id FROM speaking_independent.link ORDER BY created_at,id')).rows;
    for(const [i,l]of links.entries())await f.pool.query("UPDATE speaking_independent.link SET status='accepted',question_count=2,fingerprint=$2 WHERE id=$1",[l.id,fingerprint(i+1)]);
    await f.pool.query("UPDATE speaking_independent.job SET status='done'");
    const receipt=await f.service.finish(f.identity);
    await f.pool.query("UPDATE speaking_independent.job SET status='done' WHERE kind<>'write_doc'");
    for(let i=0;i<7;i++)assert.equal(await f.service.claimJob(),null);
    const old=createIndependentSpeaking({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',progressDocsEnabled:false});
    assert.equal(await old.claimJob(),null);
    const job=(await f.pool.query("SELECT attempts,status FROM speaking_independent.job WHERE kind='write_doc'")).rows[0];
    assert.equal(job.attempts,0);assert.equal(job.status,'pending');
    await f.pool.query("UPDATE speaking_independent.doc_progress SET status='verified',applied_sequence=sequence");
    assert.equal((await old.claimJob()).kind,'write_doc');
    assert.equal((await old.open(f.identity)).receipt.id,receipt.id);
  }finally{await f.db.close();}
});

test('native Lesson 6 receipt binds the active lease to the document and preserves the independent link', async () => {
  const f = await fixture();
  try {
    await f.db.exec(await readFile(new URL('../ops/migrations/202611200225_speaking_docs_attempt.sql', import.meta.url), 'utf8'));
    const unit = f.session.workUnitId;
    await f.pool.query("UPDATE speaking_independent.work_unit SET document_id='fixture-native-docs',tab_id='t.0' WHERE id=$1", [unit]);
    await f.pool.query('INSERT INTO speaking_independent.receipt(work_unit_id) VALUES($1)', [unit]);
    await f.pool.query("INSERT INTO speaking_independent.job(work_unit_id,kind,dedupe_key) VALUES($1,'write_doc','native-docs-fixture')", [unit]);
    const job = await f.service.claimJob();
    assert.equal(job.kind, 'write_doc');
    const document = { documentId: job.u.document_id, revisionId: 'before-write', tabs: [{ tabProperties: { tabId: 't.0' },
      documentTab: { body: { content: [{ table: { tableRows: [
        { tableCells: [{ content: [{ paragraph: { elements: [{ textRun: { content: 'TÌNH TRẠNG NỘP BÀI SPEAKING\n' } }] } }] }] },
        { tableCells: [{ content: [{ startIndex: 160, paragraph: { elements: [{ startIndex: 160, endIndex: 161, textRun: { content: '\n' } }] } }] }] },
      ] } }] } } }] };
    const write = createNativeIndependentReceiptWriter({ pool: f.pool, execute: async (input, services) => {
      await services.verifySource(input);
      assert.equal(await services.verify(document), false);
      const patch = await services.plan(document);
      const link = patch.requests.find(r => r.updateTextStyle).updateTextStyle.textStyle.link.url;
      assert.equal(new URL(link).searchParams.get('system'), 'independent');
      assert.equal(new URL(link).searchParams.get('receipt'), job.receipt_id);
      const { text } = patch.requests[0].insertText;
      await services.recordAttempt({ input, accountRole: 'primary', revisionId: document.revisionId });
      const content = document.tabs[0].documentTab.body.content[0].table.tableRows[1].tableCells[0].content[0].paragraph;
      content.elements = [{ startIndex: 160, endIndex: 160 + text.length + 1, textRun: { content: text + '\n', textStyle: { link: { url: link } } } }];
      await services.recordVerified({ document: { ...document, revisionId: 'after-write' } });
      return { readback: true };
    } });
    await assert.rejects(write(f.service, { ...job, owner: '60000000-0000-4000-8000-000000000009' }), { code: 'STALE_JOB' });
    await assert.rejects(write(f.service, { ...job, u: { ...job.u, tab_id: 'wrong' } }), /DOC_IDENTITY_MISMATCH/);
    await writeIndependentDocument({ ...f.service, progressDocsEnabled: true }, job,
      { get() { throw Error('LEGACY_GATEWAY_CALLED'); } }, write);
    const { rows: [saved] } = await f.pool.query('SELECT status,result FROM speaking_independent.job WHERE id=$1', [job.job_id]);
    assert.equal(saved.status, 'done');
    assert.equal(saved.result.revisionId, 'after-write');
  } finally { await f.db.close(); }
});

test('Lesson 6 mở lớp và phiên khi không có assignment hoặc bản Docs',async()=>{
  const f=await fixture();try{
    assert.equal((await f.service.classes({assignmentCode:code}))[0].ready,true);
    assert.equal(f.session.documentId,null);assert.ok(f.session.workUnitId);
    const again=await f.service.startSelected({assignmentCode:code,classCode:'IC2304',studentRef:ref});
    assert.equal(again.workUnitId,f.session.workUnitId);assert.equal(again.accessToken,f.session.accessToken);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_homework.assignment')).rows[0].n,0);
    assert.equal((await f.service.open(f.identity)).status,'draft');
    await assert.rejects(f.service.finish(f.identity),e=>e.code==='ALL_LINKS_REQUIRED');
    await assert.rejects(f.service.open({...f.identity,studentRef:exercise(99)}),e=>e.code==='SESSION_INVALID');
    f.drop();await assert.rejects(f.service.open(f.identity),e=>e.code==='STUDENT_NOT_ACTIVE');
  }finally{await f.db.close();}
});

test('Bài web giữ cùng phiên khi Docs lịch sử xuất hiện sau',async()=>{
  const f=await fixture({start:false});try {
    let calls=0;f.source.legacySession=async()=>{calls++;return calls===1?null:{intakeMode:'legacy',documentId:'late-doc'};};
    const input={assignmentCode:code,classCode:'IC2304',studentRef:ref};
    const first=await f.service.startSelected(input),again=await f.service.startSelected(input);
    assert.ok(first.workUnitId);assert.equal(again.workUnitId,first.workUnitId);assert.equal(calls,1);
  }finally{await f.db.close();}
});

test('Luồng năm link, 0/2/1, biên nhận retry, quyền giáo viên và bài cũ không đổi',async()=>{
  const f=await fixture();try{
    let calls=0;
    await f.service.requestCheck({...f.identity,part:'benefit_harm',rawUrl:url(1)});
    assert.equal(await f.service.claimJob(),null); // Link-only không gọi Share/AI.
    for(const [part,count,n] of [['reason_action',2,2],['freestyle',1,3]]) {
      await f.service.requestCheck({...f.identity,part,rawUrl:url(n)});
      const j=await f.service.claimJob();assert.equal(j.kind,'check_main');
      assert.equal(await runSpeakingCheckJob(f.service.workerService(j),j,async()=>{calls++;return {kind:'pass',fingerprint:fingerprint(n),count};}),'accepted');
    }
    assert.equal(calls,2);
    await assert.rejects(f.service.finish(f.identity),e=>e.code==='PRACTICE_LINKS_REQUIRED');
    for(let slot=1;slot<=2;slot++){
      await f.service.requestPracticeCheck({...f.identity,slot,exerciseId:exercise(slot),rawUrl:url(slot+3)});
      let j=await f.service.claimJob();
      // Phép thử này chỉ lấy check job; phân tích được giữ riêng, không báo giả đã xong.
      if(j.kind==='analyze_practice') {await f.service.failJob(j,'FIXTURE_PENDING_ANALYSIS');j=await f.service.claimJob();}
      assert.equal(j.kind,'check_practice');
      await f.service.workerService(j).completePracticeCheck({fingerprint:fingerprint(slot+3),questionCount:1,qualityPassed:true,matchedExerciseId:exercise(slot)});
    }
    // Các phần đã công nhận lại cũng tự nộp được, không giả thao tác bấm thủ công.
    await f.pool.query("UPDATE speaking_independent.link SET evidence=coalesce(evidence,'{}'::jsonb)||'{\"recoveryId\":\"fixture-auto-submit\"}'::jsonb WHERE work_unit_id=$1",[f.session.workUnitId]);
    const r=await f.service.finish(f.identity);assert.ok(r.id);
    assert.equal((await f.service.finish(f.identity)).id,r.id);
    const restored=await f.service.open(f.identity);assert.equal(restored.status,'submitted');assert.equal(restored.receipt.id,r.id);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_independent.receipt')).rows[0].n,1);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_homework.conversation_claim')).rows[0].n,5);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_homework.submission')).rows[0].n,0);
    await assert.rejects(f.service.requestCheck({...f.identity,part:'reason_action',rawUrl:url(9)}),e=>e.code==='HOMEWORK_SUBMITTED');
    await assert.rejects(f.service.teacherReceipt(r.id,{cookie:'teacher=denied'}),e=>e.code==='RECEIPT_NOT_FOUND');
    assert.equal((await f.service.teacherReceipt(r.id,{cookie:'teacher=allowed'})).student_name,'Học viên fixture');
  }finally{await f.db.close();}
});

test('Kết quả quá lease và kết quả của revision cũ không ghi đè link mới',async()=>{
  const f=await fixture();try{
    await f.service.requestCheck({...f.identity,part:'reason_action',rawUrl:url(1)});
    const old=await f.service.claimJob();
    await f.service.requestCheck({...f.identity,part:'reason_action',rawUrl:url(2)});
    assert.equal((await f.service.workerService(old).completeCheck({fingerprint:fingerprint(1),questionCount:2,qualityPassed:true})).status,'superseded');
    const fresh=await f.service.claimJob();
    await f.pool.query("UPDATE speaking_independent.job SET lease_until=now()-interval '1 second' WHERE id=$1",[fresh.job_id]);
    await assert.rejects(f.service.workerService(fresh).completeCheck({fingerprint:fingerprint(2),questionCount:2,qualityPassed:true}),e=>e.code==='STALE_JOB');
    assert.equal((await f.service.open(f.identity)).links[0].check_status,'pending');
  }finally{await f.db.close();}
});

test('HTTP mở phiên không có Docs và từ chối body lạ, link riêng, hai bài bổ trợ trùng',async()=>{
  const f=await fixture();try{
    const api=request(createIndependentApp({accountFetch:proofFetch,service:f.service}));
    assert.equal((await api.post('/api/speaking-homework-independent/session/start-selected').send({assignmentCode:code,classCode:'IC2304',studentRef:ref,identityConfirmed:true})).status,403);
    assert.equal((await api.post('/api/speaking-homework-independent/session/start-selected').set("Authorization","Bearer "+"t".repeat(43)).send({assignmentCode:code,classCode:'IC2304',studentRef:ref,identityConfirmed:true})).status,200);
    assert.equal((await api.post('/api/speaking-homework-independent/open').send({...f.identity,other:'bad'})).status,400);
    await assert.rejects(f.service.requestCheck({...f.identity,part:'reason_action',rawUrl:'https://chatgpt.com/c/123'}),e=>e.code==='INVALID_SHARE_URL');
    await f.service.requestPracticeCheck({...f.identity,slot:1,exerciseId:exercise(1),rawUrl:url(1)});
    await assert.rejects(f.service.requestPracticeCheck({...f.identity,slot:2,exerciseId:exercise(1),rawUrl:url(2)}),e=>e.code==='SAME_CONVERSATION');
  }finally{await f.db.close();}
});

function documentFixture(documentId='fixture-document',ctaUrl='',assignmentCode=code) {
  const run=(text,index=1,style={})=>({startIndex:index,endIndex:index+text.length,textRun:{content:text,textStyle:style}});
  return {documentId,title:'Homework fixture',revisionId:'fixture-revision',tabs:[{tabProperties:{tabId:'t.0'},documentTab:{body:{content:[
    {paragraph:{elements:[run(`SPEAKING - HOMEWORK THỬ\n${assignmentCode}\n`)]}},
    {paragraph:{elements:[run('NHẤN VÀO ĐÂY ĐỂ LUYỆN TẬP SPEAKING',60,{link:{url:ctaUrl},foregroundColor:{color:{rgbColor:{red:1,green:1,blue:1}}},underline:false})]}},
    {table:{tableRows:[{tableCells:[{content:[{paragraph:{elements:[run('TÌNH TRẠNG NỘP BÀI SPEAKING\n',131)]}}]}]},
      {tableCells:[{content:[{startIndex:163,paragraph:{elements:[run('\n',163)]}}]}]}]}}
  ]}}}]};
}

for (const [lesson, originalCode, parts, requiredPracticeCount = 2] of [
  [5, '67-speaking-on_tap_lam_ro_diem_giua', [{ part_key: 'review_clarify_middle', min_questions: 3 }, { part_key: 'freestyle', min_questions: 1 }]],
  [6, code, template.parts],
  [7, '67-speaking-cach_lam_mot_viec', [{ part_key: 'how_to_do', min_questions: 4 }]],
  [8, '67-speaking-so_sanh', [
    { part_key: 'comparison_direct', min_questions: 6 },
    { part_key: 'comparison_extended', min_questions: 6 },
    { part_key: 'freestyle', min_questions: 1 }
  ]],
  [9, '67-speaking-freestyle_on_tap', [{ part_key: 'freestyle', min_questions: 1 }]],
  [13, '67-speaking-ta_vat_gioi_thieu_mieu_ta', [
    { part_key: 'object_intro', min_questions: 2 },
    { part_key: 'object_description', min_questions: 1 }
  ], 0],
  [14, '67-speaking-ta_vat_mieu_ta_chuc_nang_what_if', [
    { part_key: 'object_description', min_questions: 1 },
    { part_key: 'object_function', min_questions: 1 },
    { part_key: 'object_what_if', min_questions: 1 }
  ]],
  [15, '67-speaking-ta_nguoi', [
    { part_key: 'person_intro', min_questions: 1 },
    { part_key: 'person_traits', min_questions: 1 },
    { part_key: 'person_ending', min_questions: 1 }
  ]]
]) {
test(`Lesson ${lesson} kỳ 2 đi từ mã trong Docs tới biên nhận riêng và dùng tiếp hồ sơ Doctor`, async () => {
  const cloneCode = `${originalCode}-clone`;
  const originalTemplate = { ...template, lesson, title: `Lesson ${lesson}`, assignmentCode: originalCode, parts };
  const recommendation = { exercise_id: exercise(1), recommendation_count: 3, practice_count: 2,
    waiting: true, proposed_at: '2026-10-01T00:00:00Z', last_practiced_at: null };
  const f = await fixture({ start: false, templates: [originalTemplate, { ...originalTemplate, assignmentCode: cloneCode, requiredPracticeCount }],
    recommendations: [recommendation] });
  try {
    const classCode = 'IC2304';
    const courseId = '826336470852';
    const documentId = `lesson${lesson}-second-term-fixture`;
    const courseWorkId = '900002';
    let doc = documentFixture(documentId, '', cloneCode);
    const secret = 'fixture-secret-32-characters-long-only';
    const gateway = { async get(id) { assert.equal(id, documentId); return doc; } };
    const docs = createIndependentDocuments({ pool: f.pool, source: f.source, accessSecret: secret, gateway });
    const original = await f.service.startSelected({ assignmentCode: originalCode, classCode, studentRef: ref });
    const oldIdentity = { accessToken: original.accessToken, studentRef: ref };
    const originalPart = parts.at(-1);
    await f.service.requestCheck({ ...oldIdentity, part: originalPart.part_key, rawUrl: url(801) });
    const priorJob = await f.service.claimJob();
    await f.service.workerService(priorJob).completeCheck({ fingerprint: fingerprint(801),
      questionCount: originalPart.min_questions, qualityPassed: true });
    const before = await f.service.open(oldIdentity);

    await docs.register({ courseId, courseWorkId, assignmentCode: cloneCode, title: 'Tên Classroom không theo số Lesson', classroomState: 'PUBLISHED' });
    await docs.sync({ courseId, courseWorkId, submissions: [{ id: 'fixture-term2', userId: 'fixture-user', documentId }] });
    const plan = await docs.plan({ documentId, document: doc });
    assert.equal(new URL(plan.url).searchParams.get('assignmentCode'), cloneCode);
    assert.equal(new URL(plan.url).pathname.split('/').at(-1), `lesson-${lesson}.html`);
    doc = documentFixture(documentId, plan.url, cloneCode);
    assert.equal((await docs.verify({ documentId, document: doc })).status, 'pending');
    assert.equal((await docs.plan({ documentId, document: doc })).status, 'already_current');
    await assert.rejects(docs.open({ documentId, assignmentCode: originalCode }), { code: 'DOCUMENT_CONTENT_INVALID' });
    assert.equal((await docs.open({ documentId, assignmentCode: cloneCode, classCode })).selectedStudentRef, ref);
    assert.equal((await docs.verify({ documentId, document: doc })).status, 'linked');
    await assert.rejects(docs.open({ documentId, assignmentCode: cloneCode, classCode: 'OTHER' }), { code: 'CLASS_MISMATCH' });

    const selected = { documentId, assignmentCode: cloneCode, classCode, studentRef: ref };
    const session = await docs.start(selected);
    const identity = { accessToken: session.accessToken, studentRef: ref };
    assert.notEqual(session.workUnitId, original.workUnitId);
    const initial = await f.service.open(identity);
    assert.equal(initial.status, 'draft');
    assert.deepEqual(initial.links, []);
    assert.deepEqual(initial.practiceLinks, []);
    assert.equal((await f.service.listDoctor(identity)).needed[0].practice_count, 2);

    for (const [index, part] of parts.entries()) {
      const share = 802 + index;
      const linked = await f.service.requestCheck({ ...identity, part: part.part_key, rawUrl: url(share) });
      const job = await f.service.claimJob();
      if (part.min_questions === 0) {
        assert.equal(linked.status, 'accepted');
        assert.equal(job, null);
        continue;
      }
      assert.equal(job.work_unit_id, session.workUnitId);
      assert.equal(await runSpeakingCheckJob(f.service.workerService(job), job, async () => ({
        kind: 'pass', fingerprint: fingerprint(share), count: part.min_questions
      })), 'accepted');
    }
    assert.equal((await docs.start(selected)).workUnitId, session.workUnitId);
    assert.equal((await f.service.open(identity)).links.length, parts.length);
    if (requiredPracticeCount) {
      await assert.rejects(f.service.finish(identity), { code: 'PRACTICE_LINKS_REQUIRED' });
    } else {
      await assert.rejects(f.service.requestPracticeCheck({ ...identity, slot: 1, exerciseId: exercise(1), rawUrl: url(811) }),
        { code: 'PRACTICE_NOT_AVAILABLE' });
    }
    for (let slot = 1; slot <= requiredPracticeCount; slot++) {
      const share = 810 + slot;
      await f.service.requestPracticeCheck({ ...identity, slot, exerciseId: exercise(slot), rawUrl: url(share) });
      let job = await f.service.claimJob();
      if (job.kind === 'analyze_practice') {
        await f.service.failJob(job, 'FIXTURE_PENDING_ANALYSIS');
        job = await f.service.claimJob();
      }
      assert.equal(job.work_unit_id, session.workUnitId);
      await f.service.workerService(job).completePracticeCheck({ fingerprint: fingerprint(share),
        questionCount: 1, qualityPassed: true, matchedExerciseId: exercise(slot) });
    }
    const receipt = await f.service.finish(identity);
    assert.ok(receipt.id);
    assert.equal((await f.service.open(identity)).practiceLinks.length, requiredPracticeCount);
    assert.equal((await f.service.finish(identity)).id, receipt.id);
    assert.equal((await f.service.open(identity)).receipt.id, receipt.id);
    assert.equal((await f.service.teacherReceipt(receipt.id, { cookie: 'teacher=allowed' })).document_id, documentId);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_independent.receipt')).rows[0].n, 1);

    let written = 0;
    gateway.write = async (id, body) => {
      assert.equal(id, documentId);
      written += 1;
      const cell = doc.tabs[0].documentTab.body.content[2].table.tableRows[1].tableCells[0].content[0].paragraph.elements[0];
      cell.textRun.content = `${body.requests.find(r => r.insertText).insertText.text}\n`;
      cell.textRun.textStyle.link = body.requests.find(r => r.updateTextStyle?.textStyle?.link).updateTextStyle.textStyle.link;
      cell.endIndex = cell.startIndex + cell.textRun.content.length;
      doc.revisionId = 'fixture-written';
    };
    const writer = createSpeakingProgressDocsWorker({ pool: f.pool, schema: 'speaking_independent', gateway });
    await writer.once(session.workUnitId);
    assert.equal(written, 1);
    assert.equal((await f.service.open(identity)).docsProgress.status, 'verified');
    assert.deepEqual((await f.service.open(oldIdentity)).links, before.links);
    assert.equal((await f.service.open(oldIdentity)).status, 'draft');
  } finally {
    await f.db.close();
  }
});
}

test('Docs xác minh nguyên mã CTA, độc lập với tiêu đề và số buổi', () => {
  const document = documentFixture();
  const base = '67-speaking-on_tap_lam_ro_diem_giua';
  const clone = `${base}-clone`;
  const run = document.tabs[0].documentTab.body.content[0].paragraph.elements[0].textRun;
  const input = { documentId: document.documentId, assignmentCode: clone };
  run.content = `SPEAKING - BUỔI 99\n${clone}\n`;
  assert.equal(validateIndependentDocument(document, input).tabId, 't.0');
  assert.throws(() => validateIndependentDocument(document, { ...input, assignmentCode: base }),
    { code: 'DOCUMENT_CONTENT_INVALID' });
  run.content += `${base}\n`;
  assert.throws(() => validateIndependentDocument(document, input), { code: 'DOCUMENT_CONTENT_INVALID' });
  run.content = `SPEAKING - BUỔI 99\n${clone}-other\n`;
  assert.throws(() => validateIndependentDocument(document, input), { code: 'DOCUMENT_CONTENT_INVALID' });
});

test('Docs ngoài Classroom được nhận theo nội dung thật, có hồ sơ riêng và không giả lớp/học viên',async()=>{
  const f=await fixture();try{
    const document=documentFixture();
    const docs=createIndependentDocuments({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',gateway:{async get(){return document;}}});
    const assignment=await docs.open({documentId:document.documentId,assignmentCode:code});
    assert.equal(assignment.classCode,'DOCS');assert.equal(assignment.intakeMode,'document');
    assert.notEqual(assignment.students[0].student_ref,ref);
    const session=await docs.start({documentId:document.documentId,assignmentCode:code,classCode:'DOCS',studentRef:assignment.students[0].student_ref});
    assert.equal(session.documentId,document.documentId);
    assert.equal((await f.service.open({accessToken:session.accessToken,studentRef:session.studentRef})).status,'draft');
    assert.equal((await f.pool.query("SELECT course_id,student_ref FROM speaking_independent.profile WHERE kind='document'")).rows[0].course_id,null);
    const bad=structuredClone(document);bad.tabs[0].documentTab.body.content[0].paragraph.elements[0].textRun.content='SPEAKING - wrong\n67-speaking-lam_ro\n';
    assert.throws(()=>validateIndependentDocument(bad,{documentId:document.documentId,assignmentCode:code}),e=>e.code==='DOCUMENT_CONTENT_INVALID');
    await assert.rejects(docs.start({documentId:document.documentId,assignmentCode:code,studentRef:ref}),e=>e.code==='DOCUMENT_PROFILE_MISMATCH');
  }finally{await f.db.close();}
});

test('Classroom đến sau gắn đúng web unit và giữ tiến độ; cảnh báo nhận ra biên nhận web',async()=>{
  const f=await fixture();try{
    await f.service.requestCheck({...f.identity,part:'benefit_harm',rawUrl:url(1)});
    const docs=createIndependentDocuments({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',gateway:{}});
    await docs.register({courseId:'826336470852',courseWorkId:'123456',assignmentCode:code,classroomState:'PUBLISHED'});
    const sync=await docs.sync({courseId:'826336470852',courseWorkId:'123456',submissions:[{id:'fixture-submission',userId:'fixture-user',documentId:'fixture-document'}]});
    assert.equal(sync.pending.length,1);
    let doc=documentFixture();
    const planned=await docs.plan({documentId:doc.documentId,document:doc});
    doc=documentFixture(doc.documentId,planned.url);
    assert.equal((await docs.verify({documentId:doc.documentId,document:doc})).status,'linked');
    const open=await f.service.open(f.identity);assert.equal(open.workUnitId,f.session.workUnitId);assert.equal(open.documentId,doc.documentId);
    assert.equal(open.links[0].share_url,url(1));
    // Biên nhận fixture kiểm riêng câu truy vấn cảnh báo, không chứng nhận chấm nội dung.
    await f.pool.query('INSERT INTO speaking_independent.receipt(work_unit_id) VALUES($1)',[f.session.workUnitId]);
    const scan=await docs.scan({courseId:'826336470852',courseWorkId:'123456',submissions:[{id:'fixture-submission',userId:'fixture-user',state:'TURNED_IN',alternateLink:'https://classroom.google.com/fixture'}]});
    assert.equal(scan.pending,0);assert.equal(await docs.claimAlert({courseId:'826336470852',courseWorkId:'123456'}),null);
  }finally{await f.db.close();}
});

function repeatedCourseworkFixture(f){
  const copies=new Map();
  const docs=createIndependentDocuments({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',
    gateway:{async get(id){return copies.get(id);}}});
  const source={courseId:'826336470852',assignmentCode:code,classroomState:'PUBLISHED'};
  async function register(courseWorkId){await docs.register({...source,courseWorkId});}
  async function verifyCopy(courseWorkId){
    const submission={id:'sub-'+courseWorkId,userId:'fixture-user',documentId:'fixture-copy-'+courseWorkId};
    const {documentId}=submission;
    await docs.sync({courseId:source.courseId,courseWorkId,submissions:[submission]});
    const doc=documentFixture(documentId);
    const plan=await docs.plan({documentId,document:doc});
    const active=documentFixture(documentId,plan.url);
    copies.set(documentId,active);
    return {check:await docs.verify({documentId,document:active}),documentId,submissionId:submission.id};
  }
  return {docs,source,register,verifyCopy};
}

test('Repeated Speaking Coursework keeps both copies and their receipts separate',async t=>{
  const f=await fixture();t.after(()=>f.db.close());
  const {docs,source,register,verifyCopy}=repeatedCourseworkFixture(f);
  const first='123456', second='123457';
  await register(first);
  const one=await verifyCopy(first);
  assert.equal(one.check.status,'linked');
  await f.pool.query('INSERT INTO speaking_independent.receipt(work_unit_id) VALUES($1)',[f.session.workUnitId]);
  await register(second);
  const two=await verifyCopy(second);
  assert.equal(two.check.status,'pending');
  const start=await docs.start({documentId:two.documentId,assignmentCode:code,classCode:'IC2304',studentRef:ref});
  assert.notEqual(start.workUnitId,f.session.workUnitId);
  assert.equal((await f.service.open(f.identity)).documentId,one.documentId);
  assert.equal((await f.service.open(start)).documentId,two.documentId);
  const scan=await docs.scan({courseId:source.courseId,courseWorkId:second,submissions:[
    {id:two.submissionId,userId:'fixture-user',state:'TURNED_IN',alternateLink:'https://classroom.google.com/fixture'}]});
  assert.equal(scan.pending,1);
  const repeated=await verifyCopy(second);
  assert.equal(repeated.check.status,'linked');
  assert.equal((await docs.start({documentId:two.documentId,assignmentCode:code,classCode:'IC2304',studentRef:ref})).workUnitId,start.workUnitId);
});

test('Web progress with two published Coursework candidates stays in review',async t=>{
  const f=await fixture();t.after(()=>f.db.close());
  const {register,verifyCopy}=repeatedCourseworkFixture(f);
  await register('123456');
  await register('123457');
  const {check}=await verifyCopy('123456');
  assert.equal(check.status,'review');
  assert.equal(check.reason,'UNASSIGNED_WEB_PROGRESS');
  assert.equal((await f.service.open(f.identity)).documentId,null);
});

test('Docs gắn lớp lần đầu kế thừa Doctor cũ đúng một lần',async()=>{
  const f=await fixture({start:false,recommendations:[{exercise_id:exercise(1),recommendation_count:3,practice_count:2,waiting:true,proposed_at:'2026-10-01T00:00:00Z',last_practiced_at:null}]});try{
    let doc=documentFixture();
    const docs=createIndependentDocuments({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',gateway:{async get(){return doc;}}});
    await docs.open({documentId:doc.documentId,assignmentCode:code});
    await docs.register({courseId:'826336470852',courseWorkId:'123456',assignmentCode:code,classroomState:'PUBLISHED'});
    await docs.sync({courseId:'826336470852',courseWorkId:'123456',submissions:[{id:'fixture-submission',userId:'fixture-user',documentId:doc.documentId}]});
    const planned=await docs.plan({documentId:doc.documentId,document:doc});doc=documentFixture(doc.documentId,planned.url);
    assert.equal((await docs.verify({documentId:doc.documentId,document:doc})).status,'linked');
    assert.equal((await docs.verify({documentId:doc.documentId,document:doc})).status,'linked');
    const session=await f.service.startSelected({assignmentCode:code,classCode:'IC2304',studentRef:ref});
    const doctor=await f.service.listDoctor({accessToken:session.accessToken,studentRef:ref});
    assert.equal(doctor.needed[0].recommendation_count,3);assert.equal(doctor.needed[0].practice_count,2);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_homework.doctor_recommendation')).rows[0].n,0);
  }finally{await f.db.close();}
});

test('Có hai bản chứa tiến độ thì giữ nguyên cả hai và đưa nguồn vào review',async()=>{
  const f=await fixture();try{
    let doc=documentFixture();
    const docs=createIndependentDocuments({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',gateway:{async get(){return doc;}}});
    await docs.open({documentId:doc.documentId,assignmentCode:code});
    await docs.register({courseId:'826336470852',courseWorkId:'123456',assignmentCode:code,classroomState:'PUBLISHED'});
    await docs.sync({courseId:'826336470852',courseWorkId:'123456',submissions:[{id:'fixture-submission',userId:'fixture-user',documentId:doc.documentId}]});
    const plan=await docs.plan({documentId:doc.documentId,document:doc});doc=documentFixture(doc.documentId,plan.url);
    assert.equal((await docs.verify({documentId:doc.documentId,document:doc})).status,'review');
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_independent.work_unit')).rows[0].n,2);
    assert.equal((await f.service.open(f.identity)).documentId,null);
  }finally{await f.db.close();}
});

test('Nâng scope của file ngoài lớp giữ claim và khóa hội thoại thật của khóa học',async()=>{
  const f=await fixture();try{
    const p=(await f.pool.query(`INSERT INTO speaking_independent.profile(identity_ref,profile_key,kind,student_name) VALUES($1,'unlinked','document','Fixture') RETURNING id`,[exercise(99)])).rows[0];
    const u=(await f.pool.query(`INSERT INTO speaking_independent.work_unit(profile_id,assignment_code,context_key,template,template_digest,origin,token_hash)
      VALUES($1,$2,'doc',$3,$4,'document',$5) RETURNING id`,[p.id,code,JSON.stringify(template),template.digest,'b'.repeat(64)])).rows[0];
    const l=(await f.pool.query(`INSERT INTO speaking_independent.link(work_unit_id,kind,part,revision,share_url,share_id,fingerprint,status)
      VALUES($1,'main','freestyle',1,$2,$3,$4,'accepted') RETURNING id`,[u.id,url(1),'1'.padStart(32,'0'),fingerprint(1)])).rows[0];
    await f.pool.query('SELECT speaking_independent.reserve_claim($1)',[l.id]);
    await f.pool.query("UPDATE speaking_independent.profile SET course_id='826336470852' WHERE id=$1",[p.id]);
    await f.pool.query('SELECT speaking_independent.reserve_claim($1)',[l.id]);
    await f.pool.query('SELECT speaking_independent.reserve_claim($1)',[l.id]);
    assert.equal((await f.pool.query('SELECT scope_key FROM speaking_independent.claim WHERE link_id=$1',[l.id])).rows[0].scope_key,'course:826336470852');
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_homework.conversation_claim')).rows[0].n,1);
  }finally{await f.db.close();}
});

test('Worker bổ trợ và Doctor ghi lượt luyện/đề xuất đúng một lần, không sửa Doctor cũ',async()=>{
  const f=await fixture();try{
    const conversation={messages:[{role:'assistant',text:'Why do you exercise?'},{role:'user',text:'I exercise to stay healthy.'},{role:'assistant',text:'Use a clearer reason for this habit.'},{role:'user',text:'I exercise because I want to stay healthy.'}]};
    await f.service.requestPracticeCheck({...f.identity,slot:1,exerciseId:exercise(1),rawUrl:url(1)});
    const check=await f.service.claimJob();
    assert.equal((await runPracticeCheckJob(f.service.workerService(check),check,{readShare:async()=>conversation,analyze:async()=>({completed:true})})).status,'accepted');
    const analysis=await f.service.claimJob();assert.equal(analysis.kind,'analyze_practice');
    assert.equal((await runPracticeAnalysisJob(f.service.workerService(analysis),analysis,{readShare:async()=>conversation,analyze:async()=>[{part:'practice',exerciseId:exercise(2),evidenceMessage:3,evidenceQuote:'Use a clearer reason',reason:'Luyện cách giải thích lý do rõ hơn.'}]})).status,'done');
    const doctor=await f.service.listDoctor(f.identity);
    assert.equal(doctor.needed[0].exercise_id,exercise(2));assert.equal(doctor.needed[0].recommendation_count,1);
    assert.equal(doctor.practiced[0].exercise_id,exercise(1));assert.equal(doctor.practiced[0].practice_count,1);
    await assert.rejects(f.service.workerService(analysis).completePracticeAnalysisJob({catalogDigest:'a'.repeat(64),matches:[]}),e=>e.code==='DOCTOR_RESULT_INVALID');
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_homework.doctor_recommendation')).rows[0].n,0);
  }finally{await f.db.close();}
});

if(process.env.SPEAKING_NATIVE_TEST_DATABASE_URL) test('PostgreSQL nhiều connection: mở/nộp đồng thời giữ một unit và một biên nhận',async()=>{
  const f=await fixture();try{
    const sessions=await Promise.all(Array.from({length:12},()=>f.service.startSelected({assignmentCode:code,classCode:'IC2304',studentRef:ref})));
    assert.equal(new Set(sessions.map(s=>s.workUnitId)).size,1);
    for(const [part,count,n] of [['benefit_harm',0,1],['reason_action',2,2],['freestyle',1,3]]) {
      await f.service.requestCheck({...f.identity,part,rawUrl:url(n)});
      if(count){const j=await f.service.claimJob();await f.service.workerService(j).completeCheck({qualityPassed:true,fingerprint:fingerprint(n),questionCount:count});}
    }
    for(let slot=1;slot<=2;slot++) {
      await f.service.requestPracticeCheck({...f.identity,slot,exerciseId:exercise(slot),rawUrl:url(slot+3)});
      let j=await f.service.claimJob();if(j.kind==='analyze_practice'){await f.service.failJob(j,'FIXTURE_ANALYSIS');j=await f.service.claimJob();}
      await f.service.workerService(j).completePracticeCheck({qualityPassed:true,fingerprint:fingerprint(slot+3),questionCount:1,matchedExerciseId:exercise(slot)});
    }
    // Mười hai HTTP request thật cùng phiên, gồm bài đã công nhận lại và đích Docs giả.
    await f.pool.query("UPDATE speaking_independent.link SET evidence='{\"recoveryId\":\"fixture-native\"}'::jsonb WHERE work_unit_id=$1",[f.session.workUnitId]);
    await f.pool.query("UPDATE speaking_independent.work_unit SET document_id='fixture-only-doc',tab_id='t.0' WHERE id=$1",[f.session.workUnitId]);
    const app=createIndependentApp({service:f.service});
    const responses=await Promise.all(Array.from({length:12},()=>request(app).post('/api/speaking-homework-independent/finish').send(f.identity)));
    for (const response of responses) assert.equal(response.status,200,JSON.stringify(response.body));
    const receipts=responses.map(response=>response.body.receipt);
    assert.equal(new Set(receipts.map(r=>r.id)).size,1);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_independent.receipt')).rows[0].n,1);
    const jobs=await f.pool.query("SELECT kind,count(*)::int AS n FROM speaking_independent.job WHERE kind IN ('analyze_homework','write_doc') GROUP BY kind ORDER BY kind");
    assert.deepEqual(jobs.rows,[{kind:'analyze_homework',n:1},{kind:'write_doc',n:1}]);
  }finally{await f.db.close();}
});

// Chọn tên chỉ nhận diện bài Docs, không cấp quyền hồ sơ đã duyệt hoặc nhập Doctor cũ.
test('Classroom chưa ghép vẫn gắn CTA, không chặn bản đã ghép và không tự nhận chủ',async()=>{
  const f=await fixture({start:false,unapproved:true});try{
    const document=documentFixture();
    const docs=createIndependentDocuments({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',gateway:{async get(){return document;}}});
    const input={courseId:'826336470852',courseWorkId:'123456'};
    await docs.register({...input,assignmentCode:code,classroomState:'PUBLISHED'});
    const submissions=[{id:'unknown-first',userId:'unmatched-google',documentId:document.documentId},
      {id:'known-last',userId:'fixture-user',documentId:'fixture-known-document'}];
    const first=await docs.sync({...input,submissions});
    assert.equal(first.pending.length,2);assert.equal(first.unmatched,1);assert.equal(first.bound,1);
    const row=(await f.pool.query('SELECT * FROM speaking_independent.source_binding WHERE document_id=$1',[document.documentId])).rows[0];
    assert.equal(row.student_ref,null);assert.equal(row.work_unit_id,null);
    const plan=await docs.plan({documentId:document.documentId,document});
    const linked=JSON.parse(JSON.stringify(document));
    assert.equal(plan.url,'https://tranhoangduc90.github.io/izone-ai-team-pages/speaking-homework/lesson-6.html?documentId=fixture-document&class=IC2304&assignmentCode=67-speaking-ly_do_hanh_vi');
    linked.tabs[0].documentTab.body.content[1].paragraph.elements[0].textRun.textStyle=plan.requests[0].updateTextStyle.textStyle;
    const verified=await docs.verify({documentId:document.documentId,document:linked});
    assert.equal(verified.verified,true);assert.equal(verified.entryMode,'unmatched');
    const replay=await docs.sync({...input,submissions:submissions.toReversed()});
    assert.deepEqual(replay.pending.map(x=>x.documentId),['fixture-known-document']);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.work_unit')).rows[0].n,0);
    await assert.rejects(docs.sync({...input,submissions:[{...submissions[0],userId:'different-google'}]}),{code:'SOURCE_CONFLICT'});
  }finally{await f.db.close();}
});

test('Docs chưa khớp hiện cả lớp, chọn tên ERP chưa duyệt và phục hồi đúng bài',async()=>{
  const f=await fixture({start:false,unapproved:true});try{
    const document=documentFixture();
    const docs=createIndependentDocuments({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',gateway:{async get(){return document;}}});
    const input={documentId:document.documentId,assignmentCode:code,classCode:'IC2304'};
    const a=await docs.open(input);assert.equal(a.intakeMode,'unmatched');assert.equal(a.students.length,2);
    assert.equal(a.students[1].name,'Tên ERP chưa ghép');
    await assert.rejects(docs.start({...input,studentRef:exercise(99)}),{code:'STUDENT_NOT_ACTIVE'});
    const session=await docs.start({...input,studentRef:exercise(88)});
    assert.equal(session.studentRef,exercise(88));assert.equal(session.classCode,'IC2304');assert.equal(session.documentId,document.documentId);
    const identity={accessToken:session.accessToken,studentRef:session.studentRef};
    assert.equal((await f.service.open(identity)).workUnitId,session.workUnitId);
    assert.equal((await f.service.listDoctor(identity)).personalCount,0);
    const p=(await f.pool.query("SELECT * FROM speaking_independent.profile WHERE kind='document'")).rows[0];
    assert.equal(p.student_name,'Tên ERP chưa ghép');assert.equal(p.course_id,null);assert.equal(p.linked_profile_id,null);
    assert.equal((await docs.open(input)).selectedStudentRef,exercise(88));
    assert.equal((await docs.start({...input,studentRef:exercise(88)})).workUnitId,session.workUnitId);
    await f.service.requestCheck({...identity,part:'benefit_harm',rawUrl:url(7)});
    await assert.rejects(docs.start({...input,studentRef:ref}),{code:'DOCUMENT_IDENTITY_LOCKED'});
    for(const [part,n,count] of [['reason_action',8,2],['freestyle',9,1]]) {
      await f.service.requestCheck({...identity,part,rawUrl:url(n)});
      const job=await f.service.claimJob();
      await f.service.workerService(job).completeCheck({qualityPassed:true,questionCount:count,fingerprint:fingerprint(n)});
    }
    for(let slot=1;slot<=2;slot++) {
      await f.service.requestPracticeCheck({...identity,slot,exerciseId:exercise(slot),rawUrl:url(slot+9)});
      let job=await f.service.claimJob();
      if(job.kind==='analyze_practice') {
        const adapter=f.service.workerService(job),catalog=await adapter.getPracticeDoctorCatalog();
        await adapter.completePracticeAnalysisJob({catalogDigest:catalog.digest,matches:[]});
        job=await f.service.claimJob();
      }
      assert.equal((await f.service.workerService(job).getPracticeDoctorCatalog()).exercises.length,2);
      await f.service.workerService(job).completePracticeCheck({qualityPassed:true,questionCount:1,matchedExerciseId:exercise(slot),fingerprint:fingerprint(slot+9)});
    }
    const receipt=await f.service.finish(identity);
    assert.equal((await f.service.finish(identity)).id,receipt.id);
    assert.equal((await f.service.teacherReceipt(receipt.id,{cookie:'teacher=allowed'})).student_name,'Tên ERP chưa ghép');
    const write=(await f.pool.query("SELECT u.document_id FROM speaking_independent.job j JOIN speaking_independent.work_unit u ON u.id=j.work_unit_id WHERE j.kind='write_doc'")).rows;
    assert.deepEqual(write,[{document_id:document.documentId}]);
    f.drop();await assert.rejects(f.service.open(identity),{code:'STUDENT_NOT_ACTIVE'});
  }finally{await f.db.close();}
});

test('Nguồn Classroom đến sau khác tên tự chọn phải vào review và giữ tiến độ',async()=>{
  const f=await fixture({start:false,unapproved:true});try{
    let doc=documentFixture();
    const docs=createIndependentDocuments({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',gateway:{async get(){return doc;}}});
    const input={documentId:doc.documentId,assignmentCode:code,classCode:'IC2304',studentRef:exercise(88)};
    const s=await docs.start(input);
    await docs.register({courseId:'826336470852',courseWorkId:'123456',assignmentCode:code,classroomState:'PUBLISHED'});
    await docs.sync({courseId:'826336470852',courseWorkId:'123456',submissions:[{id:'fixture-submission',userId:'fixture-user',documentId:doc.documentId}]});
    await assert.rejects(docs.plan({documentId:doc.documentId,document:doc}),{code:'SPEAKING_SELECTED_IDENTITY_CONFLICT'});
    // A CTA written before the match must still report the conflict during readback.
    const plan=planSpeakingCopyCta({documentId:doc.documentId,document:doc,classCode:input.classCode,assignmentCode:input.assignmentCode});
    doc=documentFixture(doc.documentId,plan.url);
    const result=await docs.verify({documentId:doc.documentId,document:doc});
    assert.equal(result.status,'review');assert.equal(result.reason,'SELECTED_IDENTITY_CONFLICT');
    const p=(await f.pool.query('SELECT student_ref,course_id FROM speaking_independent.profile WHERE id=(SELECT profile_id FROM speaking_independent.work_unit WHERE id=$1)',[s.workUnitId])).rows[0];
    assert.equal(p.student_ref,exercise(88));assert.equal(p.course_id,null);
  }finally{await f.db.close();}
});

test('Nguồn xác nhận cùng tên chuyển về một học viên và từ chối người khác',async()=>{
  const f=await fixture({start:false,unapproved:true});try{
    let doc=documentFixture();
    const docs=createIndependentDocuments({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',gateway:{async get(){return doc;}}});
    const input={documentId:doc.documentId,assignmentCode:code,classCode:'IC2304',studentRef:ref};
    const s=await docs.start(input);
    await docs.register({courseId:'826336470852',courseWorkId:'123456',assignmentCode:code,classroomState:'PUBLISHED'});
    await docs.sync({courseId:'826336470852',courseWorkId:'123456',submissions:[{id:'fixture-submission',userId:'fixture-user',documentId:doc.documentId}]});
    const plan=await docs.plan({documentId:doc.documentId,document:doc});doc=documentFixture(doc.documentId,plan.url);
    assert.equal((await docs.verify({documentId:doc.documentId,document:doc})).status,'linked');
    const a=await docs.open(input);assert.equal(a.intakeMode,'linked');assert.deepEqual(a.students,[{student_ref:ref,name:'Học viên fixture'}]);
    assert.equal((await docs.start(input)).workUnitId,s.workUnitId);
    await assert.rejects(docs.start({...input,studentRef:exercise(88)}),{code:'DOCUMENT_PROFILE_MISMATCH'});
    await assert.rejects(docs.start({...input,classCode:'OTHER'}),{code:'CLASS_MISMATCH'});
  }finally{await f.db.close();}
});

test('exhausting the current practice check refreshes Docs once and a late old check cannot replace the new state',async()=>{
  const f=await fixture();try{
    const id=f.session.workUnitId,documentId='review-fixture-doc';
    await f.pool.query("UPDATE speaking_independent.work_unit SET document_id=$2,tab_id='t.0' WHERE id=$1",[id,documentId]);
    const input={...f.identity,slot:1,exerciseId:exercise(1),rawUrl:url(722)};
    const first=await f.service.requestPracticeCheck(input);
    const progress=async()=>(await f.pool.query("SELECT payload,sequence FROM speaking_independent.doc_progress WHERE unit_id=$1",[id])).rows[0];
    assert.match((await progress()).payload.text,/Bổ trợ 1: đang kiểm tra/);
    await f.pool.query("UPDATE speaking_independent.job SET attempts=4 WHERE link_id=$1",[first.id]);
    const claimed=await f.service.claimJob();
    await f.service.failJob(claimed,'AI_EVIDENCE_REFERENCE_INVALID');
    const review=await progress();
    assert.match(review.payload.text,/Bổ trợ 1: cần kiểm tra lại/);
    assert.equal(Number(review.sequence),2);
    const reviewLink=(await f.service.open(f.identity)).practiceLinks[0];
    assert.equal(reviewLink.check_code,'CHECK_EVIDENCE_RETRY');
    assert.equal(reviewLink.retryable,true);
    const next=await f.service.requestPracticeCheck(input);
    await assert.rejects(f.service.failJob(claimed,'AI_EVIDENCE_REFERENCE_INVALID'),{code:'STALE_JOB'});
    const retry=await progress();
    assert.match(retry.payload.text,/Bổ trợ 1: đang kiểm tra/);
    assert.equal(Number(retry.sequence),3);
    assert.notEqual(next.id,first.id);
    await f.pool.query("UPDATE speaking_independent.job SET attempts=5,lease_until=now()-interval '1 second',status='processing' WHERE link_id=$1",[next.id]);
    assert.equal(await f.service.claimJob(),null);
    assert.match((await progress()).payload.text,/Bổ trợ 1: cần kiểm tra lại/);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.receipt')).rows[0].n,0);
  }finally{await f.db.close();}
});

test('Doctor serves the new prompt only for the matching published Docs delivery and template',async()=>{
  const f=await fixture({recommendations:[{exercise_id:exercise(1),recommendation_count:3,practice_count:2,waiting:true}]});
  try {
    await f.db.exec(await readFile(new URL('../ops/migrations/202611300801_speaking_doctor_prompt_delivery.sql',import.meta.url),'utf8'));
    await f.db.exec(await readFile(new URL('../ops/migrations/202611301420_speaking_independent_doctor_prompt_delivery_read.sql',import.meta.url),'utf8'));
    await f.db.exec(await readFile(new URL('../ops/migrations/202612070002_speaking_doctor_prompt_activation.sql',import.meta.url),'utf8'));
    const list=async()=>{
      const client=await f.pool.connect();
      try {
        await client.query('BEGIN READ ONLY');
        await client.query('SET LOCAL ROLE speaking_independent_api');
        const service=createIndependentSpeaking({pool:client,source:f.source,accessSecret:'fixture-secret-32-characters-long-only'});
        const app=createIndependentApp({service});
        const response=await request(app).post('/api/speaking-homework-independent/doctor/list').send(f.identity);
        assert.equal(response.status,200,response.body.error);
        return response.body;
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    };
    const newLink='https://chatgpt.com/share/00000000-0000-4000-8000-000000000909';
    const original=await list();
    assert.equal(original.needed[0].exercise_url,'https://example.invalid/1');
    const docs=createIndependentDocuments({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',gateway:{}});
    const courseId='826336470852',courseWorkId='123456';
    await docs.register({courseId,courseWorkId,assignmentCode:code,classroomState:'PUBLISHED'});
    await docs.sync({courseId,courseWorkId,submissions:[{id:'fixture-submission',userId:'fixture-user',documentId:'fixture-document'}]});
    let doc=documentFixture();
    const plan=await docs.plan({documentId:doc.documentId,document:doc});
    doc=documentFixture(doc.documentId,plan.url);
    assert.equal((await docs.verify({documentId:doc.documentId,document:doc})).status,'linked');
    assert.deepEqual(await list(),original);
    await f.pool.query(`INSERT INTO speaking_homework.doctor_prompt_delivery
      (engine,course_id,course_work_id,class_id,assignment_code,content_version,prompt_version,published_at,eligible_from,publication_proof_sha256,urls,activated_at)
      VALUES('independent',$1,$2,1293,$3,$4,'v2','2026-11-30T11:00:00Z','2026-11-30T10:00:00Z',$5,$6,'2026-12-07T11:00:00Z')`,
    [courseId,courseWorkId,code,template.digest,'c'.repeat(64),JSON.stringify({[exercise(1)]:newLink})]);
    // An older web unit that later gets a document keeps its original version.
    await f.pool.query("UPDATE speaking_independent.work_unit SET created_at='2026-11-30T10:59:00Z' WHERE id=$1",[f.session.workUnitId]);
    assert.deepEqual(await list(),original);
    await f.pool.query("UPDATE speaking_independent.work_unit SET created_at='2026-11-30T11:01:00Z' WHERE id=$1",[f.session.workUnitId]);
    // Registration was late: this session was already able to open v1 after publication.
    assert.deepEqual(await list(),original);
    await f.pool.query("UPDATE speaking_independent.work_unit SET created_at='2026-12-07T11:00:01Z' WHERE id=$1",[f.session.workUnitId]);
    const updated=await list();
    assert.equal(updated.needed[0].exercise_url,newLink);
    assert.equal(updated.needed[0].prompt_version,'v2');
    assert.equal(updated.needed[0].exercise_id,original.needed[0].exercise_id);
    assert.equal(updated.needed[0].practice_count,2);
    assert.deepEqual(updated.sharedCatalog,original.sharedCatalog);
    assert.deepEqual(await list(),updated);
    await f.pool.query('UPDATE speaking_homework.doctor_prompt_delivery SET content_version=$1',['b'.repeat(64)]);
    assert.deepEqual(await list(),original);
    await f.pool.query('UPDATE speaking_homework.doctor_prompt_delivery SET content_version=$1',[template.digest]);
    // Previously registered v2 rows keep their established historical selection.
    await f.pool.query('UPDATE speaking_homework.doctor_prompt_delivery SET activated_at=NULL');
    await f.pool.query("UPDATE speaking_independent.work_unit SET created_at='2026-11-30T11:01:00Z' WHERE id=$1",[f.session.workUnitId]);
    assert.deepEqual(await list(),updated);
    await f.pool.query("UPDATE speaking_independent.source_assignment SET state='DELETED' WHERE course_work_id=$1",[courseWorkId]);
    assert.deepEqual(await list(),original);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM speaking_independent.receipt')).rows[0].n,0);
  } finally {
    await f.db.close();
  }
});

test('inconsistent object intro evidence is visible for review through SQL, open and Docs', async () => {
  const f = await fixture({ templates: [{ ...template, requiredPracticeCount: 0,
    parts: [
      { part_key: 'object_intro', min_questions: 2 },
      { part_key: 'object_description', min_questions: 1 },
    ] }] });
  try {
    const unitId = f.session.workUnitId;
    const documentId = 'object-intro-review-doc';
    await f.pool.query("UPDATE speaking_independent.work_unit SET document_id=$2,tab_id='t.0' WHERE id=$1",
      [unitId, documentId]);
    const submitted = await f.service.requestCheck({ ...f.identity, part: 'object_intro', rawUrl: url(819) });
    const job = await f.service.claimJob();
    assert.equal(job.link_id, submitted.id);
    const messages = [
      { role: 'assistant', text: 'Hãy kể tên, nguồn gốc, lý do và ghép thành đoạn mở bài.' },
      { role: 'user', text: 'Bố tặng tôi chiếc đồng hồ màu đen để chúc mừng tôi tốt nghiệp.' },
      { role: 'assistant', text: 'Bạn đã nêu rõ món đồ, nguồn gốc và lý do trong đoạn mở bài.' },
    ];
    const evidence = ['identity', 'origin', 'reason', 'combined'].map(stage => ({
      stage, questionMessage: 1, questionText: messages[0].text,
      answerMessage: 2, answerQuote: messages[1].text, feedbackMessage: 3,
    }));
    let reads = 0;
    const check = input => checkObjectSubmission(input, {
      readShare: async () => ({ messages, source: 'fixture' }),
      analyzeObject: async () => ({ confidence: 0.98, rounds: ++reads === 1 ? [{ evidence }] : [] }),
      analyzeCompletion: async () => ({ completed: false, confidence: 1 }),
    });
    await runSpeakingCheckJob(f.service.workerService(job), job, check);
    assert.equal(reads, 2);
    const opened = await f.service.open(f.identity);
    assert.equal(opened.links[0].check_code, 'CHECK_REVIEW_REQUIRED');
    assert.equal(opened.links[0].retryable, true);
    assert.equal(opened.links[0].evidence.countVerified, false);

    let text = '', link = '', writes = 0;
    const get = async () => ({ documentId, revisionId: 'revision-' + writes, tabs: [
      { tabProperties: { tabId: 't.0' }, documentTab: { body: { content: [
        { paragraph: { elements: [{ textRun: { content: code + '\n' } }] } },
        { table: { tableRows: [
          { tableCells: [{ content: [{ paragraph: { elements: [{ textRun:
            { content: 'TÌNH TRẠNG NỘP BÀI SPEAKING\n' } }] } }] }] },
          { tableCells: [{ content: [{ paragraph: { elements: [{ startIndex: 100,
            endIndex: 101 + text.length, textRun: { content: text + '\n', textStyle: { link: { url: link } } } }] } }] }] },
        ] } },
      ] } } },
    ] });
    const writer = createSpeakingProgressDocsWorker({ pool: f.pool, schema: 'speaking_independent',
      gateway: { get, async write(_id, body) {
        writes++;
        text = body.requests.find(item => item.insertText).insertText.text.trimEnd();
        link = body.requests.find(item => item.updateTextStyle?.textStyle?.link)
          .updateTextStyle.textStyle.link.url;
        return { ok: true };
      } },
    });
    await writer.once(unitId);
    assert.match(text, /Mở bài tả vật: cần kiểm tra lại/);
    assert.match(link, /teacher-progress\.html/);
    assert.equal(writes, 1);
    assert.equal((await f.service.open(f.identity)).docsProgress.status, 'verified');
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.receipt')).rows[0].n, 0);
  } finally {
    await f.db.close();
  }
});

test('a review snapshot is bound to its link, retries by request ID and expires without deleting the result',async()=>{
  const f=await fixture();
  try {
    const app=createIndependentApp({service:f.service,teacher:createSpeakingTeacherProgress({pool:f.pool,source:f.source})});
    const base='/api/speaking-homework-independent';
    const submitted=await f.service.requestCheck({...f.identity,part:'reason_action',rawUrl:url(991)});
    const job=await f.service.claimJob();
    const {conversationSnapshot}=await import('../src/speaking-conversation-snapshot.js');
    const snapshot=conversationSnapshot({messages:[
      {role:'assistant',text:'Why do people keep journals?'},
      {role:'user',text:'I use a journal to recall ideas I want to work on.'}
    ]});
    const adapter=f.service.workerService(job);
    await adapter.completeCheck({fingerprint:snapshot.fingerprint,questionCount:1,
      qualityPassed:false,checkCode:'CHECK_REVIEW_REQUIRED',reviewSnapshot:snapshot});
    const site=await request(app).post(base+'/open').send(f.identity).expect(200);
    assert.equal(site.body.links[0].check_code,'CHECK_REVIEW_REQUIRED');
    assert.equal(JSON.stringify(site.body).includes(snapshot.messages[1].text),false);
    const teacherPath=base+'/teacher/progress/units/'+f.session.workUnitId+'/review/'+submitted.id;
    await request(app).get(teacherPath).expect(403);
    const result=await request(app).get(teacherPath).set('Cookie','teacher=allowed').expect(200);
    assert.equal(result.headers['cache-control'],'private, no-store');
    assert.deepEqual(result.body.snapshot.messages,snapshot.messages);
    const scope={linkId:submitted.id,requestId:exercise(992)};
    await request(app).post(base+'/checks/retry').send({...f.identity,studentRef:exercise(99),...scope}).expect(403);
    const retry=()=>request(app).post(base+'/checks/retry').send({...f.identity,...scope}).expect(202);
    assert.equal((await retry()).body.check.id,submitted.id);
    assert.equal((await retry()).body.check.id,submitted.id);
    const replay=await f.service.claimJob();
    assert.equal(replay.link_id,submitted.id);
    assert.notEqual(replay.owner,job.owner);
    assert.equal((await f.service.workerService(replay).getReviewConversation()).fingerprint,snapshot.fingerprint);
    await assert.rejects(adapter.completeCheck({}),{code:'STALE_JOB'});
    await f.service.workerService(replay).completeCheck({fingerprint:snapshot.fingerprint,questionCount:1,
      qualityPassed:false,checkCode:'CHECK_REVIEW_REQUIRED',reviewSnapshot:snapshot});
    assert.equal((await retry()).body.check.status,'rejected');
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.review_retry')).rows[0].n,1);
    await f.pool.query("UPDATE speaking_independent.review_snapshot SET expires_at=statement_timestamp()-interval '1 second'");
    const expired=await request(app).get(teacherPath).set('Cookie','teacher=allowed').expect(200);
    assert.equal(expired.body.status,'expired');
    assert.equal(expired.body.snapshot,undefined);
    await f.service.purgeReviewSnapshots();
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.review_snapshot')).rows[0].n,0);
    assert.equal((await request(app).post(base+'/open').send(f.identity).expect(200)).body.links[0].fingerprint,snapshot.fingerprint);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.receipt')).rows[0].n,0);
  } finally {await f.db.close();}
});

test('an image-only practice share asks for text without retrying the AI or claiming practice',async()=>{
  const f=await fixture();
  try {
    const created=await f.service.requestPracticeCheck({...f.identity,slot:1,exerciseId:exercise(1),rawUrl:url(993)});
    const job=await f.service.claimJob();
    const check=await runPracticeCheckJob(f.service,job,{
      readShare:async()=>{throw Object.assign(new Error('non-text'),{code:'SHARE_NON_TEXT_TURN'});},
      analyze:async()=>assert.fail('No AI call for unreadable content')
    });
    assert.equal(check.status,'rejected');
    const {practiceLinks:[link]}=await f.service.open(f.identity);
    assert.equal(link.id,created.id);
    assert.equal(link.check_code,'SHARE_NON_TEXT_TURN');
    assert.match(link.evidence.checkMessage,/Share có chữ/);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.review_snapshot')).rows[0].n,0);
  } finally {await f.db.close();}
});

test('a resent Share reuses the verified result until its conversation changes',async()=>{
  const f=await fixture();
  try {
    const {conversationSnapshot}=await import('../src/speaking-conversation-snapshot.js');
    let current={messages:[{role:'user',text:'An initial answer about my favourite object.'}]};
    let reads=0;
    const service=createIndependentSpeaking({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',
      readShareForRevision:async()=>{reads++;return current;}});
    const input={...f.identity,part:'reason_action',rawUrl:url(994)};
    const first=await service.requestCheck(input);
    const worker=service.workerService(await service.claimJob());
    const {fingerprint}=conversationSnapshot(current);
    await worker.completeCheck({fingerprint,questionCount:1,qualityPassed:false});
    const same={...input,previousLinkId:first.id};
    assert.deepEqual(await service.requestCheck(same),{id:first.id,status:'rejected'});
    assert.equal(await service.claimJob(),null);
    assert.equal(reads,1);
    current={messages:[...current.messages,{role:'user',text:'A complete revision with a specific example.'}]};
    const next=await service.requestCheck(same);
    assert.notEqual(next.id,first.id);
    assert.equal((await service.open(f.identity)).links[0].revision,2);
    assert.equal((await f.pool.query("SELECT fingerprint FROM speaking_independent.link WHERE id=$1",[first.id])).rows[0].fingerprint,fingerprint);
    await assert.rejects(service.requestCheck(same),{code:'CHECK_REVISION_CHANGED'});
    assert.equal((await service.claimJob()).link_id,next.id);
  } finally {await f.db.close();}
});

test('a rejected Share from the previous checker revision can use the same link in the new checker',async()=>{
  const f=await fixture();
  try {
    const current={messages:[{role:'user',text:'An initial draft for the same fixture Share.'}]};
    const fingerprint=(await import('../src/speaking-conversation-snapshot.js')).conversationSnapshot(current).fingerprint;
    const service=createIndependentSpeaking({pool:f.pool,source:f.source,accessSecret:'fixture-secret-32-characters-long-only',
      readShareForRevision:async()=>assert.fail('An older checker revision must enter the new queue')});
    const query={...f.identity,part:'reason_action',rawUrl:url(993)};
    const previous=await service.requestCheck(query);
    const worker=service.workerService(await service.claimJob());
    await worker.completeCheck({fingerprint,questionCount:1,qualityPassed:false});
    await f.pool.query("UPDATE speaking_independent.link SET evidence=jsonb_set(evidence,'{checkerRevision}',to_jsonb($2::text)) WHERE id=$1",
      [previous.id,'speaking-20261207-review-v1']);
    const currentRequest=await service.requestCheck({...query,previousLinkId:previous.id});
    assert.notEqual(currentRequest.id,previous.id);
    assert.equal((await service.claimJob()).link_id,currentRequest.id);
    const {links:[link]}=await service.open(f.identity);
    assert.equal(link.revision,2);
    assert.equal(link.share_url,query.rawUrl);
  } finally {await f.db.close();}
});

test('Chèn điểm giữa đi qua lưu link, kiểm lại, báo đúng bước thiếu và cấp một biên nhận', async () => {
  const f = await fixture({ templates: [{ ...template, title: 'Lesson 4 QA', lesson: 4,
    requiredPracticeCount: 0, parts: [{ part_key: 'insert_middle', min_questions: 3 }] }] });
  try {
    const app = createIndependentApp({ service: f.service });
    const base = '/api/speaking-homework-independent';
    const chat = [
      { role: 'assistant', text: 'Chèn X giữa A và B để giải thích sự liên hệ.' },
      { role: 'user', text: 'Em sẽ giải thích mắt xích X giữa nguyên nhân và kết quả.' },
      { role: 'assistant', text: 'Em thử nối rẻ vé xe với giảm khói.' },
      { role: 'user', text: 'Vé rẻ khiến người dân ít dùng ô tô nên giảm khói thải.' },
      { role: 'assistant', text: 'Giờ tự trả lời. Why should people use public libraries?' },
      { role: 'user', text: 'They can borrow more books, making it easier to read often and learn new ideas.' },
    ];
    const open = async () => (await request(app).post(base + '/open').send(f.identity).expect(200)).body;
    const submitLink = share => request(app).post(base + '/checks/request')
      .send({ ...f.identity, part: 'insert_middle', url: share }).expect(202);
    const withWorker = async (snapshot, analysis, requireSaved = false) => {
      const job = await f.service.claimJob();
      assert.equal(job.kind, 'check_main');
      const adapter = f.service.workerService(job);
      const saved = await adapter.getReviewConversation();
      if (requireSaved) assert.deepEqual(saved.messages, snapshot);
      await runSpeakingCheckJob({ ...adapter, getReviewConversation: async () =>
        saved || { messages: snapshot, source: 'fixture' } }, job, (input, deps) =>
        checkSubmission(input, { ...deps, analyzeStages: async () => analysis }));
    };
    const noFree = { status: 'not_observed', promptId: null, answerId: null };
    const found = (promptId, answerId) => ({ status: 'found', promptId, answerId });
    const guided = { introduction: found('C1', 'H2'), guided: found('C3', 'H4'), free: noFree };
    await submitLink(url(551));
    const pending = (await open()).links[0];
    assert.equal(pending.check_status, 'pending');
    await withWorker(chat.slice(0, 4), { ...guided, free: { ...noFree, status: 'insufficient_context' } });
    const review = (await open()).links[0];
    assert.equal(review.id, pending.id);
    assert.equal(review.share_url, url(551));
    assert.equal(review.check_code, 'CHECK_REVIEW_REQUIRED');
    assert.equal(review.retryable, true);
    const retry = { ...f.identity, linkId: review.id, requestId: exercise(551) };
    for (let copy = 0; copy < 2; copy++) {
      const response = await request(app).post(base + '/checks/retry').send(retry).expect(202);
      assert.equal(response.body.check.id, review.id);
    }
    await withWorker(chat.slice(0, 4), guided, true);
    const missing = (await open()).links[0];
    assert.equal(missing.id, review.id);
    assert.equal(missing.check_code, 'PRACTICE_INCOMPLETE');
    assert.match(missing.evidence.checkMessage, /thiếu phần luyện tự do/);
    assert.equal(missing.evidence.insertionStages.free, 'not_observed');
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.receipt')).rows[0].n, 0);
    await submitLink(url(552));
    await withWorker(chat, { ...guided, free: found('C5', 'H6') });
    assert.equal((await open()).links[0].check_status, 'accepted');
    const receipt = await f.service.finish(f.identity);
    assert.equal((await f.service.finish(f.identity)).id, receipt.id);
    assert.equal((await open()).receipt.id, receipt.id);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM speaking_independent.receipt')).rows[0].n, 1);
  } finally {
    await f.db.close();
  }
});

for(const matched of [true,false]) test('server recheck receipt with matching owner '+matched,async t=>{
  const f=await fixture({templates:[{...template,parts:[template.parts[1]],requiredPracticeCount:0}]});
  t.after(()=>f.db.close());
  const input={...f.identity,part:'reason_action',rawUrl:url(44)};
  const first=await f.service.requestCheck(input);
  await f.pool.query("UPDATE speaking_independent.job SET status='review',attempts=5,last_error='SHARE_TOO_LONG' WHERE link_id=$1",[first.id]);
  const next=await f.service.requestCheck(input);
  assert.notEqual(next.id,first.id);
  await f.db.exec(`
    UPDATE speaking_independent.profile SET kind='document';
    UPDATE speaking_independent.work_unit SET origin='document',context_key='document:test',document_id='doc',tab_id='tab';
    INSERT INTO speaking_independent.document_binding SELECT 'doc','tab',assignment_code,id,'1',template_digest,now() FROM speaking_independent.work_unit;
    INSERT INTO speaking_independent.source_assignment VALUES('826336470852','work','${code}',1293,'IC2304','lesson','PUBLISHED',now());
    INSERT INTO speaking_independent.source_binding(course_id,course_work_id,submission_id,google_user_id,document_id,student_ref,assignment_code,cta_verified_at,work_unit_id,status)
      SELECT '826336470852','work','sub','fixture-user','doc','${ref}',assignment_code,now(),id,'linked' FROM speaking_independent.work_unit;`);
  const original=f.source.context;
  f.source.context=async i=>{
    const c=await original(i);
    return {...c,member:{...c.member,google_user_id:matched?'fixture-user':'other'}};
  };
  const j=await f.service.claimJob();
  assert.equal(await runSpeakingCheckJob(f.service.workerService(j),j,async()=>({kind:'pass',fingerprint:fingerprint(4),count:2})),'accepted');
  const outcome=(await f.pool.query('SELECT result FROM speaking_independent.job WHERE id=$1',[j.id])).rows[0].result;
  assert.equal(outcome.autoFinish,matched?'submitted':'owner_changed',JSON.stringify(outcome));
  const receipts=(await f.pool.query('SELECT id FROM speaking_independent.receipt')).rows;
  assert.equal(receipts.length,matched?1:0);
  if(matched) assert.equal((await f.service.finish(f.identity)).id,receipts[0].id);
});

test('linked shares reserve individual links and fingerprints with the receipt',async t=>{
  const f=await fixture({templates:[{...template,parts:[template.parts[1]],requiredPracticeCount:0}]});
  t.after(()=>f.db.close());
  const migration=await readFile(new URL('../ops/migrations/202612170901_speaking_share_components.sql',import.meta.url),'utf8');
  await f.db.exec('BEGIN;'+migration+'COMMIT;');
  const rawUrl=url(42)+' '+url(43);
  await f.service.requestCheck({...f.identity,part:'reason_action',rawUrl});
  const j=await f.service.claimJob();
  assert.equal(j.share_url,rawUrl);
  const continuation=[{fingerprint:fingerprint(1)},{fingerprint:fingerprint(2)}];
  await f.service.workerService(j).completeCheck({fingerprint:fingerprint(3),questionCount:2,qualityPassed:true,evidence:{continuation}});
  const r=await f.service.finish(f.identity);
  assert.equal((await f.service.finish(f.identity)).id,r.id);
  const keys=(await f.pool.query("select component from speaking_independent.share_component where namespace='course'")).rows.map(r=>r.component);
  assert.equal(keys.length,5);
  assert.ok(keys.includes('s:'+url(43).split('/').pop()));
  assert.ok(keys.includes('f:'+fingerprint(1)));
  for(const [key,hash] of [[url(43).split('/').pop(),fingerprint(5)],['another',fingerprint(1)]]){
    await assert.rejects(f.pool.query("insert into speaking_homework.conversation_claim(course_id,share_id,fingerprint,source_kind,source_id,independent_unit_id) select course_id,$1,$2,source_kind,gen_random_uuid(),independent_unit_id from speaking_homework.conversation_claim limit 1",[key,hash]),e=>e.code==='23505');
  }
});

test('Speaking handoff checks the stored prefix before accepting a linked revision',async t=>{
  const f=await fixture();t.after(()=>f.db.close());
  const {conversationSnapshot}=await import('../src/speaking-conversation-snapshot.js');
  const {joinSpeakingShares}=await import('../src/speaking-share-reader.js');
  const ask='Tell me about a time you met an old friend while travelling abroad last year.';
  const menu='\n\n---\n\nIf you want, I can:\n\n- Explain\n- Repeat\n- Continue';
  const user=text=>({role:'user',text}),bot=text=>({role:'assistant',text});
  const original=conversationSnapshot({messages:[user('I flew to London.'),bot(ask)]});
  const requestLink=async rawUrl=>{
    await f.service.requestCheck({...f.identity,part:'reason_action',rawUrl});
    return f.service.workerService(await f.service.claimJob());
  };
  await (await requestLink(url(81))).completeCheck({fingerprint:original.fingerprint,questionCount:1,
    qualityPassed:false,checkCode:'CHECK_REVIEW_REQUIRED',reviewSnapshot:original});
  for(const changed of [true,false]){
    const chain=joinSpeakingShares([{messages:[user(changed?'I flew to Paris.':'I flew to London.'),bot(ask+menu)]},
      {messages:[user('noi tiep'),bot('Which chat?'),user('IZONE • TIẾP TỤC BUỔI LUYỆN\n'+ask),
        bot('Go on.'),user('My friend was at the gate.'),bot('Thanks!')]}]);
    const snapshot=conversationSnapshot(chain);
    const worker=await requestLink(url(81)+' '+url(changed?82:83));
    const out=await worker.completeCheck({fingerprint:snapshot.fingerprint,questionCount:2,
      qualityPassed:true,snapshot,evidence:{continuation:chain.continuation}});
    assert.equal(out.status,changed?'rejected':'accepted');
    const state=await f.service.open(f.identity);
    if(changed)assert.equal(state.links[0].check_code,'SHARE_CONTINUATION_INVALID');
  }
});
