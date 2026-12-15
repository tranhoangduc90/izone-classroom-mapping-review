import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import express from 'express';
import request from 'supertest';
import {createLearningRouter} from '../src/learning-routes.js';
import {postgresFixture, publishedFixture} from './learning-postgres-fixture.js';

function appFor(pool,events=[]) {
  const app=express();
  app.use(express.json());
  app.use('/api/learning',createLearningRouter({
    pool,authenticate:(_req,res)=>res.sendStatus(401),
    logger:{info:line=>events.push(JSON.parse(line))}
  }));
  return app;
}
test('invalid or unconfirmed reads never query student data',async()=>{
  let calls=0;
  const app=appFor({query:async()=>{calls++;throw Error('unexpected query');}});
  const id={publicToken:randomUUID(),studentRef:randomUUID(),identityConfirmed:true};
  const compact={...id,version:'a'.repeat(64)};
  for(const [route,payload] of [
    ['assignments/status',{...id}],
    ['student/submission-status',{...id,sessionNumber:0}],
    ['student/submission-status',{...id,sessionNumber:1,identityConfirmed:false}],
    ['student/course-status',{...compact,version:'wrong'}],
    ['student/course-status',{...compact,identityConfirmed:false}],
    ['student/course-status',{...compact,classId:'2139'}]
  ])await request(app).post('/api/learning/'+route).send(payload).expect(400).expect('Cache-Control','no-store');
  await request(app).get('/api/learning/teacher/classes/2139/analytics?view=skills').expect(401);
  assert.equal(calls,0);
});
test('screen metrics accept an anonymous bounded batch only, including a failed retry',async()=>{
  const log=[],app=appFor({},log);
  const event={version:'1234567890abcdef',role:'student',source:'retry',screen:'worksheet',
    correlation:randomUUID(),status:409,outcome:'failed',elapsedMs:14,requests:1,retries:1,bytes:140};
  const send=(data,origin='https://tranhoangduc90.github.io')=>request(app)
    .post('/api/learning/screen-timings').type('text/plain').set('Origin',origin).send(JSON.stringify(data));
  await send([event],'https://example.test').expect(403);
  await send([{...event,studentRef:randomUUID()}]).expect(400);
  await send([{...event,elapsedMs:-1}]).expect(400);
  await send(Array(13).fill(event)).expect(400);
  assert.equal(log.length,0);
  await send([event]).expect(204).expect('Cache-Control','no-store');
  assert.equal(log.length,1);assert.equal(log[0].type,'progress_log_screen');
  assert.equal(log[0].correlation,event.correlation);
  assert.ok(Number.isFinite(Date.parse(log[0].serverOccurredAt)));
});

