import {randomUUID} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {createApp as readingApp} from '../reading-practice/src/app.js';
import {createApp as listeningApp} from '../listening-practice/src/app.js';
import {createReadingService} from '../reading-practice/src/service.js';
import {createListeningService} from '../listening-practice/src/service.js';
import {fixture as readingFixture} from '../reading-practice/test/helpers.js';
import {fixture as listeningFixture} from '../listening-practice/test/helpers.js';

const classroomOwner={sub:'110000000000000000001',email:'classroom-owner@example.test',email_verified:true};

for(const [product,fixture,createService,createApp] of [
 ['reading',readingFixture,createReadingService,readingApp],['listening',listeningFixture,createListeningService,listeningApp],
]){
 test(product+' Classroom session opens preparation before release and uses its own native attempt after release',async t=>{
  const f=await fixture();
  t.after(f.close);
  const pageBase='https://fixture.invalid/'+product+'-practice/';
  const schema=product+'_practice',code=f.content.code,version=f.content.version;
  const opensAt=new Date(f.clock()+60000).toISOString();
  const scope={courseId:'892000009001',courseWorkId:'192000009001',code,templateDocumentId:'fixture-practice-master-9001'};
  const copy={...scope,version,documentId:'fixture-practice-client-9001',submissionId:'fixture-submission-9001',
   tabId:'t.g90',googleUserId:classroomOwner.sub};
  let sourceState='verified',attestations=0;
  const service=createService({pool:f.pool,clock:f.clock,pageBase,context:{student:async()=>assert.fail('A Classroom-only session used ERP')},
   verifyClassroomEntry:async(target,account)=>{
    attestations++;
    assert.equal(account.email,classroomOwner.email);
    assert.equal(target.googleUserId,classroomOwner.sub);
    if(sourceState==='disputed')return null;
    assert.ok([copy.documentId,'fixture-practice-client-9002'].includes(target.documentId));
    return {name:'Học viên QA Classroom'};
   }});
  await service.configureSharedLesson({code,contentVersion:version,status:'open'});
  const registry={...scope,className:'DEV K56',sourceVersion:'2026-12-05T12:00:00Z',classroomReleaseAt:opensAt};
  await service.classroomDelivery(registry);
  const adminKey='qa-classroom-practice-fixture-admin';
  const app=createApp({service,pool:f.pool,origins:[new URL(pageBase).origin],adminKey,
   classroomPracticeRegistrationEnabled:true,
   verifyGoogle:async credential=>credential==='verified-owner-fixture'?classroomOwner:{...classroomOwner,sub:'110000000000000000002'}});
  const path='/api/admin/classroom-practice/copy';
  const send=body=>request(app).post(path).set('x-'+product+'-admin',adminKey).send(body);
  const login=(id,credential='verified-owner-fixture')=>
    request(app).post('/api/classroom-login').send({bindingId:id,credential});

  await request(app).post(path).send(copy).expect(403);
  const foreign={...copy,checkOnly:true,observedUrl:'https://fixture.invalid/classroom-confirmation/#legacy'};
  assert.equal((await send(foreign).expect(409)).body.error.code,'CLASSROOM_PRACTICE_COPY_UNRESERVED');
  const countCopies=async()=> (await f.pool.query('SELECT count(*)::int AS n FROM '+schema+'.binding WHERE document_id=$1',
    [copy.documentId])).rows[0].n;
  assert.equal(await countCopies(),0);
  const pending=(await send(copy).expect(200)).body;
  assert.equal(pending.status,'reserved');
  assert.equal(pending.created,true);
  assert.equal((await send(copy).expect(200)).body.created,false);
  const matched=(await send({...copy,checkOnly:true,observedUrl:pending.entryUrl}).expect(200)).body;
  assert.equal(matched.status,'reserved');
  assert.equal(matched.created,false);
  assert.equal(matched.boundary,null);
  assert.equal((await send(foreign).expect(409)).body.error.code,'CLASSROOM_PRACTICE_LINK_MISMATCH');
  await send({...copy,checkOnly:true}).expect(409);
  await send({...copy,checkOnly:true,observedUrl:pending.entryUrl,boundary:'a'.repeat(64),revision:'fixture-r'}).expect(409);
  assert.equal(await countCopies(),1);
  assert.equal(new URL(pending.entryUrl).hash,'#classroom='+pending.bindingId);
  await login(pending.bindingId).expect(403);
  await send({...copy,documentId:copy.templateDocumentId}).expect(409);
  await send({...copy,tabId:'t.wrong'}).expect(409);
  await send({...copy,googleUserId:'110000000000000000002'}).expect(409);
  await send({...copy,version:'other-edition'}).expect(409);
  const before={boundary:'a'.repeat(64),revision:'google-before-revision'};
  await send({...copy,observedUrl:'https://fixture.invalid/wrong-url',...before}).expect(409);
  await send({...copy,observedUrl:pending.entryUrl,...before}).expect(409);
  assert.equal((await send({...copy,...before}).expect(200)).body.status,'reserved');
  await send({...copy,boundary:'b'.repeat(64),revision:'google-after-revision',observedUrl:pending.entryUrl}).expect(409);
  const verified=(await send({...copy,...before,revision:'google-after-revision',observedUrl:pending.entryUrl}).expect(200)).body;
  assert.equal(verified.status,'verified');
  assert.equal(verified.revision,'google-after-revision');
  await login(pending.bindingId,'wrong-google-subject').expect(403);
  assert.equal(attestations,0);
  sourceState='disputed';
  await login(pending.bindingId).expect(403);
  sourceState='verified';

  const session=(await login(pending.bindingId).expect(200)).body;
  const headers={Authorization:'Bearer '+session.token,'X-Izone-Document':copy.documentId,'X-Izone-Assignment':code};
  assert.equal(session.contentVersion,version);
  if(product==='listening'){
   assert.equal(session.lesson?.code,code);
   assert.equal(session.lesson.lesson,8);
   assert.equal(session.lesson.authored,false);
   const restored=(await request(app).get('/api/state').set(headers).expect(200)).body;
   assert.deepEqual(restored.lesson,session.lesson);
   assert.deepEqual(restored.attempts,[]);
  }
  assert.equal(session.identity.entryMode,'classroom');
  assert.equal(session.identity.documentId,copy.documentId);
  assert.equal(session.identity.classCode,'DEV K56');
  assert.equal(session.identity.name,'Học viên QA Classroom');
  assert.equal(session.preparation.opensAt,opensAt);
  assert.equal(session.preparation.canBegin,false);
  assert.deepEqual(session.attempts,[]);
  assert.equal(session.definition,undefined);
  const count=async()=> (await f.pool.query('SELECT count(*)::int AS n FROM '+schema+'.work WHERE binding_id=$1',[pending.bindingId])).rows[0].n;
  const earliestStart={operationId:randomUUID(),owner:'qa-browser'};
  const blocked=(await request(app).post('/api/begin').set(headers).send(earliestStart).expect(409)).body;
  assert.equal(blocked.error.code,'CLASSROOM_PRACTICE_NOT_STARTED');
  assert.equal(await count(),0);

  await service.classroomDelivery({...registry,courseWorkId:'192000009002',classroomReleaseAt:null});
  await send({...copy,courseWorkId:'192000009002'}).expect(409);
  const secondCopy={...copy,courseWorkId:'192000009002',documentId:'fixture-practice-client-9002',submissionId:'fixture-submission-9002'};
  const second=(await send(secondCopy).expect(200)).body;
  await send({...secondCopy,...before}).expect(200);
  await send({...secondCopy,...before,observedUrl:second.entryUrl}).expect(200);
  const secondSession=(await login(second.bindingId).expect(200)).body;
  assert.notEqual(secondSession.identity.assignmentId,session.identity.assignmentId);
  assert.equal(secondSession.preparation.canBegin,true);
  await request(app).get('/api/state').set({...headers,'X-Izone-Document':secondCopy.documentId}).expect(403);

  f.advance(60000);
  const now=(await request(app).get('/api/state').set(headers).expect(200)).body;
  assert.equal(now.preparation.canBegin,true);
  assert.equal(now.attempts.length,0);
  const began=(await request(app).post('/api/begin').set(headers).send(earliestStart).expect(200)).body;
  assert.equal(began.attempts.length,1);
  assert.equal(began.attempts[0].usedMs,0);
  if(product==='listening'){
   const uri='/api/audio/'+began.attempts[0].id;
   await request(app).get(uri).set({...headers,'X-Izone-Document':secondCopy.documentId}).expect(403);
   const blockedOwner=await request(app).get(uri).set('Authorization','Bearer '+secondSession.token);
   assert.equal(blockedOwner.body.error.code,'ATTEMPT_CHANGED');
  }
  assert.ok(began.definition);
  assert.equal(await count(),1);
  assert.equal((await request(app).get('/api/state').set('Authorization','Bearer '+secondSession.token).expect(200)).body.attempts.length,0);
  const work=(await f.pool.query('SELECT count(*)::int AS n FROM '+schema+'.assignment')).rows[0].n;
  assert.equal(work,1);

  const secondCode=product==='reading'?'67-practice-reading_matching_names_sentence_endings_mcq':
   '67-practice-listening_c20_t3_p4_inclusive_design';
  // Content is synthetic. This check uses the real SQL reservation path and keeps prior attempts intact.
  const contentId=randomUUID();
  await f.pool.query('INSERT INTO '+schema+'.content(id,code,version,digest,definition,answer_key,explanations,total_ms) '+
   'SELECT $1,$2,version,digest,definition,answer_key,explanations,total_ms FROM '+schema+'.content WHERE code=$3 AND version=$4',
   [contentId,secondCode,code,version]);
  await f.pool.query('INSERT INTO '+schema+'.classroom_delivery(course_id,coursework_id,code,content_id,class_name,template_document_id,source_version) '+
   'VALUES($1,$2,$3,$4,$5,$6,$7)',[scope.courseId,scope.courseWorkId,secondCode,contentId,
   registry.className,scope.templateDocumentId,registry.sourceVersion]);

  const siblingCopy={...copy,code:secondCode};
  await send({...siblingCopy,documentId:f.registration.documentId}).expect(409);
  await send({...siblingCopy,submissionId:'different-submission'}).expect(409);
  await send({...siblingCopy,googleUserId:'110000000000000000002'}).expect(409);
  const siblings=await Promise.all([send(siblingCopy).expect(200),send(siblingCopy).expect(200)]);
  assert.deepEqual(siblings.map(r=>r.body.created).sort(),[false,true]);
  const sibling=siblings[0].body;
  assert.notEqual(sibling.bindingId,pending.bindingId);
  assert.equal(await countCopies(),2);
  await send({...siblingCopy,...before}).expect(200);
  await send({...siblingCopy,...before,observedUrl:sibling.entryUrl}).expect(200);
  const siblingSession=(await login(sibling.bindingId).expect(200)).body;
  assert.equal(siblingSession.identity.documentId,copy.documentId);
  assert.equal(siblingSession.lesson.code,secondCode);
  assert.deepEqual(siblingSession.attempts,[]);
  assert.equal((await request(app).get('/api/state').set(headers).expect(200)).body.attempts[0].id,began.attempts[0].id);
 });
}
