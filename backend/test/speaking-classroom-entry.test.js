import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { createSpeakingClassroomEntry } from '../src/speaking-classroom-entry.js';
import { createSpeakingClassroomCopyBoundary } from '../src/speaking-classroom-copy-boundary.js';
import { createIndependentSpeaking } from '../src/speaking-independent.js';
import { createIndependentApp } from '../src/speaking-independent-server.js';
import { SpeakingHomeworkError } from '../src/speaking-homework.js';
import { createSpeakingClassroomCtaWriter } from '../src/speaking-classroom-cta.js';

const assignmentCode='67-speaking-ly_do_hanh_vi';
const target={
  courseId:'910000000001',courseWorkId:'910000000002',googleUserId:'100000000000000000001',
  documentId:'fixture-classroom-doc',tabId:'fixture-classroom-tab',submissionId:'fixture-classroom-submission',
  revisionId:'rev-1',assignmentCode,
};
const version='a'.repeat(64);
const actualTemplate={lesson:6,title:'Bài Speaking đã giao',assignmentCode,digest:version,parts:[],doctorEnabled:false};
const url='https://example.test/speaking-fixture';
const secret='speaking-classroom-fixture-access-secret';
const credential='x'.repeat(100);
const scope={documentId:target.documentId,assignmentCode,version};
const prefix='/api/speaking-homework-independent';

async function fixture(t) {
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec("CREATE SCHEMA mapping; CREATE SCHEMA speaking_homework; CREATE ROLE speaking_homework_api; " +
    "CREATE TABLE mapping.classroom_course_mapping(erp_course_class_id bigint PRIMARY KEY); " +
    "CREATE TABLE mapping.student_mapping_review(public_id uuid PRIMARY KEY); " +
    "CREATE TABLE speaking_homework.assignment_template(page_path text CONSTRAINT assignment_template_page_path_check CHECK(page_path='lesson-6.html'));");
  async function migration(name) {
    await db.exec(await readFile(new URL('../ops/migrations/'+name+'.sql',import.meta.url),'utf8'));
  }
  await migration('202609270001_speaking_homework_candidate');
  await migration('202609290003_speaking_lesson4_practice');
  await db.exec("ALTER TABLE speaking_homework.conversation_claim DROP CONSTRAINT conversation_claim_source_kind_check, " +
    "ADD CONSTRAINT conversation_claim_source_kind_check CHECK(source_kind IN ('homework','practice','legacy'))");
  await migration('202610080530_speaking_independent_intake');
  await migration('202612050001_speaking_classroom_registry');
  await migration('202612050002_speaking_classroom_copy');
  await migration('202612050003_speaking_classroom_entry');
  await migration('202612050004_speaking_classroom_cta_write');
  const query=db.query.bind(db);
  const pool={query,connect:async()=>({query,release(){}})};
  const copyBoundary=createSpeakingClassroomCopyBoundary(pool);
  await query('INSERT INTO speaking_independent.classroom_assignment VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[
    target.courseId,target.courseWorkId,assignmentCode,'DEV K56','Speaking ở lớp DEV','fixture-template',
    '2026-12-05T10:00:00Z',JSON.stringify(actualTemplate),version,
  ]);
  await copyBoundary.reserveVerifiedCopy(target,version);
  const state={ now:Date.parse('2026-12-05T12:00:00Z'),calls:0,active:true,url };
  const catalogue={context:async()=>({template:{...actualTemplate,title:'Phiên bản danh mục mới',digest:'b'.repeat(64)},exercises:[]})};
  const registry={ async verifyRegisteredCopy(input,{includeDocument=false}={}) {
    state.calls++;
    for(const field of ['documentId','googleUserId','courseId','courseWorkId','submissionId','assignmentCode'])
      assert.equal(input[field],target[field]);
    assert.equal(input.version,version);
    if(!state.active) throw new SpeakingHomeworkError('CLASSROOM_ERP_REVIEW_REQUIRED','Cần đối soát',403);
    return {...target,revisionId:'rev-2',ctaUrl:state.url,studentName:'Học viên QA',className:'DEV K56',studentEmail:'qa@example.test',lesson:actualTemplate.lesson,
      ...(includeDocument?{document:structuredClone(state.document)}:{})};
  }};
  const events=[];
  const classroomEntry=createSpeakingClassroomEntry({
    pool,registry,catalogue,copyBoundary,googleClientId:'qa-client-id',
    verifyGoogle:async input=>{assert.equal(input,credential);return state.account;},
    clock:()=>state.now,log:event=>events.push(event),
  });
  const service=createIndependentSpeaking({pool,source:catalogue,accessSecret:secret,classroomEntry});
  const http=createIndependentApp({service,classroomEntry});
  return {pool,state,events,registry,copyBoundary,post:path=>request(http).post(prefix+path)};
}

