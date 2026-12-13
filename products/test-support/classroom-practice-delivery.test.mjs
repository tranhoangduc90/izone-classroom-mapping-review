import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {createApp as readingApp} from '../reading-practice/src/app.js';
import {createApp as listeningApp} from '../listening-practice/src/app.js';
import {fixture as readingFixture} from '../reading-practice/test/helpers.js';
import {fixture as listeningFixture} from '../listening-practice/test/helpers.js';

for(const [product,fixture,buildApp] of [['reading',readingFixture,readingApp],['listening',listeningFixture,listeningApp]]) {
  test(product+' pins the edition and Classroom release to the exact Coursework, with no student or Docs writes',async t=>{
    const f=await fixture();
    t.after(f.close);
    const schema=product+'_practice';
    await f.service.configureSharedLesson({code:f.content.code,contentVersion:f.content.version,status:'open'});
    const scope={courseId:'892000004111',courseWorkId:'190000001',code:f.content.code,
      templateDocumentId:'fixture-classroom-template-100',className:'QA OTHER COHORT',
      classroomReleaseAt:'2026-12-05T13:00:00.000Z',sourceVersion:'2026-12-05T12:00:00Z'};
    const count=async table=>(await f.pool.query('SELECT count(*)::int AS n FROM '+schema+'.'+table)).rows[0].n;
    const before=await Promise.all(['assignment','binding','work','doc_job','student_session'].map(count));
    const admin='qa-practice-key-32-chars-for-fixture-test';
    const app=buildApp({pool:f.pool,service:f.service,origins:['https://fixture.invalid'],adminKey:admin,verifyGoogle:async()=>null});
    const adminRoute='/api/admin/classroom-practice/assignment';
    await request(app).post(adminRoute).send(scope).expect(403);
    const dry=(await request(app).post(adminRoute).set('x-'+product+'-admin',admin).send({...scope,checkOnly:true}).expect(200)).body;
    assert.equal(dry.status,'eligible');
    assert.equal(dry.classroomReleaseAt,scope.classroomReleaseAt);
    assert.equal(dry.version,f.content.version);
    assert.match(dry.digest,/^[a-f0-9]{64}$/);
    assert.equal(await count('classroom_delivery'),0);
    const first=await Promise.all([f.service.classroomDelivery(scope),f.service.classroomDelivery(scope)]);
    assert.equal(first.filter(item=>item.created).length,1);
    assert.equal(first[0].digest,dry.digest);
    const repeat=await f.service.classroomDelivery({...scope,sourceVersion:'2026-12-05T12:10:00Z'});
    assert.equal(repeat.created,false);
    const second={...scope,courseWorkId:'190000002',classroomReleaseAt:'2026-12-05T15:00:00.000Z'};
    assert.equal((await f.service.classroomDelivery(second)).classroomReleaseAt,second.classroomReleaseAt);
    const otherClass={...scope,courseId:'892000004112',classroomReleaseAt:null};
    assert.equal((await f.service.classroomDelivery(otherClass)).created,true);
    await assert.rejects(f.service.classroomDelivery({...scope,classroomReleaseAt:null}),{code:'CLASSROOM_PRACTICE_SOURCE_CHANGED'});
    // The registry pins content and release. A changed material must pass the
    // independent Classroom attestation at copy time, even on a replay.
    const altered={...scope,templateDocumentId:'another-different-doc'};
    const cached=await f.service.classroomDelivery(altered);
    assert.equal(cached.created,false);assert.equal(cached.version,f.content.version);
    assert.equal(cached.templateDocumentId,altered.templateDocumentId);
    assert.equal(cached.sourceVersion,scope.sourceVersion);
    const stored=(await f.pool.query('SELECT template_document_id FROM '+schema+
      '.classroom_delivery WHERE course_id=$1 AND coursework_id=$2 AND code=$3',
      [scope.courseId,scope.courseWorkId,scope.code])).rows;
    assert.deepEqual(stored,[{template_document_id:scope.templateDocumentId}]);
    await assert.rejects(f.service.classroomCopy({...altered,version:cached.version,documentId:'fixture-unattested-100',
      tabId:'t.0',googleUserId:'403',submissionId:'404'}),{code:'CLASSROOM_PRACTICE_SOURCE_CHANGED'});
    await f.pool.query('UPDATE '+schema+'.assignment SET source_course_id=$1,source_work_id=$2',[scope.courseId,'190000003']);
    await assert.rejects(f.service.classroomDelivery({...scope,courseWorkId:'190000003'}),{code:'CLASSROOM_PRACTICE_EXISTING_SOURCE'});
    await f.pool.query('UPDATE '+schema+'.binding SET owner_proof=jsonb_set(owner_proof,$1,$2::jsonb)',
      [['homework'],JSON.stringify({courseId:scope.courseId,courseWorkId:'190000004'})]);
    await assert.rejects(f.service.classroomDelivery({...scope,courseWorkId:'190000004'}),{code:'CLASSROOM_PRACTICE_EXISTING_SOURCE'});
    assert.equal(await count('classroom_delivery'),3);
    assert.deepEqual(await Promise.all(['assignment','binding','work','doc_job','student_session'].map(count)),before);
  });
  test(product+' reserves and verifies a copy with read and insert access to immutable deliveries',async t=>{
    const f=await fixture();
    t.after(f.close);
    const schema=product+'_practice';
    const source={courseId:'892000004111',courseWorkId:'190000001',code:f.content.code,
      templateDocumentId:'fixture-classroom-template-100',className:'QA OTHER COHORT',
      classroomReleaseAt:'2026-12-05T13:00:00.000Z',sourceVersion:'2026-12-05T12:00:00Z'};
    await f.service.configureSharedLesson({code:f.content.code,contentVersion:f.content.version,status:'open'});
    await f.service.classroomDelivery(source);
    await f.pool.query('CREATE ROLE classroom_practice_fixture_app');
    await f.pool.query('GRANT USAGE ON SCHEMA '+schema+' TO classroom_practice_fixture_app');
    await f.pool.query('GRANT SELECT ON '+schema+'.content TO classroom_practice_fixture_app');
    await f.pool.query('GRANT SELECT,INSERT ON '+schema+'.classroom_delivery TO classroom_practice_fixture_app');
    await f.pool.query('GRANT SELECT,INSERT,UPDATE ON '+schema+'.binding TO classroom_practice_fixture_app');
    await f.pool.query('SET ROLE classroom_practice_fixture_app');
    try {
      const {rows:[privilege]}=await f.pool.query(
        "SELECT has_any_column_privilege(current_user,$1,'UPDATE') AS can_update",[schema+'.classroom_delivery']);
      assert.equal(privilege.can_update,false);
      const {className,classroomReleaseAt,sourceVersion,...lookup}=source;
      const copy={...lookup,version:f.content.version,documentId:'fixture-classroom-copy-100',
        tabId:'1',submissionId:'qa-submission',googleUserId:'10004'};
      const reserved=await f.service.classroomCopy(copy);
      assert.equal(reserved.created,true);
      assert.equal(reserved.status,'reserved');
      const evidence={boundary:'7'.repeat(64),revision:'fixture-revision-1'};
      await f.service.classroomCopy({...copy,...evidence});
      const checked=await f.service.classroomCopy({...copy,...evidence,
        observedUrl:reserved.entryUrl,revision:'fixture-revision-2'});
      assert.equal(checked.status,'verified');
      assert.equal(checked.bindingId,reserved.bindingId);
      assert.equal(checked.created,false);
      const replay=await f.service.classroomCopy({...copy,observedUrl:reserved.entryUrl,checkOnly:true});
      assert.equal(replay.created,false);
      assert.equal(replay.bindingId,reserved.bindingId);
    } finally {
      await f.pool.query('RESET ROLE');
    }
  });

}