test('PostgreSQL · public status, already submitted, journey stamps and class aggregates keep authorization',
  {skip:!process.env.PROGRESS_LOG_FIXTURE_URL,timeout:55000},async()=>{
  const f=await postgresFixture({asApplication:true,studentCount:2});
  try{
    // The shared legacy fixture predates the Portal target binding used by overview reads.
    await f.pool.query(await readFile(new URL('../ops/learning-migrations/202611040001_form_assignment_portal_target.sql',import.meta.url),'utf8'));
    const {service}=f;
    const {published,assignment,inputs}=await publishedFixture(f);
    const {publicToken}=published,studentRef=assignment.roster[0].studentRef;
    const id={publicToken,studentRef,identityConfirmed:true};
    const check={...id,sessionNumber:assignment.sessionNumber};
    const small=await service.getPublicAssignment(publicToken,{}, {statusOnly:true,studentRef});
    assert.equal(small.rosterVersion,assignment.rosterVersion);
    assert.equal(small.entryStudentRef,studentRef);
    assert.equal(small.firstBlockId,assignment.definition.blocks[0].blockId);
    assert.deepEqual(small.blockReleases,assignment.blockReleases);
    assert.doesNotMatch(JSON.stringify(small),/"roster"|"definition"|"publicToken"|studentName|attemptToken/);
    const unknown=await service.getPublicAssignment(publicToken,{}, {statusOnly:true,studentRef:randomUUID()});
    assert.equal(unknown.entryStudentRef,null);
    for(const invalid of [{...check,sessionNumber:4},{...check,studentRef:randomUUID()}]){
      await assert.rejects(service.getSubmissionStatus(invalid),error=>error.code==='PROGRESS_LINK_INVALID');
    }
    assert.deepEqual(await service.getSubmissionStatus(check),{studentRef,classId:'2139',assignmentId:assignment.assignmentId,
      active:true,submitted:false,sessionNumber:3});
    const reviewer={email:'teacher@example.test',canAccessAllClasses:false};
    for(const view of ['skills','questions']){
      await assert.rejects(service.getCourseAnalytics({classId:'2139',reviewer:{...reviewer,email:'other@example.test'},view}),
        error=>error.code==='CLASS_ACCESS_DENIED');
    }
    const app=appFor(f.clockPool);
    const first=await request(app).post('/api/learning/student/course-journey').send({...id,includeSkills:true}).expect(200);
    const {version,dataVersion,skillsVersion,commentsVersion}=first.body.journey;
    const known={...id,includeSkills:true,version,dataVersion,skillsVersion,commentsVersion};
    const delta=()=>request(app).post('/api/learning/student/course-status').send(known);
    assert.deepEqual((await delta().expect(200)).body,{ok:true,unchanged:true,version});
    const input=inputs[0],block=assignment.definition.blocks[0];
    await service.saveDraft({...input,revision:1});
    const options={...input,draftRevision:1};
    await service.submitCheckpoint({...options,blockId:block.blockId,checkpoint:block.checkpoint,
      checkpointSubmissionId:randomUUID(),idempotencyKey:randomUUID()});
    const final=await service.submit(options);
    assert.equal(final.receipt.submissionId,input.submissionId);
    const status=await service.getSubmissionStatus(check);
    assert.equal(status.submitted,true);assert.equal(status.active,false);
    const change=(await delta().expect(200)).body.journey;
    assert.notEqual(change.skillsVersion,skillsVersion);assert.notEqual(change.version,version);
    assert.equal(change.skillForms[0].submissionId,input.submissionId);
    const other=await request(app).post('/api/learning/student/course-status')
      .send({...known,studentRef:assignment.roster[1].studentRef}).expect(200);
    assert.equal(other.body.journey.student.studentRef,assignment.roster[1].studentRef);
    assert.ok(!JSON.stringify(other.body).includes(input.submissionId));
    for(const view of ['skills','questions']){
      const data=await service.getCourseAnalytics({classId:'2139',reviewer,view});
      assert.equal(data.forms.length,1);
      assert.doesNotMatch(JSON.stringify(data),/Bài thử đầy đủ|private_definition|draftResponses|gradingKey|attemptToken/);
      if(view==='skills')assert.equal(data.forms[0].students.find(s=>s.studentRef===studentRef).submissionId,input.submissionId);
      else assert.equal(data.forms[0].analytics.assignmentId,assignment.assignmentId);
    }
  }finally{await f.close();}
});

