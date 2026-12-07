import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { createSpeakingClassroomEntry } from '../src/speaking-classroom-entry.js';
import { createSpeakingClassroomCopyBoundary } from '../src/speaking-classroom-copy-boundary.js';
import { createIndependentSpeaking } from '../src/speaking-independent.js';
import { createIndependentApp } from '../src/speaking-independent-server.js';
import {createSpeakingTeacherProgress} from '../src/speaking-teacher-progress.js';
import {createSpeakingClassroomTeacher} from '../src/speaking-classroom-teacher.js';
import { SpeakingHomeworkError } from '../src/speaking-homework.js';
import { classroomSpeakingCard,writeIndependentDocument } from '../src/speaking-independent-documents.js';
import { speakingStatusCell } from '../src/speaking-independent-status.js';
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

async function fixture(t,erpIdentity=null,{multi=false,initialTemplate=actualTemplate}={}) {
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
  await migration('202612050005_speaking_classroom_erp_identity');
  await migration('202612050006_speaking_classroom_teacher_read');
  await migration('202612070001_speaking_classroom_multi_card');
  const query=db.query.bind(db);
  const pool={query,connect:async()=>({query,release(){}})};
  const copyBoundary=createSpeakingClassroomCopyBoundary(pool);
  await query('INSERT INTO speaking_independent.classroom_assignment VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[
    target.courseId,target.courseWorkId,assignmentCode,'DEV K56','Speaking ở lớp DEV','fixture-template',
    '2026-12-05T10:00:00Z',JSON.stringify(initialTemplate),version,
  ]);
  await copyBoundary.reserveVerifiedCopy({...target,erpIdentity,studentName:'Học viên QA'},version);
  const state={ templates:new Map([[assignmentCode,initialTemplate]]),now:Date.parse('2026-12-05T12:00:00Z'),calls:0,active:true,url,erpIdentity };
  const catalogue={context:async()=>({template:{...actualTemplate,title:'Phiên bản danh mục mới',digest:'b'.repeat(64)},exercises:[]})};
  const registry={ async verifyRegisteredCopy(input,{includeDocument=false}={}) {
    state.calls++;
    for(const field of ['documentId','courseId','courseWorkId','submissionId'])
      assert.equal(input[field],target[field]);
    if(input.googleUserId!==target.googleUserId)
      throw new SpeakingHomeworkError('CLASSROOM_COPY_OWNER_CHANGED','Invalid owner',403);
    const cardTemplate=state.templates.get(input.assignmentCode);
    assert.equal(input.version,cardTemplate.digest);
    if(!state.active) throw new SpeakingHomeworkError('CLASSROOM_ERP_REVIEW_REQUIRED','Cần đối soát',403);
    const card=multi && classroomSpeakingCard(state.document,input);
    return {...target,assignmentCode:input.assignmentCode,revisionId:card?.revision||'rev-2',
      ctaUrl:card?card.fragments.every(f=>f.url&&f.url===card.fragments[0].url)?card.fragments[0].url:null:state.url,
      studentName:'Học viên QA',className:'DEV K56',studentEmail:'qa@example.test',lesson:cardTemplate.lesson,erpIdentity:state.erpIdentity,
      ...(includeDocument?{document:structuredClone(state.document)}:{})};
  }};
  const events=[];
  const classroomEntry=createSpeakingClassroomEntry({
    pool,registry,catalogue,copyBoundary,googleClientId:'qa-client-id',
    verifyGoogle:async input=>{assert.equal(input,credential);return state.account;},
    clock:()=>state.now,log:event=>events.push(event),
  });
  const portal={
    async teacherIdentity(headers){
      if(!headers.cookie)throw new SpeakingHomeworkError('UNAUTHORIZED','Cần đăng nhập',401);
      return {email:headers.cookie==='teacher=allowed'?'teacher@school.example':'other@school.example',canAccessAllClasses:false};
    },
    async teacher(classId,headers){return classId===erpIdentity?.classId&&headers.cookie==='teacher=allowed';},
  };
  registry.inspectTeachingScope=async input=>{
    if(input.courseId!==target.courseId || ![target.courseWorkId,'910000000099'].includes(input.courseWorkId))
      throw new SpeakingHomeworkError('TEACHER_ENTRY_NOT_FOUND','Bài khác',404);
    return {className:'DEV K56',title:'Speaking theo bài giao',mapping:erpIdentity||{state:'unmapped'},template:actualTemplate};
  };
  registry.verifyClassroomTeacher=async (courseId,email)=>courseId===target.courseId&&email==='teacher@school.example';
  const classroomTeacher=createSpeakingClassroomTeacher({pool,registry,portal});
  const teacher=createSpeakingTeacherProgress({pool,source:catalogue,classroomTeacher});
  const service=createIndependentSpeaking({pool,source:catalogue,accessSecret:secret,classroomEntry,classroomTeacher});
  const http=createIndependentApp({service,classroomEntry,teacher});
  return {pool,state,events,registry,copyBoundary,service,asRuntime:()=>db.exec('SET ROLE speaking_independent_api'),post:path=>request(http).post(prefix+path),get:path=>request(http).get(prefix+path)};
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

