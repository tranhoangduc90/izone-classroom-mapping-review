import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { createIndependentApp } from '../src/speaking-independent-server.js';
import { createSpeakingClassroomSource, withSpeakingClassroomReadFallback } from '../src/speaking-classroom-source.js';
import { createSpeakingClassroomRegistry } from '../src/speaking-classroom-registry.js';

const assignmentCode='67-speaking-ly_do_hanh_vi';
const sourceVersion='2026-12-05T10:00:00.000Z';
const courseId='910000000001', courseWorkId='910000000002', googleUserId='100000000000000000001';
const templateDocumentId='fixture-template', documentId='fixture-copy', submissionId='fixture-submission';
const event={courseId,courseWorkId,assignmentCode,sourceVersion,templateDocumentId};
const copyInput={courseId,courseWorkId,assignmentCode,documentId,submissionId,googleUserId,version:'a'.repeat(64)};

function documentFixture(id, code=assignmentCode) {
  const line=(content,startIndex)=>({paragraph:{elements:[{startIndex,textRun:{content}}]}});
  return {documentId:id,revisionId:'rev-'+id,tabs:[{tabProperties:{tabId:'t.0'},documentTab:{body:{content:[
    line('SPEAKING - HOMEWORK\n'+code+'\n',1),
    line('NHẤN VÀO ĐÂY ĐỂ LUYỆN TẬP SPEAKING\n',55),
    line('TÌNH TRẠNG NỘP BÀI SPEAKING\n',99),
  ]}}}]};
}

function fixture() {
  const state={mapping:'unmapped', active:true, teacher:true, title:'Bài Speaking', digest:'a'.repeat(64),
    templateIds:[templateDocumentId,'pdf-fixture'], copyIds:[documentId], owner:'student@example.test', code:assignmentCode, submissionState:'CREATED', access:true,
    sourceVersion, assigned:[googleUserId], submissionUser:googleUserId};
  const google={
    course:async id=>({id,name:'DEV lớp ngoài khóa',courseState:state.active?'ACTIVE':'ARCHIVED',ownerId:'100000000000000000009'}),
    teacher:async id=>({courseId:id,userId:state.teacher?'100000000000000000009':'unknown'}),
    teacherByAccount:async (id,email)=>{
      if(email==='100000000000000000009')
        return {courseId:id,userId:email,profile:{id:email,emailAddress:'staff@example.test'}};
      if(state.teacherAccount!==email)
        throw Object.assign(Error(),{code:'CLASSROOM_SOURCE_FORBIDDEN'});
      return {courseId:id,userId:'100000000000000000009',
        profile:{id:'100000000000000000009',emailAddress:email}};
    },
    coursework:async (id,work)=>({courseId:id,id:work,state:'PUBLISHED',workType:'ASSIGNMENT',title:state.title,
      assigneeMode:'INDIVIDUAL_STUDENTS',individualStudentsOptions:{studentIds:state.assigned},updateTime:state.sourceVersion,
      materials:state.templateIds.map(id=>({driveFile:{shareMode:'STUDENT_COPY',driveFile:{id}}}))}),
    submission:async (id,work,submission)=>({courseId:id,courseWorkId:work,id:submission,userId:state.submissionUser,state:state.submissionState,
      assignmentSubmission:{attachments:state.copyIds.map(id=>({driveFile:{id}}))}}),
    student:async (id,userId)=>({courseId:id,userId,profile:{id:userId,emailAddress:'student@example.test',name:{fullName:'Học viên thử'}}}),
    learnerCanRead:async(id,email)=>id===documentId&&email==='student@example.test'&&state.access,
    file:async id=>({id,mimeType:id==='pdf-fixture'?'application/pdf':'application/vnd.google-apps.document',
      owners:state.owners?.[id] ?? [{emailAddress:state.owner}]}),
  };
  const catalogue={
    classroomMapping:async()=>({state:state.mapping,classId:'49621',classCode:'QA-MAPPED',assignmentCode:state.legacyCode||assignmentCode}),
    classroomMember:async input=>{
      assert.equal(input.email,'student@example.test');
      return state.member || {state:'review'};
    },
    context:async({assignmentCode})=>({template:{assignmentCode,digest:state.digest,title:'Speaking Lesson 6'}}),
  };
  const documents={get:async id=>{
    state.reads?.push(id);
    if(id===documentId && state.copyReadError)throw Object.assign(Error(),{code:state.copyReadError});
    const checked=documentFixture(id,state.code);
    if(id===documentId&&state.link)
      checked.tabs[0].documentTab.body.content[1].paragraph.elements[0].textRun.textStyle={link:{url:state.link}};
    if((id===templateDocumentId&&state.templateReadOnly)||(id===documentId&&state.copyReadOnly))
      delete checked.revisionId;
    return checked;
  }};
  return {source:createSpeakingClassroomSource({google,documents,catalogue,
    submittedReopenCourseIds:['*'],submittedOwnerEmails:['staff@example.test']}),state,catalogue};
}