for(const [product,buildApp] of [['reading',readingApp],['listening',listeningApp]]){
  test(product+' restricts assignment and copy mutations to the approved Classroom coursework and code',async()=>{
    const exact={courseId:'892000004111',courseWorkId:'190000001',code:'67-practice-'+product+'_fixture'};
    const source={...exact,templateDocumentId:'fixture-classroom-template-100',className:'QA OTHER COHORT',
      classroomReleaseAt:'2026-12-05T13:00:00.000Z',sourceVersion:'2026-12-05T12:00:00Z'};
    const {className,sourceVersion,classroomReleaseAt,...base}=source;
    const copy={...base,version:'fixture-v1',documentId:'fixture-classroom-copy-100',tabId:'1',submissionId:'qa-submission',googleUserId:'10004'};
    const calls=[];
    const service={
      classroomDelivery: input=>{calls.push(input.checkOnly?'inspect assignment':'write assignment');return {ok:true};},
      classroomCopy: input=>{calls.push(input.checkOnly?'inspect copy':'write copy');return {ok:true};},
    };
    const admin='qa-practice-key-32-chars-for-fixture-test';
    const app=buildApp({service,pool:{},origins:['https://fixture.invalid'],adminKey:admin,verifyGoogle:async()=>null,
      classroomPracticeRegistrationEnabled:true,classroomPracticeWriteScopes:[exact]});
    const route=(type,input)=>request(app).post('/api/admin/classroom-practice/'+type).set('x-'+product+'-admin',admin).send(input);
    for(const changed of [{courseId:'892000004112'},{courseWorkId:'190000002'},{code:'67-practice-'+product+'_other'}]){
      const rejected=await route('assignment',{...source,...changed,checkOnly:false}).expect(403);
      assert.equal(rejected.body.error.code,'CLASSROOM_PRACTICE_WRITE_SCOPE_DISABLED');
      await route('copy',{...copy,...changed}).expect(403);
    }
    assert.deepEqual(calls,[]);
    await route('assignment',{...source,courseWorkId:'190000002',checkOnly:true}).expect(200);
    await route('copy',{...copy,courseWorkId:'190000002',checkOnly:true}).expect(200);
    await route('assignment',{...source,checkOnly:false}).expect(200);
    await route('copy',copy).expect(200);
    assert.deepEqual(calls,['inspect assignment','inspect copy','write assignment','write copy']);
  });
}