test('Đọc phiếu và hạn nộp một lần, giữ quyền, buổi thật và kiểm lại khi ghi',
 {skip:!process.env.PROGRESS_LOG_FIXTURE_URL,timeout:55000},async()=>{
  const clock={value:'2026-10-06T12:00:00Z'};
  const f=await postgresFixture({clock,asApplication:true,studentCount:4});
  try{
    await f.pool.query(await readFile(new URL('../ops/learning-migrations/202611040001_form_assignment_portal_target.sql',import.meta.url),'utf8'));
    const {published,assignment,inputs}=await publishedFixture(f);
    const token=published.publicToken;
    let n=0,fail=false,statusCode=1;
    const fresh=[];
    const opts={
      pool:{...f.clockPool,query:(...args)=>{n++;return f.clockPool.query(...args)}},
      portalWindowForClass:async()=>true,
      portalAssignmentReader:async(classId,options)=>{
        fresh.push(options.fresh);
        if(fail)throw Error('offline');
        return {classId,sessions:[{erpSessionId:'709',startsAt:'2026-10-06 18:30:00',endsAt:'2026-10-06 20:30:00',statusCode}],
          scheduleCheckedAt:clock.value};
      }
    };
    const {createLearningService}=await import('../src/learning-service.js');
    const old=createLearningService(opts),fast=createLearningService({...opts,publicWindowSnapshot:true});
    const get=async(settings={statusOnly:true})=>{
      const left={},right={};
      n=0;
      const prev=await old.getPublicAssignment(token,left,settings);
      const count=n;n=0;
      const next=await fast.getPublicAssignment(token,right,settings);
      assert.deepEqual(next,prev);assert.equal(left.publicWindowRead,'separate');assert.equal(right.publicWindowRead,'snapshot');
      assert.equal(n+2,count);
      if(settings.statusOnly&&!settings.studentRef)assert.equal(n,1);
      assert.doesNotMatch(JSON.stringify(next),/session_dates|pinned_id|binding_id|review_required|gradingKey|correctAnswers/);
      return next;
    };
    const unlinked=await get();
    assert.equal(unlinked.submissionWindow.canSubmit,true);
    await f.pool.query(`INSERT INTO learning.form_assignment_portal_target
      (assignment_id,portal_session_id,starts_at,attendance_fingerprint) VALUES($1,709,'2026-10-06 18:30:00','ok')`,[assignment.assignmentId]);
    const seen=await get({verifyPortalSchedule:true});
    assert.equal(seen.submissionWindow.portalSession.id,'709');
    assert.equal(seen.submissionWindow.canSubmit,true);
    assert.deepEqual(fresh.slice(-2),[true,true]);
    assert.equal((await get({statusOnly:true,studentRef:randomUUID()})).entryStudentRef,null);
    assert.equal((await get({statusOnly:true,studentRef:assignment.roster[0].studentRef})).entryStudentRef,assignment.roster[0].studentRef);
    assert.equal((await get()).submissionWindow.completeStudents,0);
    fail=true;
    assert.equal((await get()).submissionWindow.reason,'schedule_unavailable');
    fail=false;statusCode=2;
    assert.equal((await get()).submissionWindow.canSubmit,false);
    statusCode=1;
    clock.value='2026-10-06T10:00:00Z';
    assert.equal((await get()).submissionWindow.reason,'not_open');
    clock.value='2026-10-06T12:00:00Z';
    for(const input of inputs.slice(0,3))await f.service.submit(input);
    const after=await get();
    assert.equal(after.submissionWindow.completeStudents,3);
    assert.equal(after.submissionWindow.canSubmit,true);
    clock.value='2026-10-06T15:00:00Z';
    assert.equal((await get()).submissionWindow.reason,'three_students_cutoff');
    await assert.rejects(fast.submit(inputs[3]),e=>e.code==='ASSIGNMENT_CLOSED');
    await assert.rejects(fast.getPublicAssignment(randomUUID(),{}),e=>e.code==='ASSIGNMENT_NOT_AVAILABLE');
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM learning.submission')).rows[0].n,3);
  }finally{await f.close()}
});

test('Keep legacy screen timings and bounded request steps without accepting free-form values',async()=>{
  const events=[],app=appFor({},events),origin='https://tranhoangduc90.github.io';
  const send=data=>request(app).post('/api/learning/screen-timings').type('text/plain')
    .set('Origin',origin).send(JSON.stringify(data));
  const event={version:'1234567890abcdef',role:'student',source:'retry',screen:'worksheet',
    outcome:'timeout',elapsedMs:7001,requests:1,retries:1,bytes:0};
  const action='a'.repeat(24),key='b'.repeat(24);
  const extended={...event,action,sentAfterMs:19000,entry:'journey',paint:'unavailable',
    hiddenStart:false,hiddenEnd:false,reason:'deadline'};
  const step={kind:'request',action,key,sequence:1,stage:'start',waitMs:19,hidden:false,
    network:'unavailable',problem:'timeout',endMs:7001,sentAfterMs:19000};
  for(const invalid of [{...step,sequence:0},{...step,sequence:1000},{...step,key:'c'.repeat(23)},
    {...step,waitMs:-1},{...step,action:'https://private.invalid'},{...step,path:'/test'},
    {...step,problem:'token'},{...extended,reason:'private'},{...extended,entry:'student-ref'}])
    await send([invalid]).expect(400);
  assert.equal(events.length,0);
  await send([event,extended,step]).expect(204);
  assert.deepEqual(events.map(x=>x.schemaVersion),[1,2,2]);
  assert.equal(events[2].type,'progress_log_request');assert.equal(events[2].key,key);
  assert.equal(events[1].action,action);
  const attempt=async(id,from=origin)=>request(app).get('/api/learning/teacher/options?view=entry')
    .set('Origin',from).set('Accept','application/json,application/x-pl-'+id).expect(401);
  for(const id of [action+'.0.'+key,action+'.10.extra',action+'.10.'+key+'x',action+'.01.'+key])await attempt(id);
  await attempt(action+'.10.'+key,'https://example.test');
  assert.ok(!events.some(e=>e.clientRequest));
  await attempt(action+'.10.'+key);
  const transport=events.filter(e=>e.type==='progress_log_transport');
  assert.equal(transport.length,1);
  assert.equal(transport[0].clientAction,action);
  assert.equal(transport[0].clientSequence,10);
  assert.equal(transport[0].clientRequest,key);
  assert.equal(transport[0].status,401);
});