test('An already verified Speaking CTA opens on the submitted copy while new issuance stays guarded',async()=>{
  const {source,state}=fixture();
  const assignment=await source.inspect(event);
  const ctaUrl='https://example.test/qa-speaking';
  const issuedCopy={ctaUrl,tabId:'t.0'};
  state.link=ctaUrl;
  state.owner='staff@example.test';
  state.submissionState='TURNED_IN';
  assert.equal((await source.verifyCopy(copyInput,assignment,{issuedCopy})).ctaUrl,ctaUrl);
  await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'CLASSROOM_COPY_OWNER_CHANGED'});
  await assert.rejects(source.verifyCopy(copyInput,assignment,{issuedCopy:{...issuedCopy,tabId:'t.9'}}),
    {code:'CLASSROOM_SUBMITTED_LINK_UNVERIFIED'});
  state.access=false;
  await assert.rejects(source.verifyCopy(copyInput,assignment,{issuedCopy}),{code:'CLASSROOM_SUBMITTED_LEARNER_ACCESS_MISSING'});
  state.access=true;
  state.submissionState='RETURNED';
  await assert.rejects(source.verifyCopy(copyInput,assignment,{issuedCopy}),{code:'CLASSROOM_COPY_OWNER_CHANGED'});
  state.owner='student@example.test';
  assert.equal((await source.verifyCopy(copyInput,assignment,{issuedCopy})).tabId,'t.0');
});

test('Speaking Classroom verifies the managed, current Coursework and personal Drive owner',async()=>{
  const {source,state}=fixture();
  const assignment=await source.inspect(event);
  assert.equal(assignment.templateDocumentId,templateDocumentId);
  assert.equal((await source.verifyCopy(copyInput,assignment)).tabId,'t.0');
  state.teacher=false;
  await assert.rejects(source.inspect(event),{code:'CLASSROOM_COURSE_NOT_MANAGED'});
  state.teacher=true; state.active=false;
  await assert.rejects(source.inspect(event),{code:'CLASSROOM_COURSE_NOT_MANAGED'});
  state.active=true; state.mapping='review';
  await assert.rejects(source.inspect(event),{code:'CLASSROOM_ERP_REVIEW_REQUIRED'});
  state.mapping='unmapped'; state.sourceVersion='2026-12-05T10:01:00.000Z';
  await assert.rejects(source.inspect(event),{code:'CLASSROOM_COURSEWORK_CHANGED'});
  state.sourceVersion=sourceVersion;
  await assert.rejects(source.verifyCopy({...copyInput,documentId:templateDocumentId},assignment),{code:'CLASSROOM_COPY_NOT_ASSIGNED'});
  await assert.rejects(source.verifyCopy({...copyInput,courseWorkId:'910000000009'},assignment),{code:'CLASSROOM_ASSIGNMENT_MISMATCH'});
  state.assigned=[];
  await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'CLASSROOM_COPY_NOT_ASSIGNED'});
  state.assigned=[googleUserId]; state.submissionUser='100000000000000000002';
  await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'CLASSROOM_COPY_OWNER_CHANGED'});
  state.submissionUser=googleUserId; state.owner='another@example.test';
  await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'CLASSROOM_COPY_OWNER_CHANGED'});
  state.owner='student@example.test'; state.copyIds=[];
  await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'CLASSROOM_COPY_ATTACHMENT_CHANGED'});
  state.copyIds=[documentId,'another-copy'];
  await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'SPEAKING_CTA_SOURCE_AMBIGUOUS'});
  state.copyIds=[documentId]; state.code='67-speaking-other';
  await assert.rejects(source.inspect(event),{code:'SPEAKING_CTA_SOURCE_AMBIGUOUS'});
});

