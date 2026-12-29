import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {waitForRedelivery} from '../src/cta-registration.js';

test('repeated practice waits only for the new Classroom copy and never moves prior work',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 const event={classroom_course_id:'111',coursework_id:'222',class_name:'IC1',doc_id:'new'};
 const owner={classId:'11',studentRef:'00000000-0000-4000-8000-000000000001'};
 await db.exec(`
  CREATE SCHEMA reading_practice;
  SET search_path TO reading_practice;
  CREATE TABLE classroom_delivery(course_id text,coursework_id text,class_name text,code text,content_id int);
  CREATE TABLE assignment(id int,class_id text,class_code text,content_id int,status text,source_course_id text,source_work_id text);
  CREATE TABLE shared_lesson(code text,content_id int,status text);
  CREATE TABLE binding(assignment_id int,student_ref uuid,owner_proof jsonb);
  CREATE TABLE work(state jsonb);
  INSERT INTO classroom_delivery VALUES('111','222','IC1','lesson',1);
  INSERT INTO shared_lesson VALUES('lesson',1,'open');
  INSERT INTO assignment VALUES(1,'11','IC1',1,'open','111','123');
  INSERT INTO work VALUES('{"draft":"keep","score":7,"attempts":[1,2]}');`);
 const read={query(sql,params){
  assert.match(sql,/^\s*SELECT/);
  assert.doesNotMatch(sql,/\b(UPDATE|DELETE|INSERT|TRUNCATE)\b/i);
  return db.query(sql,params);
 }};
 const check=(e={},o={},code='lesson')=>waitForRedelivery(read,{...event,...e},{...owner,...o},code);
 const pending=()=>assert.rejects(check(),{code:'CTA_PENDING',message:/liên kết Classroom/});
 await pending();
 await check({classroom_course_id:'112'});
 await check({coursework_id:'333'});
 await check({class_name:'IC2'});
 await check({},{classId:'12'});
 await check({}, {},'other');
 for(const [field,value] of [['source_work_id','222'],['source_course_id','112'],['status','closed'],['content_id','2'],['class_code','IC2']]){
  await db.exec('BEGIN');
  await db.query('UPDATE assignment SET '+field+'=$1',[value]);
  await check();
  await db.exec('ROLLBACK');
 }
 await db.exec("UPDATE shared_lesson SET status='closed'");
 await check();
 await db.exec("UPDATE shared_lesson SET status='open'; UPDATE assignment SET source_work_id=NULL,source_course_id=NULL");
 await check();
 await db.query('INSERT INTO binding VALUES(1,$1,$2)',[owner.studentRef,{homework:{courseId:'111',courseWorkId:'123',documentId:'old'}}]);
 const snapshot=async()=> (await db.query('SELECT * FROM binding CROSS JOIN work')).rows;
 const before=await snapshot();
 await pending();await pending();
 await check({doc_id:'old'});
 await check({},{studentRef:'00000000-0000-4000-8000-000000000002'});
 assert.deepEqual(await snapshot(),before);
 await db.exec("UPDATE binding SET owner_proof='{\"homework\":{\"courseId\":\"111\",\"courseWorkId\":\"222\",\"documentId\":\"other\"}}'");
 await check();
 await assert.rejects(waitForRedelivery({query:async()=>{throw Error('unavailable')}},event,owner,'lesson'),/unavailable/);
});
import {createCtaRegistrar} from '../src/cta-registration.js';
import {CTA} from '../src/docs.js';
import {CODE} from '../src/domain.js';

test('registrar waits, rechecks ownership and only accepts the verified link for the new copy',async()=>{
 const code='67-practice-reading_matching_names_sentence_endings_mcq', pageBase='https://example.test/reading-practice/';
 const doc='fixture_document_000001111111';
 const event={doc_id:doc,classroom_course_id:'111',coursework_id:'222',submission_id:'333',student_id:'444',class_name:'IC1'};
 const b={id:'native',course_id:'111',coursework_id:'222',classroom_google_user_id:'444',classroom_submission_id:'333',class_name:'IC1',tab_id:'t.0',version:'v1',content_code:code};
 let copies=[],seen=0,href='https://example.test/old';
 const paragraph=(text,url)=>({paragraph:{elements:[{startIndex:1,endIndex:text.length+2,textRun:{content:text+'\n',textStyle:url?{link:{url}}:{}}}]}});
 const registrar=createCtaRegistrar({
  pageBase,contentVersion:'v1',
  pool:{async query(sql){
   assert.match(sql,/^\s*SELECT/);
   if(sql.includes('AS redelivery')){seen++;return {rows:[{redelivery:true}]};}
   if(sql.includes('classroom_delivery d'))return {rows:copies};
   if(sql.includes('shared_lesson'))return {rows:[{open:true}]};
   return {rows:[]};
  }},
  service:{registerSharedHomework(){assert.fail('must not reuse old assignment');}},
  verifyClassroomCopy:async()=>{},resolveOwner:async()=>({classId:'11',studentRef:'s1'}),
  context:{snapshot:async()=>({classes:[{erp_course_class_id:'11',erp_class_name_snapshot:'IC1'}]})},
  docs:{read:async()=>({documentId:doc,tabs:[{tabProperties:{tabId:'t.0'},documentTab:{body:{content:[paragraph(CTA,href),paragraph(code)]}}}]})}
 });
 await assert.rejects(registrar(event),{code:'CTA_PENDING'});
 assert.equal(seen,1);
 copies=[b];
 await assert.rejects(registrar(event),{code:'CTA_PENDING'});
 b.cta_verified_at='verified';
 await assert.rejects(registrar(event),{code:'DOC_READBACK_FAILED'});
 href=pageBase+'?lesson='+code+'#classroom=native';
 for(const change of [{student_id:'bad'},{submission_id:'bad'},{coursework_id:'bad'},{classroom_course_id:'bad'}])
  await assert.rejects(registrar({...event,...change}),{code:'DOC_IDENTITY_MISMATCH'});
 for(let i=0;i<2;i++)assert.equal((await registrar(event)).status,'verified');
 assert.equal(seen,1);
});

test('explicitly enabled legacy Reading sources retain the shared route',async()=>{
 const event={doc_id:'fixture_legacy_document_1234567890',classroom_course_id:'111',coursework_id:'222',submission_id:'333',student_id:'444',class_name:'IC1'};
 const paragraph=text=>({paragraph:{elements:[{textRun:{content:text+'\n'}}]}});
 const registrar=createCtaRegistrar({
  legacyCtaSources:new Set(['111:222']),
  pool:{async query(sql){
   assert.doesNotMatch(sql,/AS redelivery/);
   return {rows:[]};
  }},
  service:{registerSharedHomework(){throw Error('legacy route reached');}},
  verifyClassroomCopy:async()=>{},resolveOwner:async()=>({classId:'11',studentRef:'s1'}),
  context:{snapshot:async()=>({classes:[{erp_course_class_id:'11',erp_class_name_snapshot:'IC1'}]})},
  docs:{read:async()=>({documentId:event.doc_id,tabs:[{tabProperties:{tabId:'t.0'},documentTab:{body:{content:[paragraph(CTA),paragraph(CODE)]}}}]})}
 });
 await assert.rejects(registrar(event),/legacy route reached/);
});