for(const route of ['primary','primary has read-only access','primary has no access'])
test('CTA writer uses the selected account for write and readback after a lost response ('+route+')',async t=>{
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
  const fallback=route!=='primary';
  const writer=createSpeakingClassroomCtaWriter({pool,copyBoundary,registry,
    gateway:fallback?{
      get:async id=>{
        assert.equal(id,target.documentId);
        if(route==='primary has no access')throw Error('DOC_HTTP_403');
        const document=structuredClone(state.document);
        delete document.revisionId;
        return document;
      },
      write:async()=>assert.fail('The primary account must not write'),
    }:gateway,
    fallbackGateway:fallback?gateway:undefined, log:e=>logs.push(e)});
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
  assert.equal(logs.filter(e=>e.event==='speaking_classroom_cta_write_response_unknown').length,1);
  assert.equal(logs.filter(e=>e.event==='speaking_classroom_cta_write_account_fallback').length,fallback?2:0);
  const challenge=await post('/classroom-entry/challenge').send(scope).expect(200);
  state.account={sub:target.googleUserId,email:'qa@example.test',email_verified:true,nonce:challenge.body.nonce};
  const {session}=(await post('/classroom-entry/login').send({...scope,credential}).expect(200)).body;
  const opened=await post('/open').send({accessToken:session.accessToken,studentRef:session.studentRef}).expect(200);
  assert.equal(opened.body.documentId,scope.documentId);
  assert.equal(opened.body.workUnitId,session.workUnitId);
});

test('Speaking keeps the approved ERP member on a mapped Docs delivery and denies a changed mapping',async t=>{
  const approved={state:'mapped',classId:'49621',classCode:'QA-MAPPED',
    studentRef:'f58b1f67-c98a-4d12-8ca3-90b3f1744971'};
  const {pool,state,post}=await fixture(t,approved);
  await pool.query('UPDATE speaking_independent.classroom_copy SET cta_url=$1,cta_verified_revision=$2,cta_verified_at=now() WHERE document_id=$3',
    [url,'rev-2',target.documentId]);
  const {body:{nonce}}=await post('/classroom-entry/challenge').send(scope).expect(200);
  state.account={sub:target.googleUserId,nonce,email:'qa@example.test',email_verified:true};
  state.erpIdentity=null;
  await post('/classroom-entry/login').send({...scope,credential}).expect(403);
  state.erpIdentity=approved;
  const {body:{session}}=await post('/classroom-entry/login').send({...scope,credential}).expect(200);
  assert.equal(session.classCode,approved.classCode);
  const profile=(await pool.query('SELECT class_id,student_ref,class_code FROM speaking_independent.profile')).rows[0];
  assert.equal(String(profile.class_id),approved.classId);
  assert.equal(profile.student_ref,approved.studentRef);
  assert.notEqual(session.studentRef,approved.studentRef);
  const identity={accessToken:session.accessToken,studentRef:session.studentRef};
  await post('/open').send(identity).expect(200);
  state.erpIdentity={...approved,studentRef:'1ef73ba8-114b-448b-82d7-d9cd3bf37ce7'};
  await post('/open').send(identity).expect(403);
  assert.equal((await pool.query('SELECT student_ref FROM speaking_independent.profile')).rows[0].student_ref,approved.studentRef);
});