test('internal Speaking registry pins digest per Coursework and keeps read-only checks side effect free',async t=>{
  const pool=new PGlite();t.after(()=>pool.close());
  await pool.exec('CREATE SCHEMA speaking_independent; CREATE ROLE speaking_independent_api;');
  await pool.exec(await readFile(new URL('../ops/migrations/202612050001_speaking_classroom_registry.sql',import.meta.url),'utf8'));
  const {source,state,catalogue}=fixture();
  const classroomRegistry=createSpeakingClassroomRegistry({pool,source,catalogue});
  const app=createIndependentApp({service:{},classroomRegistry,workerSecret:'test-worker-secret'});
  const route='/api/speaking-homework-independent/internal/classroom-native';
  const post=path=>request(app).post(route+path).set('x-speaking-worker-secret','test-worker-secret');
  await request(app).post(route+'/assignment').send(event).expect(401);
  await post('/copy/check').send(copyInput).expect(409);
  const dry=await post('/assignment').send(event).expect(200);
  assert.equal(dry.body.result.status,'eligible');
  const preflight=await post('/copy/check').send({...copyInput,sourceVersion,templateDocumentId,checkOnly:true}).expect(200);
  assert.equal(preflight.body.result.status,'eligible');
  assert.equal((await pool.query('SELECT count(*)::int n FROM speaking_independent.classroom_assignment')).rows[0].n,0);
  state.mapping='mapped';
  const blocked=await post('/assignment').send({...event,checkOnly:false}).expect(409);
  assert.equal(blocked.body.error,'CLASSROOM_SPEAKING_USE_NAME_PICKER');
  assert.equal((await pool.query('SELECT count(*)::int n FROM speaking_independent.classroom_assignment')).rows[0].n,0);
  state.mapping='unmapped';
  const calls=await Promise.all([classroomRegistry.register(event),classroomRegistry.register(event)]);
  assert.equal(calls.filter(receipt=>receipt.created).length,1);
  assert.deepEqual(calls.map(receipt=>receipt.version),['a'.repeat(64),'a'.repeat(64)]);
  state.digest='b'.repeat(64);
  const alternate='fixture-template-replaced';
  state.templateIds=[alternate,'pdf-fixture'];
  const revised={...event,templateDocumentId:alternate};
  const repeated=await post('/assignment').send(revised).expect(200);
  assert.equal(repeated.body.result.templateDocumentId,alternate);
  assert.equal(repeated.body.result.version,'a'.repeat(64));
  assert.equal(repeated.body.result.created,false);
  assert.equal((await pool.query('SELECT template_document_id FROM speaking_independent.classroom_assignment')).rows[0].template_document_id,
    templateDocumentId);
  const other=await post('/assignment').send({...revised,courseWorkId:'910000000009',checkOnly:false}).expect(200);
  assert.equal(other.body.result.version,'b'.repeat(64));
  assert.equal((await pool.query('SELECT count(*)::int n FROM speaking_independent.classroom_assignment')).rows[0].n,2);
  const copy=await post('/copy/check').send(copyInput).expect(200);
  assert.equal(copy.body.result.status,'eligible');
  assert.equal(copy.body.result.documentId,documentId);
  assert.ok(!('googleUserId' in copy.body.result));
  assert.ok(!('studentName' in copy.body.result));
  await post('/copy/check').send({...copyInput,version:'b'.repeat(64)}).expect(409);
  state.mapping='mapped';
  const blockedCopy=await post('/copy/check').send(copyInput).expect(409);
  assert.equal(blockedCopy.body.error,'CLASSROOM_SPEAKING_USE_NAME_PICKER');
  await assert.rejects(classroomRegistry.verifyRegisteredCopy(copyInput,{includeDocument:true,requireUnmapped:true}),
    {code:'CLASSROOM_SPEAKING_USE_NAME_PICKER'});
});