test('Speaking opens the pinned Homework through the verified Docs and a single-use Google challenge',async t=>{
  const {pool,state,events,post}=await fixture(t);
  const challenge=async (input=scope,status=200)=>post('/classroom-entry/challenge').send(input).expect(status);
  const login=async (input=scope,status=200)=>post('/classroom-entry/login').send({...input,credential}).expect(status);
  const changes=()=>pool.query('SELECT count(*)::int AS n FROM speaking_independent.work_unit');
  await challenge(scope,404);
  await pool.query('UPDATE speaking_independent.classroom_copy SET cta_url=$1,cta_verified_revision=$2,cta_verified_at=now() WHERE document_id=$3',
    [url,'rev-2',target.documentId]);
  await challenge({...scope,version:'c'.repeat(64)},404);
  await challenge({...scope,documentId:'different-classroom-doc'},404);
  const first=await challenge();
  assert.equal(first.headers['cache-control'],'no-store');
  assert.equal(first.body.googleClientId,'qa-client-id');
  const owner={sub:target.googleUserId,nonce:first.body.nonce,email:'qa@example.test',email_verified:true};
  state.account={...owner,sub:'100000000000000000002'};
  await login(scope,401);
  assert.equal(state.calls,0);
  state.account={...owner,email:'other@example.test'};
  await login(scope,401);
  assert.equal((await changes()).rows[0].n,0);
  state.account=owner;
  const {session}= (await login()).body;
  assert.equal(session.assignment.title,actualTemplate.title);
  assert.equal(session.assignment.digest,version);
  assert.equal(session.className,'DEV K56');
  assert.equal(session.documentId,scope.documentId);
  const identity={ accessToken:session.accessToken,studentRef:session.studentRef };
  const opened=await post('/open').send(identity).expect(200);
  assert.equal(opened.body.workUnitId,session.workUnitId);
  assert.equal(opened.body.documentId,scope.documentId);
  await login(scope,401);
  const second=await challenge();
  state.account={...owner,nonce:second.body.nonce};
  const secondSession=(await login()).body.session;
  assert.equal(secondSession.workUnitId,session.workUnitId);
  assert.notEqual(secondSession.accessToken,identity.accessToken);
  assert.equal((await changes()).rows[0].n,1);
  state.url='https://example.test/other';
  await post('/open').send(identity).expect(403);
  state.url=url;
  state.active=false;
  await post('/open').send(identity).expect(403);
  state.active=true;
  await post('/classroom-entry/logout').send(identity).expect(200);
  await post('/open').send(identity).expect(403);
  state.now+=3600001;
  await post('/open').send({accessToken:secondSession.accessToken,studentRef:session.studentRef}).expect(403);
  assert.equal(events.length,2);
  assert.ok(events.every(e=>e.courseWorkId===target.courseWorkId && !Object.hasOwn(e,'email')));
});

function copyDocument(){
  const color={color:{rgbColor:{red:0.5,green:0.5,blue:0.5}}};
  const line=(content,startIndex)=>({paragraph:{elements:[
    {startIndex,endIndex:startIndex+content.length,textRun:{content,textStyle:{foregroundColor:color,bold:true}}},
  ]}});
  return {documentId:target.documentId,revisionId:'rev-1',title:'Homework QA',tabs:[{
    tabProperties:{tabId:target.tabId},documentTab:{body:{content:[
      line('SPEAKING - HOMEWORK\n'+assignmentCode+'\n',1),
      line('NHẤN VÀO ĐÂY ĐỂ LUYỆN TẬP SPEAKING\n',75),
      line('TÌNH TRẠNG NỘP BÀI SPEAKING\n',130),
    ]}},
  }]};
}

test('CTA writer checks the revision, restores Google punctuation style and reconciles a lost write response',async t=>{
  const {pool,state,registry,copyBoundary,post}=await fixture(t);
  state.document=copyDocument();
  const logs=[],writes=[];
  const gateway={
    get:async id=>{assert.equal(id,target.documentId);return structuredClone(state.document);},
    write:async (id,body)=>{
      assert.equal(id,target.documentId);
      assert.equal(body.writeControl.requiredRevisionId,state.document.revisionId);
      writes.push(body);
      const paragraph=state.document.tabs[0].documentTab.body.content[1].paragraph;
      const [element]=paragraph.elements;
      const [link,restore]=body.requests.map(request=>request.updateTextStyle);
      assert.equal(link.range.startIndex,element.startIndex);
      assert.equal(link.range.endIndex,element.endIndex-1);
      assert.equal(restore.range.startIndex,element.endIndex-1);
      assert.equal(restore.range.endIndex,element.endIndex);
      const original=element.textRun;
      paragraph.elements=[
        {...element,endIndex:element.endIndex-1,textRun:{
          content:original.content.slice(0,-1),
          textStyle:{...original.textStyle,...link.textStyle},
        }},
        {...element,startIndex:element.endIndex-1,textRun:{
          content:'\n',textStyle:{...original.textStyle,...restore.textStyle},
        }},
      ];
      state.document.revisionId='rev-2';
      state.url=link.textStyle.link.url;
      throw Error('deadline reached after Google committed');
    },
  };
  const writer=createSpeakingClassroomCtaWriter({pool,copyBoundary,registry,gateway,log:e=>logs.push(e)});
  const input={...target,version};
  await post('/classroom-entry/challenge').send(scope).expect(404);
  const linked=await writer.write(input);
  assert.equal(linked.status,'verified');
  assert.equal(linked.wrote,true);
  assert.equal(new URL(linked.url).searchParams.get('contentVersion'),version);
  assert.equal(writes.length,1);
  const recorded=await pool.query('SELECT cta_url,cta_verified_revision FROM speaking_independent.classroom_copy');
  assert.deepEqual(recorded.rows,[{cta_url:linked.url,cta_verified_revision:'rev-2'}]);
  const replay=await writer.write(input);
  assert.equal(replay.wrote,false);
  assert.equal(writes.length,1);
  assert.equal(logs[0].event,'speaking_classroom_cta_write_response_unknown');
  const challenge=await post('/classroom-entry/challenge').send(scope).expect(200);
  state.account={sub:target.googleUserId,email:'qa@example.test',email_verified:true,nonce:challenge.body.nonce};
  const {session}=(await post('/classroom-entry/login').send({...scope,credential}).expect(200)).body;
  const opened=await post('/open').send({accessToken:session.accessToken,studentRef:session.studentRef}).expect(200);
  assert.equal(opened.body.documentId,scope.documentId);
  assert.equal(opened.body.workUnitId,session.workUnitId);
});
