import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {createClassroomPracticeEntry} from '../src/classroom-practice-entry.js';
import {hash} from '../src/domain.js';

const schema='listening_practice';
const pageBase='https://example.test/listening-practice/';
const code='67-practice-listening_fixture',version='fixture-v1';
const templateDocumentId='template_0000000000000001111',classId='98000',classCode='IC98000';
const input={courseId:'210',courseWorkId:'211',code,version,templateDocumentId,
 googleUserId:'331',submissionId:'400',documentId:'fixture_document_000001111111',tabId:'t.0'};
test('đối soát hai loại link cũ không đổi Docs, không chuyển chủ, không phát hành lại',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec('CREATE SCHEMA '+schema+';SET search_path TO '+schema+';'+
  'CREATE TABLE content(id text,code text,version text);'+
  'CREATE TABLE assignment(id text,class_id text,class_code text,source_course_id text,source_work_id text,content_id text,status text);'+
  'CREATE TABLE binding(id text,assignment_id text,student_ref text,document_id text,tab_id text,entry_hash text,owner_proof jsonb,'+
  'classroom_delivery_id text,classroom_google_user_id text,classroom_submission_id text,cta_verified_at timestamptz);'+
  'CREATE TABLE doc_job(binding_id text,kind text,sequence int,payload jsonb,status text,verified_at timestamptz);'+
  'CREATE TABLE classroom_delivery(id text,content_id text,course_id text,coursework_id text,code text,template_document_id text);');
 await db.query("INSERT INTO content VALUES ('content',$1,$2)",[code,version]);
 await db.query("INSERT INTO classroom_delivery VALUES ('delivery','content','210','211',$1,$2)",[code,templateDocumentId]);
 await db.query("INSERT INTO assignment VALUES ('a1',$1,$2,'210','211','content','open')",[classId,classCode]);
 const reads=[];
 const entry=createClassroomPracticeEntry({pageBase,transaction:async(_,fn)=>fn({
  query:async(sql,params)=>{
   assert.match(sql,/^SELECT /);assert.doesNotMatch(sql,/FOR UPDATE|pg_advisory/);
   reads.push(sql);return db.query(sql,params);
  }
 })});
 for(const mode of ['shared','homework']){
  const shared=mode==='shared';
  const key='a'.repeat(43),proof={...input,verifiedAt:'fixture',studentRef:'s1',classId};
  const url=new URL(pageBase);
  url.search=new URLSearchParams(shared?{lesson:code,mode:'student',class:classCode,documentId:input.documentId}:
    {assignmentCode:code,documentId:input.documentId}).toString();
  if(!shared)url.hash='login?entry='+key;
  await db.query("INSERT INTO binding VALUES ('b1','a1','s1',$1,$2,$3,$4,NULL,NULL,NULL,now())",
   [shared?null:input.documentId,shared?null:input.tabId,hash(key),shared?{mode,homework:proof}:proof]);
  await db.query("INSERT INTO doc_job VALUES ('b1','cta',0,$1,'verified',now())",[{url:url.href}]);
  const check={...input,checkOnly:true,observedUrl:url.href};
  for(let i=0;i<2;i++){
   const r=await entry.copy(check);
   assert.equal(r.entryMode,mode);assert.equal(r.created,false);assert.equal(r.bindingId,'b1');
   assert.equal(r.status,'verified');assert.equal(r.entryUrl,url.href);
  }
  for(const change of [{submissionId:'999'},{googleUserId:'999'},{courseWorkId:'888'},{version:'v2'},
   {tabId:'t.1'},{documentId:'wrong'},{observedUrl:url.href+'1'},{observedUrl:url.href.replace('example.test','wrong.test')}]){
   await assert.rejects(entry.copy({...check,...change}),e=>/^(?:CLASSROOM_PRACTICE_|CTA_)/.test(e.code));
  }
  await db.exec("UPDATE doc_job SET status='pending'");
  await assert.rejects(entry.copy(check),{code:'CTA_PENDING'});
  await db.exec("UPDATE doc_job SET status='verified';INSERT INTO binding SELECT * FROM binding");
  await assert.rejects(entry.copy(check),{code:'CLASSROOM_PRACTICE_COPY_CONFLICT'});
  await db.exec('TRUNCATE binding,doc_job');
 }
 assert.ok(reads.length>20);
});