test('A legacy registration cannot strand an already verified native copy or admit other copies',async t=>{
  const pool=new PGlite();t.after(()=>pool.close());
  await pool.exec('CREATE SCHEMA speaking_independent; CREATE ROLE speaking_independent_api; '+
    'CREATE SCHEMA speaking_homework; CREATE TABLE speaking_homework.assignment_document(document_id text);');
  for (const name of ['202612050001_speaking_classroom_registry.sql','202612050002_speaking_classroom_copy.sql',
    '202612050005_speaking_classroom_erp_identity.sql'])
    await pool.exec(await readFile(new URL('../ops/migrations/'+name,import.meta.url),'utf8'));
  await pool.exec('ALTER TABLE speaking_independent.classroom_copy ADD COLUMN cta_verified_at timestamptz');
  const {source,state,catalogue}=fixture();
  const registry=createSpeakingClassroomRegistry({pool,source,catalogue});
  await registry.register(event);
  const member={state:'mapped',classId:'49621',classCode:'QA-MAPPED',studentRef:'f58b1f67-c98a-4d12-8ca3-90b3f1744971'};
  state.member=member;
  await pool.query(`INSERT INTO speaking_independent.classroom_copy
    (document_id,tab_id,course_id,course_work_id,assignment_code,submission_id,google_user_id,template_digest,
     verified_revision,erp_class_id,erp_class_code,erp_student_ref,cta_verified_at)
    VALUES($1,'t.0',$2,$3,$4,$5,$6,$7,'qa-revision',$8,$9,$10,now())`,
  [documentId,courseId,courseWorkId,assignmentCode,submissionId,googleUserId,copyInput.version,
    member.classId,member.classCode,member.studentRef]);
  state.mapping='existing';
  assert.deepEqual((await registry.verifyRegisteredCopy(copyInput)).erpIdentity,member);
  await assert.rejects(registry.verifyRegisteredCopy(copyInput,{includeDocument:true,requireUnmapped:true}),
    {code:'CLASSROOM_SPEAKING_EXISTING_SOURCE'});
  await assert.rejects(registry.register(event),{code:'CLASSROOM_SPEAKING_EXISTING_SOURCE'});
  await assert.rejects(registry.inspectCopy(copyInput),{code:'CLASSROOM_SPEAKING_EXISTING_SOURCE'});
  for(const changed of [{documentId:'wrong-copy'},{submissionId:'wrong-submission'},{googleUserId:'100000000000000000002'}])
    await assert.rejects(registry.verifyRegisteredCopy({...copyInput,...changed}),{code:'CLASSROOM_SPEAKING_EXISTING_SOURCE'});
  state.owner='different@example.test';
  await assert.rejects(registry.verifyRegisteredCopy(copyInput),{code:'CLASSROOM_COPY_OWNER_CHANGED'});
  state.owner='student@example.test';
  state.member={...member,studentRef:'e58b1f67-c98a-4d12-8ca3-90b3f1744971'};
  await assert.rejects(registry.verifyRegisteredCopy(copyInput),{code:'CLASSROOM_ERP_REVIEW_REQUIRED'});
  state.member=member;
  state.legacyCode='67-speaking-other';
  await assert.rejects(registry.verifyRegisteredCopy(copyInput),{code:'CLASSROOM_SPEAKING_EXISTING_SOURCE'});
});

test('Speaking mapped course keeps ambiguous and stale ERP identities in review',async()=>{
  const {source,state}=fixture();
  state.mapping='mapped';
  const assignment=await source.inspect(event);
  await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'CLASSROOM_ERP_REVIEW_REQUIRED'});
  const member={state:'mapped',classId:'49621',classCode:'QA-MAPPED',studentRef:'f58b1f67-c98a-4d12-8ca3-90b3f1744971'};
  state.member={...member,classId:'49622'};
  await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'CLASSROOM_ERP_REVIEW_REQUIRED'});
  state.member=member;
  assert.deepEqual((await source.verifyCopy(copyInput,assignment)).erpIdentity,member);
  state.mapping='existing';
  await assert.rejects(source.inspect(event),{code:'CLASSROOM_SPEAKING_EXISTING_SOURCE'});
});


