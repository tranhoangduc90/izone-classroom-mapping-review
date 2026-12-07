import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createMultiCourseworkEntry } from '../src/speaking-multi-coursework-entry.js';
import { planSpeakingStatusWrite, speakingStatusCell } from '../src/speaking-independent-status.js';

import request from 'supertest';
import { createIndependentDocuments } from '../src/speaking-independent-documents.js';
import { createIndependentSpeaking } from '../src/speaking-independent.js';
import { createIndependentApp } from '../src/speaking-independent-server.js';

const codes=['67-speaking-example-a','67-speaking-example-b'];
const receipt='eb5dc909-d6b1-42b0-8550-47dcb6e836be';
const docId='example-doc';
const tab='t.0';
const owner='dd694f5b-4030-428b-9cf2-b7fb330a9c4c';
const other='9dcc4af5-8d9e-4f5d-87f3-487e55badba8';
const href=code=>'https://tranhoangduc90.github.io/izone-ai-team-pages/speaking-homework/lesson-13.html?assignmentCode='+code+'&documentId='+docId+'&class=QA67';
const cell=(content,position,url)=>({content:[{startIndex:position,paragraph:{elements:[
 {startIndex:position,endIndex:position+content.length,textRun:{content,textStyle:url?{link:{url}}:{}}}
]}}]});
function card(code,position,link=href(code)) {
 return {table:{tableRows:[
   {tableCells:[cell('NHẤN VÀO ĐÂY ĐỂ LUYỆN TẬP SPEAKING\n',position,link),cell(code+'\n',position+40)]},
   {tableCells:[cell('TÌNH TRẠNG NỘP BÀI SPEAKING\n',position+90)]},
   {tableCells:[cell('\n',position+126)]}
 ]}};
}
function document(content) {
 return {documentId:docId,revisionId:'revision-test',tabs:[{tabProperties:{tabId:tab},documentTab:{body:{content}}}]};
}
test('one document with two Speaking receipts resolves and writes each status in its own card',()=>{
 const doc=document([card(codes[0],10),card(codes[1],250)]);
 const make=assignmentCode=>planSpeakingStatusWrite({document:doc,documentId:docId,tabId:tab,assignmentCode,receiptId:receipt,
   teacherBaseUrl:'https://tranhoangduc90.github.io/izone-ai-team-pages/speaking-homework/teacher.html'});
 assert.equal(make(codes[0]).requests[0].insertText.location.index,136);
 assert.equal(make(codes[1]).requests[0].insertText.location.index,376);
 assert.throws(()=>make('67-speaking-unknown'),/DOC_STATUS_CELL_AMBIGUOUS/);
 const duplicated=document([card(codes[0],10),card(codes[0],250)]);
 assert.throws(()=>speakingStatusCell(duplicated,tab,codes[0]),/DOC_STATUS_CELL_AMBIGUOUS/);
});
function fixture({wrongGoogle=false,wrongLink=false,copyDatabase}={}) {
 const row={document_id:docId,tab_id:tab,assignment_code:codes[0],student_ref:owner,course_id:'course',class_id:11,class_code:'QA67',
   google_user_id:'verified-google',submission_id:'button-proof',template_digest:'frozen-digest',entry_url:href(codes[0])};
 const template={digest:row.template_digest,assignmentStatus:'open',parts:[{part_key:'example'}]};
 const prior={id:'preserve-unit',identity_ref:owner,student_ref:owner,document_id:docId,tab_id:tab,class_id:11,course_id:'course',
   assignment_code:codes[0],template_digest:row.template_digest,template};
 const statements=[];
 const query=async(sql,params)=>{
  statements.push(sql);
  if(sql.includes('multi_coursework_copy')) {
   return copyDatabase ? copyDatabase.query(sql,params) : {rows:params[1]===codes[0]?[row]:[]};
  }
  if(sql.includes('document_binding')) return {rows:[prior]};
  if(/^BEGIN|^COMMIT|^ROLLBACK|pg_advisory_xact_lock/.test(sql))return {rows:[]};
  throw Error('Unexpected write: '+sql);
 };
 const pool={query,connect:async()=>({query,release(){}})};
 const source={context:async()=>({member:{name:'QA learner',student_ref:owner,google_user_id:wrongGoogle?'another-google':'verified-google'},
    scope:{course_id:'course',class_id:11},template})};
 const gateway={get:async()=>document([card(codes[0],10,wrongLink?href(codes[1]):href(codes[0])),card(codes[1],250)])};
 return {entry:createMultiCourseworkEntry({pool,source,gateway,accessSecret:'test-only',withTransaction:(db,work)=>work(db)}),statements};
}
test('scoped entry exposes exactly its verified member and resumes the same work unit',async()=>{
 const {entry,statements}=fixture();
 const input={documentId:docId,assignmentCode:codes[0],classCode:'QA67'};
 assert.equal((await entry.open(input)).selectedStudentRef,owner);
 const result=await entry.start({...input,studentRef:owner});
 assert.equal(result.workUnitId,'preserve-unit');
 assert.equal(result.documentId,docId);
 assert.match(result.accessToken,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(statements.filter(sql=>/INSERT|UPDATE (?!OF)/.test(sql)).length,0);
 assert.equal(await entry.open({...input,assignmentCode:codes[1]}),null);
});
test('refuses another owner, class, detached button or changed approved account',async()=>{
 const input={documentId:docId,assignmentCode:codes[0],classCode:'QA67'};
 await assert.rejects(fixture().entry.start({...input,studentRef:other}));
 await assert.rejects(fixture().entry.open({...input,classCode:'OTHER'}));
 await assert.rejects(fixture({wrongLink:true}).entry.open(input));
 await assert.rejects(fixture({wrongGoogle:true}).entry.open(input));
});

test('linked Speaking entry resumes with read-only access to the verified copy registry',async()=>{
 const db=new PGlite();
 try {
  await db.exec('CREATE SCHEMA speaking_independent');
  await db.exec(await readFile(new URL('../ops/speaking/multi-coursework-copy.sql',import.meta.url),'utf8'));
  await db.query(`INSERT INTO speaking_independent.multi_coursework_copy
    (document_id,assignment_code,tab_id,course_id,course_work_id,submission_id,google_user_id,
     student_ref,class_id,class_code,template_digest,entry_url,verified_at)
    VALUES ($1,$2,$3,'course','coursework','button-proof','verified-google',$4,11,'QA67','frozen-digest',$5,now())`,
    [docId,codes[0],tab,owner,href(codes[0])]);
  await db.exec(`CREATE ROLE speaking_entry_runtime;
    GRANT USAGE ON SCHEMA speaking_independent TO speaking_entry_runtime;
    GRANT SELECT ON speaking_independent.multi_coursework_copy TO speaking_entry_runtime;
    SET ROLE speaking_entry_runtime`);

  const {entry}=fixture({copyDatabase:db});
  const input={documentId:docId,assignmentCode:codes[0],classCode:'QA67'};
  assert.equal((await entry.open(input)).selectedStudentRef,owner);
  assert.equal((await entry.start({...input,studentRef:owner})).workUnitId,'preserve-unit');
  await assert.rejects(db.query('UPDATE speaking_independent.multi_coursework_copy SET verified_at=NULL'),{code:'42501'});
 } finally {
  await db.close();
 }
});

test('legacy links create, isolate and reopen both drafts under runtime grants',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(`CREATE SCHEMA speaking_homework;
   CREATE ROLE speaking_homework_api;
   CREATE TABLE speaking_homework.assignment_template (
      page_path text CONSTRAINT assignment_template_page_path_check CHECK(page_path='lesson-6.html')
   );
   CREATE TABLE speaking_homework.conversation_claim (
      assignment_id uuid NOT NULL,
      source_kind text CONSTRAINT conversation_claim_source_kind_check CHECK(source_kind='homework')
   )`);
 async function sqlFile(path) {
  await db.exec(await readFile(new URL('../ops/'+path,import.meta.url),'utf8'));
 }
 await sqlFile('migrations/202610080530_speaking_independent_intake.sql');
 await sqlFile('speaking/multi-coursework-copy.sql');
 const versions=new Map(codes.map((code,index)=>[code,(index?'b':'a').repeat(64)]));
 for(const code of codes) {
  await db.query(`INSERT INTO speaking_independent.multi_coursework_copy
    (document_id,assignment_code,tab_id,course_id,course_work_id,submission_id,google_user_id,
     student_ref,class_id,class_code,template_digest,entry_url,verified_at)
    VALUES ($1,$2,$3,'course',$2,'button-proof','verified-google',$4,11,'QA67',$5,$6,now())`,
    [docId,code,tab,owner,versions.get(code),href(code)]);
 }
 await db.exec(`GRANT SELECT ON speaking_independent.multi_coursework_copy TO speaking_independent_api;
   SET ROLE speaking_independent_api`);
 assert.equal((await db.query('SELECT current_user')).rows[0].current_user,'speaking_independent_api');
 await assert.rejects(db.query('UPDATE speaking_independent.multi_coursework_copy SET verified_at=NULL'),{code:'42501'});

 const query=db.query.bind(db);
 const pool={query,connect:async()=>({query,release(){}})};
 const source={context:async({assignmentCode})=>({
  member:{name:'QA learner',student_ref:owner,google_user_id:'verified-google'},
  scope:{course_id:'course',class_id:11},
  template:{assignmentCode,digest:versions.get(assignmentCode),assignmentStatus:'open',
   parts:[{part_key:'example',min_questions:1}]},
 })};
 let detached=false, reverse=false;
 const gateway={get:async()=> {
  const cards=[card(codes[0],10),card(codes[1],250,detached?null:href(codes[1]))];
  if(reverse) cards.reverse();
  if(detached) cards.push(...cell('Link ngoài nút\n',500,href(codes[1])).content);
  return document(cards);
 }};
 const accessSecret='legacy-speaking-fixture-only-secret';
 const documents=createIndependentDocuments({pool,source,gateway,accessSecret,multiCourseworkEnabled:true});
 const service=createIndependentSpeaking({pool,source,documents,accessSecret,progressDocsEnabled:false});
 const app=createIndependentApp({service,documents});
 const post=(path,body)=>request(app).post('/api/speaking-homework-independent'+path).send(body);
 const input=assignmentCode=>({documentId:docId,assignmentCode,classCode:'QA67'});
 const start=(code,studentRef=owner)=>post('/session/start-selected',{...input(code),studentRef,identityConfirmed:true});
 async function openCard(code) {
  const {body:{assignment}}=await post('/assignment/open',input(code)).expect(200);
  assert.equal(assignment.assignmentCode,code);
  assert.equal(assignment.digest,versions.get(code));
  assert.equal(assignment.selectedStudentRef,owner);
  const {body:{session}}=await start(code).expect(200);
  assert.equal(session.studentRef,owner);
  assert.equal(session.documentId,docId);
  const identity={studentRef:session.studentRef,accessToken:session.accessToken};
  const {body:opened}=await post('/open',identity).expect(200);
  assert.equal(opened.status,'draft');
  assert.equal(opened.workUnitId,session.workUnitId);
  return {identity,opened};
 }
 const drafts=[];
 for(const [index,code] of codes.entries()) {
  const {identity,opened}=await openCard(code);
  assert.deepEqual(opened.links,[]);
  const {body:{check}}=await post('/checks/request',{
   ...identity,part:'example',url:'https://chatgpt.com/share/fixture-speaking-'+index,
  }).expect(202);
  drafts.push({code,id:opened.workUnitId,linkId:check.id});
 }
 assert.notEqual(drafts[0].id,drafts[1].id);
 reverse=true;
 for(const {code,id,linkId} of [...drafts].reverse()) {
  const {opened}=await openCard(code);
  assert.equal(opened.workUnitId,id);
  assert.deepEqual(opened.links.map(link=>link.linkId),[linkId]);
 }
 assert.equal((await start(codes[1],other)).body.error,'DOCUMENT_PROFILE_MISMATCH');
 detached=true;
 assert.equal((await post('/assignment/open',input(codes[1]))).body.error,'SOURCE_CONFLICT');
 assert.equal((await start(codes[1])).body.error,'SOURCE_CONFLICT');
 await openCard(codes[0]);
 const {rows}=await query(`SELECT u.assignment_code,u.id,u.status,p.student_ref
  FROM speaking_independent.work_unit u JOIN speaking_independent.profile p ON p.id=u.profile_id
  ORDER BY u.assignment_code`);
 assert.deepEqual(rows,drafts.map(({code,id})=>({assignment_code:code,id,status:'draft',student_ref:owner})));
});