test('Speaking teacher portal is limited to the managed class and exact Coursework of the Docs',async t=>{
  const {pool,state,post,get}=await fixture(t);
  await pool.query('UPDATE speaking_independent.classroom_copy SET cta_url=$1,cta_verified_revision=$2,cta_verified_at=now() WHERE document_id=$3',
    [url,'rev-2',target.documentId]);
  const endpoint='/teacher/progress';
  const entryPath=endpoint+'/entry?'+new URLSearchParams({assignmentCode,documentId:target.documentId});
  await get(entryPath).expect(401);
  await get(entryPath).set('Cookie','teacher=outsider').expect(403);
  const {body:entry}=await get(entryPath).set('Cookie','teacher=allowed').expect(200);
  assert.deepEqual(entry.classroom,{courseId:target.courseId,courseWorkId:target.courseWorkId,assignmentCode});
  assert.deepEqual(entry.unitIds,[]);
  const listPath=endpoint+'/classroom/students?';
  await get(listPath+new URLSearchParams(entry.classroom)).set('Cookie','teacher=outsider').expect(403);
  const {body:empty}=await get(listPath+new URLSearchParams(entry.classroom)).set('Cookie','teacher=allowed').expect(200);
  assert.equal(empty.students.length,1);
  assert.equal(empty.students[0].name,'Học viên QA');
  assert.deepEqual(empty.students[0].units,[]);
  const {body:{nonce}}=await post('/classroom-entry/challenge').send(scope).expect(200);
  state.account={sub:target.googleUserId,nonce,email:'qa@example.test',email_verified:true};
  const {body:{session}}=await post('/classroom-entry/login').send({...scope,credential}).expect(200);
  const {body:active}=await get(listPath+new URLSearchParams(entry.classroom)).set('Cookie','teacher=allowed').expect(200);
  assert.deepEqual(active.students[0].units.map(unit=>unit.id),[session.workUnitId]);
  const {body:other}=await get(listPath+new URLSearchParams({...entry.classroom,courseWorkId:'910000000099'}))
    .set('Cookie','teacher=allowed').expect(200);
  assert.deepEqual(other.students,[]);
  const detail=endpoint+'/units/'+session.workUnitId;
  await get(detail).set('Cookie','teacher=outsider').expect(403);
  const {body:allowed}=await get(detail).set('Cookie','teacher=allowed').expect(200);
  assert.equal(allowed.id,session.workUnitId);
  assert.equal(allowed.documentId,target.documentId);
  assert.ok(allowed.documentUrl.endsWith('/edit?tab='+target.tabId));
  for(const table of ['receipt','job','link'])
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM speaking_independent.'+table)).rows[0].n,0);
});