test('Speaking selects a second read grant only on permission denial and verifies the complete source again',async()=>{
  const primary=fixture(),fallback=fixture(),logs=[];
  primary.state.templateReadOnly=true;
  fallback.state.templateReadOnly=true;
  fallback.state.teacherAccount='teacher@example.test';
  const source=withSpeakingClassroomReadFallback(primary.source,fallback.source,e=>logs.push(e));
  const assignment=await source.inspect(event);
  assert.equal(assignment.templateDocumentId,templateDocumentId);
  assert.deepEqual(logs,[]);
  primary.state.copyReadOnly=true;
  assert.equal((await source.verifyCopy(copyInput,assignment)).revisionId,'rev-'+documentId);
  assert.equal(logs[0].operation,'verifyCopy');
  primary.state.copyReadOnly=false;
  primary.state.copyReadError='DOC_READ_FORBIDDEN';
  fallback.state.owner='other@example.test';
  await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'CLASSROOM_COPY_OWNER_CHANGED'});
  primary.state.copyReadError='CLASSROOM_SOURCE_BUSY';
  await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'CLASSROOM_SOURCE_BUSY'});
  primary.state.mapping='review';
  await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'CLASSROOM_ERP_REVIEW_REQUIRED'});
  assert.equal(logs.length,2);
  assert.equal(await source.verifyClassroomTeacher(courseId,'teacher@example.test'),true);
  assert.equal(await source.verifyClassroomTeacher(courseId,'other@example.test'),false);
  assert.equal(logs.length,4);
  assert.ok(logs.every(e=>e.courseId===courseId&&!Object.hasOwn(e,'email')));
});

test('Speaking Classroom write scope gates assignment and Docs independently of check-only requests',async()=>{
  const calls=[];
  const classroomRegistry={register(input){calls.push(input.checkOnly?'inspect':'register');return {ok:true};}};
  const classroomCtaWriter={write(){calls.push('write');return {ok:true};}};
  const secret='test-worker-secret';
  const route='/api/speaking-homework-independent/internal/classroom-native';
  const exact={courseId:event.courseId,courseWorkId:event.courseWorkId};
  const makeApp=classroomWriteScopes=>createIndependentApp({service:{},classroomRegistry,classroomCtaWriter,classroomWriteScopes,workerSecret:secret});
  const post=(app,path,input)=>request(app).post(route+path).set('x-speaking-worker-secret',secret).send(input);
  const preview=makeApp([]);
  await post(preview,'/assignment',event).expect(200);
  await post(preview,'/assignment',{...event,checkOnly:false}).expect(403);
  await post(preview,'/copy/write',copyInput).expect(403);
  const pilot=makeApp([exact]);
  await post(pilot,'/assignment',{...event,courseWorkId:'910000000009',checkOnly:false}).expect(403);
  await post(pilot,'/copy/write',{...copyInput,courseId:'910000000099'}).expect(403);
  await post(pilot,'/assignment',{...event,checkOnly:false}).expect(200);
  await post(pilot,'/copy/write',copyInput).expect(200);
  assert.deepEqual(calls,['inspect','register','write']);
});

test('Mixed Docs pause new registration but allow only the verified existing copy',async()=>{
  const {source,state}=fixture();
  const assignment=await source.inspect(event);
  const issuedCopy={ctaUrl:'https://example.test/issued',tabId:'t.0'};
  state.link=issuedCopy.ctaUrl;
  state.owners={'other-copy':[]};
  for(const ids of [[documentId,'other-copy'],['other-copy',documentId]]){
    state.copyIds=ids;
    state.reads=[];
    await assert.rejects(source.verifyCopy(copyInput,assignment),{code:'CLASSROOM_COPY_OWNER_CHANGED'});
    assert.deepEqual(state.reads.filter(id=>ids.includes(id)),[]);
    assert.equal((await source.verifyCopy(copyInput,assignment,{issuedCopy})).ctaUrl,state.link);
    assert.deepEqual(state.reads.filter(id=>ids.includes(id)),[documentId]);
  }
  state.link='https://example.test/changed';
  await assert.rejects(source.verifyCopy(copyInput,assignment,{issuedCopy}),{code:'CLASSROOM_SUBMITTED_LINK_UNVERIFIED'});
  state.reads=[];
  state.owners[documentId]=[];
  await assert.rejects(source.verifyCopy(copyInput,assignment,{issuedCopy}),{code:'CLASSROOM_COPY_OWNER_CHANGED'});
  assert.deepEqual(state.reads.filter(id=>state.copyIds.includes(id)),[]);
});
