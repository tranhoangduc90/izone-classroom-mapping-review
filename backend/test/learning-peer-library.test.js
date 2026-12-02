import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import express from 'express';
import request from 'supertest';
import {PGlite} from '@electric-sql/pglite';
import {createPGlitePool,initializeLearningDemoDatabase} from '../src/learning-demo.js';
import {createLearningRouter} from '../src/learning-routes.js';
import {previewFormImport} from '../src/learning-form-import.js';

test('Kho giảng viên: xem và sao chép K67 vào nháp đúng chủ, giữ nguyên bài gốc', {timeout:60000},async()=>{
  const db=new PGlite();
  const env=process.env.LEARNING_PEER_LIBRARY_EMAILS;
  process.env.LEARNING_PEER_LIBRARY_EMAILS='lead56@example.test,lead67@example.test';
  try {
    await initializeLearningDemoDatabase(db);
    await db.exec(`ALTER TABLE mapping.reviewer_account ADD COLUMN display_name text;
      INSERT INTO mapping.reviewer_account (email,status,display_name) VALUES
      ('author@example.test','active','Nguyễn Học Liệu'),('lead56@example.test','active','Người xem 56'),
      ('lead67@example.test','active','Người xem 67'),('unrelated@example.test','active','Giảng viên khác');
      GRANT USAGE ON SCHEMA mapping TO learning_api;
      GRANT SELECT ON mapping.classroom_course_mapping, mapping.reviewer_class_access, mapping.reviewer_class_assignment TO learning_api;
      GRANT SELECT (email,status) ON mapping.reviewer_account TO learning_api`);
    for(const file of ['202610010001_progress_log_form_drafts.sql','202610220002_form_library.sql',
      '202610280001_form_publications.sql','202610300001_worksheet_revisions.sql',
      '202611090002_shared_course_drafts.sql','202611140001_personal_library_drafts.sql',
      '202611200002_progress_log_shared_draft_actions.sql','202612020001_progress_log_peer_library.sql']){
      await db.exec(await readFile(new URL('../ops/learning-migrations/'+file,import.meta.url),'utf8'));
    }
    await db.exec('SET ROLE learning_api');
    const app=express(), pool=createPGlitePool(db);
    app.use(express.json());
    app.use(createLearningRouter({pool,authenticate(req,res,next){
      const actor=req.get('x-fixture-actor');
      if(!actor)return res.status(401).json({error:'NO_SESSION'});
      req.reviewer={email:actor+'@example.test',canAccessAllClasses:false};
      next();
    }}));
    const api=request(app), base='/teacher/peer-library';
    const checked=async (req,status=200)=>{
      const reply=await req;
      assert.equal(reply.status,status,JSON.stringify(reply.body));
      return reply.body;
    };
    const actor=(req,id='lead56')=>req.set('x-fixture-actor',id);
    const makeDraft=async (course,title,classId)=>{
      const {payload}=previewFormImport('type,prompt,options,answer,skill\nmcq,"Chọn A","[{""id"":""A"",""label"":""Đúng""},{""id"":""B"",""label"":""Sai""}]",A,listening');
      payload.definition.title=title;
      if(course)payload.definition.courseCode=course;
      const body=await checked(actor(api.post('/teacher/form-drafts'),'author')
        .send({...payload,...(classId?{classId,sessionNumber:1}:{scope:'personal'}),operationId:randomUUID()}),201);
      return body.draft;
    };
    const before=await makeDraft('67','Nghe hiểu Khóa 67');
    await makeDraft('56','Luyện đọc Khóa 56');
    const out=await makeDraft('45','Bài ngoài khóa');
    await makeDraft(undefined,'Bài chưa xác định');
    const id=encodeURIComponent('draft:'+before.id);
    const path=base+'/'+id;
    await checked(api.get(base),401);
    await checked(actor(api.get(base),'unrelated'),403);
    await checked(actor(api.get(path),'unrelated'),403);
    await checked(actor(api.post(path+'/copy'),'unrelated')
      .send({operationId:randomUUID(),expectedVersion:'b'.repeat(64),title:'X'}),403);
    await checked(actor(api.get(base+'?courseCode=45')),400);
    await checked(actor(api.get(base+'/'+encodeURIComponent('draft:'+out.id))),404);
    const first=await checked(actor(api.get(base+'?courseCode=67&query=nghe%20hieu')));
    assert.deepEqual(first.counts,{all:1,'56':0,'67':1});
    assert.deepEqual(first.entries.map(e=>e.title),['Nghe hiểu Khóa 67']);
    assert.equal(first.entries[0].teacher.name,'Nguyễn Học Liệu');
    for(const viewer of ['lead56','lead67']){
      const {counts,entries}=await checked(actor(api.get(base),viewer));
      assert.deepEqual(counts,{all:2,'56':1,'67':1});
      assert.equal(entries.length,2);
    }
    const detailResponse=await actor(api.get(path));
    assert.equal(detailResponse.headers['cache-control'],'no-store');
    const {entry}=await checked(detailResponse);
    assert.ok(entry.definition.blocks[0].items.length);
    assert.equal(entry.gradingKey,undefined);
    const body={operationId:randomUUID(),expectedVersion:entry.version,title:'Bản của tôi'};
    await checked(actor(api.post(path+'/copy')).send({...body,expectedVersion:'a'.repeat(64)}),409);
    const responses=await Promise.all([actor(api.post(path+'/copy')).send(body),actor(api.post(path+'/copy')).send(body)]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,201],JSON.stringify(responses.map(r=>r.body)));
    const {draftId}=responses[0].body;
    assert.ok(draftId&&draftId!==before.id);
    assert.equal(responses[1].body.draftId,draftId);
    const {draft}=await checked(actor(api.get('/teacher/form-drafts/'+draftId)));
    assert.equal(draft.scope,'personal');
    assert.equal(draft.status,'draft');
    assert.equal(draft.definition.title,'Bản của tôi');
    const item=draft.definition.blocks[0].items[0];
    const originalItem=before.definition.blocks[0].items[0];
    assert.equal(item.prompt,originalItem.prompt);
    assert.notEqual(item.itemVersionId,originalItem.itemVersionId);
    assert.ok(draft.gradingKey.items[item.itemVersionId]);
    await checked(actor(api.get('/teacher/form-drafts/'+draftId),'lead67'),404);
    await checked(actor(api.put('/teacher/form-drafts/'+before.id))
      .send({definition:before.definition,gradingKey:before.gradingKey,expectedRevision:before.revision}),404);
    const original=await checked(actor(api.get('/teacher/form-drafts/'+before.id),'author'));
    assert.equal(original.draft.contentHash,before.contentHash);
    assert.equal(original.draft.revision,before.revision);
    assert.equal(original.draft.definition.title,before.definition.title);
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM learning.form_peer_copy')).rows[0].n,1);
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM learning.outbox_job')).rows[0].n,0);
    await checked(actor(api.post(path+'/copy')).send({...body,title:'Tên khác'}),409);
    const inside=await checked(actor(api.get('/teacher/form-drafts?scope=personal')));
    assert.ok(inside.drafts.some(row=>row.id===draftId));

    const repositoryCounts=async()=>(await pool.query(`SELECT
      (SELECT count(*)::int FROM learning.form_draft) AS drafts,
      (SELECT count(*)::int FROM learning.form_worksheet) AS worksheets,
      (SELECT count(*)::int FROM learning.form_worksheet_revision) AS revisions,
      (SELECT count(*)::int FROM learning.form_peer_copy) AS receipts`)).rows[0];
    const beforeInterruptedCopy=await repositoryCounts();
    const interruptedCopy={...body,operationId:randomUUID(),title:'Bản thử lỗi giữa giao dịch'};
    await db.exec(`RESET ROLE;
      CREATE FUNCTION learning.reject_test_copy() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Fixture failure before writing copy receipt'; END;
      $$;
      CREATE TRIGGER reject_test_copy BEFORE INSERT ON learning.form_peer_copy
        FOR EACH ROW WHEN (NEW.copy_title = 'Bản thử lỗi giữa giao dịch')
        EXECUTE FUNCTION learning.reject_test_copy();
      SET ROLE learning_api`);
    await checked(actor(api.post(path+'/copy')).send(interruptedCopy),500);
    assert.deepEqual(await repositoryCounts(),beforeInterruptedCopy);
    await db.exec('RESET ROLE; DROP TRIGGER reject_test_copy ON learning.form_peer_copy; DROP FUNCTION learning.reject_test_copy(); SET ROLE learning_api');
    assert.ok((await checked(actor(api.post(path+'/copy')).send(interruptedCopy),201)).draftId);
    assert.deepEqual(await repositoryCounts(),Object.fromEntries(Object.entries(beforeInterruptedCopy).map(([table,count])=>[table,count+1])));

    await db.exec(`RESET ROLE;
      INSERT INTO mapping.classroom_course_mapping(erp_course_class_id,erp_class_name_snapshot)
        VALUES (56,'Lớp nguồn K56'),(67,'Lớp nguồn K67');
      INSERT INTO mapping.reviewer_class_access VALUES ('author@example.test',56),('author@example.test',67);
      WITH template AS (
        INSERT INTO learning.form_template(title,kind,created_by_email)
        VALUES ('Fixture riêng','reflection','author@example.test') RETURNING id
      ), version AS (
        INSERT INTO learning.form_version(id,template_id,version,public_definition,definition_hash,status,created_by_email)
        SELECT gen_random_uuid(),id,1,'{}',repeat('a',64),'draft','author@example.test' FROM template RETURNING id
      )
      INSERT INTO learning.form_assignment(form_version_id,course_code,erp_course_class_id,class_name_snapshot,session_number,title,created_by_email)
        SELECT version.id,course, class_id, 'Lớp nguồn',1, 'Phiếu mẫu','author@example.test'
        FROM version CROSS JOIN (VALUES ('56',56),('67',67)) AS class(course,class_id);
      SET ROLE learning_api`);
    const legacy=await makeDraft(undefined,'Nháp gắn lớp thiếu khóa','56');
    const conflict=await makeDraft('67','Nháp mâu thuẫn với khóa lớp','56');
    const ownerOnly=await makeDraft('67','Bản chụp trong Kho cá nhân','67');
    const keyPath=(kind,id)=>base+'/'+encodeURIComponent(kind+':'+id);
    assert.equal((await checked(actor(api.get(keyPath('draft',legacy.id))))).entry.courseCode,'56');
    await checked(actor(api.get(keyPath('draft',conflict.id))),404);
    const saved=await pool.query(`INSERT INTO learning.form_library_entry
      (operation_id,owner_email,sharing_scope,source_draft_id,source_revision,course_code,title,public_definition,private_definition,content_hash)
      SELECT $1,owner_email,'personal',id,revision,'67',public_definition->>'title',public_definition,private_definition,content_hash
      FROM learning.form_draft WHERE id=$2 RETURNING id`,[randomUUID(),ownerOnly.id]);
    const savedId=saved.rows[0].id;
    await checked(actor(api.get(keyPath('entry',savedId))),404);
    await db.exec("RESET ROLE; DELETE FROM mapping.reviewer_class_access WHERE erp_course_class_id=67; SET ROLE learning_api");
    await checked(actor(api.get(keyPath('draft',ownerOnly.id))),404);
    const savedEntry=(await checked(actor(api.get(keyPath('entry',savedId))))).entry;
    await checked(actor(api.post(keyPath('entry',savedId)+'/copy'))
      .send({operationId:randomUUID(),expectedVersion:savedEntry.version,title:'Sao chép bản chụp'}),201);
    await pool.query('UPDATE learning.form_draft SET revision=revision+1 WHERE id=$1',[before.id]);
    await checked(actor(api.post(path+'/copy')).send({...body,operationId:randomUUID()}),409);
    assert.equal((await checked(actor(api.post(path+'/copy')).send(body))).draftId,draftId);
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM learning.form_assignment')).rows[0].n,2);
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM learning.outbox_job')).rows[0].n,0);
  } finally {
    if(env===undefined)delete process.env.LEARNING_PEER_LIBRARY_EMAILS;
    else process.env.LEARNING_PEER_LIBRARY_EMAILS=env;
    await db.close();
  }
});