test('same-tab cards keep independent sessions, draft and receipts through lost replies and repeat scans',async t=>{
  const initialTemplate={...actualTemplate,parts:[{part_key:'example',min_questions:0}]};
  const {pool,state,registry,copyBoundary,post,get,service,asRuntime}=await fixture(t,null,{multi:true,initialTemplate});
  const otherCode='67-speaking-cach_lam_mot_viec';
  const otherVersion='d'.repeat(64);
  const otherScope={...scope,assignmentCode:otherCode,version:otherVersion};
  const second={...initialTemplate,lesson:7,title:'Bài Speaking thứ hai',assignmentCode:otherCode,digest:otherVersion};
  state.templates.set(otherCode,second);
  await pool.query('INSERT INTO speaking_independent.classroom_assignment VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[
    target.courseId,target.courseWorkId,otherCode,'DEV K56','Speaking ở lớp DEV','fixture-template',
    '2026-12-05T10:00:00Z',JSON.stringify(second),otherVersion,
  ]);
  const baseLabel='NHẤN VÀO ĐÂY ĐỂ LUYỆN TẬP SPEAKING';
  const scopeByCode=new Map([[assignmentCode,scope],[otherCode,otherScope]]);
  const links=new Map(),statuses=new Map();
  let batchCount=0,reverse=true;
  const table=code=>{
    let index=code===assignmentCode?200:800;
    const line=(text,textStyle={})=>{
      const run={startIndex:index,endIndex:index+text.length,textRun:{content:text,textStyle}};
      index=run.endIndex;
      return run;
    };
    const para=elements=>({startIndex:elements[0].startIndex,paragraph:{elements}});
    const row=(...content)=>({tableCells:[{content}]});
    const entryParts=[baseLabel.slice(0,11),baseLabel.slice(11)];
    const button=para([...entryParts.map(text=>line(text,links.get(code)||{})),line('\n')]);
    const status=statuses.get(code);
    return {table:{tableRows:[
      row(para([line('SPEAKING - HOMEWORK\n')]),para([line(code+'\n')]),{table:{tableRows:[row(button)]}}),
      row(para([line('TÌNH TRẠNG NỘP BÀI SPEAKING\n')])),
      row(para(status?[
        line(status.text.slice(0,status.offset)),line('link này',{link:{url:status.url}}),
        line(status.text.slice(status.offset+'link này'.length)+'\n'),
      ]:[line('\n')])),
    ]}};
  };
  function redraw() {
    const codes=reverse?[otherCode,assignmentCode]:[assignmentCode,otherCode];
    state.document={documentId:target.documentId,revisionId:'r'+batchCount,tabs:[{
      tabProperties:{tabId:target.tabId},documentTab:{body:{content:codes.map(table)}},
    }]};
  }
  redraw();
  const gateway={
    get:async id=>{assert.equal(id,target.documentId);return structuredClone(state.document);},
    async write(id,{requests,writeControl}) {
      assert.equal(id,target.documentId);
      assert.equal(writeControl.requiredRevisionId,state.document.revisionId);
      const insert=requests[0].insertText;
      if(insert) {
        const code=[...scopeByCode].find(([code])=>
          speakingStatusCell(state.document,target.tabId,code).content[0].startIndex===insert.location.index)[0];
        const {range,textStyle}=requests[1].updateTextStyle;
        statuses.set(code,{text:insert.text,offset:range.startIndex-insert.location.index,url:textStyle.link.url});
      }else{
        const linked=requests.filter(request=>request.updateTextStyle.textStyle.link);
        const code=new URL(linked[0].updateTextStyle.textStyle.link.url).searchParams.get('assignmentCode');
        const fragments=classroomSpeakingCard(state.document,scopeByCode.get(code)).fragments;
        assert.deepEqual(linked.map(request=>request.updateTextStyle.range.startIndex),fragments.map(f=>f.startIndex));
        links.set(code,linked[0].updateTextStyle.textStyle);
      }
      batchCount++;
      redraw();
      if(!insert)throw Error('fixture response lost after commit');
    },
  };
  const writer=createSpeakingClassroomCtaWriter({pool,copyBoundary,registry,gateway});
  const input={...target,version};
  const otherInput={...target,assignmentCode:otherCode,version:otherVersion};
  await assert.rejects(()=>writer.write({...otherInput,googleUserId:'100000000000000000002'}),
    {code:'CLASSROOM_COPY_OWNER_CHANGED'});
  assert.equal(batchCount,0);
  links.set(otherCode,{link:{url:'https://example.test/unrelated'}});
  redraw();
  await assert.rejects(()=>writer.write(otherInput),{code:'CLASSROOM_CTA_NEEDS_REVIEW'});
  assert.equal((await writer.write(input)).wrote,true);
  links.delete(otherCode);
  reverse=false;
  redraw();
  assert.equal((await writer.write(otherInput)).wrote,true);
  for(const write of [input,otherInput])assert.equal((await writer.write(write)).wrote,false);
  assert.equal(batchCount,2);
  assert.equal(Number((await pool.query('SELECT count(*) FROM speaking_independent.classroom_copy')).rows[0].count),2);

  await asRuntime();
  assert.equal((await pool.query('SELECT current_user')).rows[0].current_user,'speaking_independent_api');
  await assert.rejects(pool.query('UPDATE speaking_independent.classroom_copy SET google_user_id=google_user_id'),
    {code:'42501'});

  async function challenge(s) {
    return (await post('/classroom-entry/challenge').send(s).expect(200)).body.nonce;
  }
  function account(nonce) {
    state.account={sub:target.googleUserId,nonce,email:'qa@example.test',email_verified:true};
  }
  async function openCard(s) {
    account(await challenge(s));
    const {body:{session}}=await post('/classroom-entry/login').send({...s,credential}).expect(200);
    const identity={accessToken:session.accessToken,studentRef:session.studentRef};
    const {body:opened}=await post('/open').send(identity).expect(200);
    assert.equal(opened.workUnitId,session.workUnitId);
    assert.equal(session.assignment.assignmentCode,s.assignmentCode);
    return {session,identity};
  }
  account(await challenge(scope));
  await post('/classroom-entry/login').send({...otherScope,credential}).expect(401);
  const first=await openCard(scope);
  const secondSession=await openCard(otherScope);
  assert.notEqual(first.session.workUnitId,secondSession.session.workUnitId);
  assert.equal(first.session.studentRef,secondSession.session.studentRef);
  const draftLinks=new Map();
  for(const [index,{session,identity}] of [first,secondSession].entries()) {
    const {body:{check}}=await post('/checks/request').send({
      ...identity,part:'example',url:'https://chatgpt.com/share/native-speaking-fixture-'+index,
    }).expect(202);
    draftLinks.set(session.workUnitId,check.id);
  }
  for(const [cardScope,{session}] of [[otherScope,secondSession],[scope,first]]) {
    const reopened=await openCard(cardScope);
    assert.equal(reopened.session.workUnitId,session.workUnitId);
    assert.equal(reopened.session.studentRef,session.studentRef);
    const {body:opened}=await post('/open').send(reopened.identity).expect(200);
    assert.equal(opened.status,'draft');
    assert.deepEqual(opened.links.map(link=>link.linkId),[draftLinks.get(session.workUnitId)]);
  }
  account(await challenge(otherScope));
  state.account.sub='100000000000000000002';
  await post('/classroom-entry/login').send({...otherScope,credential}).expect(401);
  account(await challenge(otherScope));
  const savedLink=links.get(otherCode);
  links.delete(otherCode);
  redraw();
  state.document.tabs[0].documentTab.body.content.push({
    paragraph:{elements:[{textRun:{content:'Link ngoài nút\n',textStyle:savedLink}}]},
  });
  await post('/classroom-entry/login').send({...otherScope,credential}).expect(403);
  await post('/open').send(secondSession.identity).expect(403);
  await post('/open').send(first.identity).expect(200);
  links.set(otherCode,savedLink);
  redraw();

  const finish=async identity=>(await post('/finish').send(identity).expect(200)).body.receipt.id;
  const firstReceipt=await finish(first.identity);
  assert.equal(await finish(first.identity),firstReceipt);
  const reopened=await openCard(otherScope);
  assert.equal(reopened.session.workUnitId,secondSession.session.workUnitId);
  const {rows:drafts}=await pool.query('SELECT status FROM speaking_independent.work_unit WHERE id=$1',[reopened.session.workUnitId]);
  assert.equal(drafts[0].status,'draft');
  const secondReceipt=await finish(secondSession.identity);
  assert.notEqual(firstReceipt,secondReceipt);

  // Fixture has no external AI analysis. The real Docs worker still claims and
  // completes the two final writes through the production job contract.
  await pool.query("UPDATE speaking_independent.job SET status='done' WHERE kind='analyze_homework'");
  for(let i=0;i<2;i++){
    const job=await service.claimJob();
    assert.equal(job.kind,'write_doc');
    await writeIndependentDocument(service,job,gateway);
  }
  assert.equal(await service.claimJob(),null);
  assert.equal(batchCount,4);
  for(const [s,id,title] of [[scope,firstReceipt,actualTemplate.title],[otherScope,secondReceipt,second.title]]) {
    const status=statuses.get(s.assignmentCode);
    assert.equal(new URL(status.url).searchParams.get('receipt'),id);
    const route='/teacher/receipts/'+id;
    await get(route).set('Cookie','teacher=outsider').expect(403);
    const {body:{receipt}}=await get(route).set('Cookie','teacher=allowed').expect(200);
    assert.equal(receipt.title,title);
    assert.equal(receipt.document_id,target.documentId);
  }
});
