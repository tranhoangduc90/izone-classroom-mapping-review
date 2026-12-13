import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import {CODE,hash,secret,uuid} from '../src/domain.js';
import {ROBOTS_CODE} from '../src/lessons.js';
import {createCtaRegistrar} from '../src/cta-registration.js';
import {CTA} from '../src/docs.js';

test('Gắn chủ Docs sau khi đã làm link chung: giữ binding/lượt, nâng cấp duy nhất CTA cũ và chạy lại ổn định',async t=>{
 const f=await fixture();t.after(f.close);const other=uuid();
 f.context.classes=async()=>[{id:'1293',classCode:'IC1293'}];f.context.student=async(c,id)=>c==='1293'&&id===other?{studentRef:id,name:'Tên giả'}:null;
 await f.service.configureSharedLesson({code:CODE,contentVersion:f.content.version,status:'open'});
 const opened=await f.service.sharedLogin({code:CODE,classId:'1293',studentRef:other});
 const start=await f.service.begin({token:opened.token,owner:'A',operationId:uuid()});
 const before=(await f.pool.query('SELECT state FROM reading_practice.work WHERE binding_id=$1',[opened.identity.bindingId])).rows[0];
 const input={code:CODE,classId:'1293',classCode:'IC1293',studentRef:other,documentId:'fixture_new_reading_document_123456',tabId:'t.0',courseId:'1',courseWorkId:'2',submissionId:'3'};
 await f.pool.query("INSERT INTO reading_practice.doc_job(id,binding_id,sequence,kind,payload,status) VALUES($1,$2,0,'cta',$3,'verified')",[uuid(),opened.identity.bindingId,{url:'https://example.test/reading-practice/?lesson='+CODE}]);
 const registered=await f.service.registerSharedHomework(input);assert.equal(registered.bindingId,opened.identity.bindingId);
 const url=new URL(registered.entryUrl);assert.equal(url.searchParams.get('documentId'),input.documentId);assert.equal(url.searchParams.get('class'),'IC1293');assert.equal(url.searchParams.get('mode'),'student');
 assert.deepEqual(await f.service.registerSharedHomework(input),registered);
 const b=(await f.pool.query('SELECT * FROM reading_practice.binding WHERE id=$1',[registered.bindingId])).rows[0];assert.equal(b.document_id,null);assert.equal(b.owner_proof.homework.documentId,input.documentId);
 assert.deepEqual((await f.pool.query('SELECT state FROM reading_practice.work WHERE binding_id=$1',[b.id])).rows[0],before);assert.equal((await f.service.read({token:opened.token})).attempts[0].id,start.attempts[0].id);
 await assert.rejects(f.service.registerSharedHomework({...input,documentId:'fixture_different_document_123456'}),e=>e.code==='DOC_IDENTITY_MISMATCH');
});

test('Bộ đăng ký Reading nhận Robots buổi 9 và chỉ thành công sau readback đúng Doc/code/link',async()=>{
 const docId='fixture_robots_document_1234567890',url='https://example.test/?lesson='+ROBOTS_CODE+'&documentId='+docId;
 let seen,index=1;const paragraph=(text,link)=>{const start=index;index+=text.length+1;return{paragraph:{elements:[{startIndex:start,endIndex:index,textRun:{content:text+'\n',textStyle:link?{link:{url:link}}:{}}}]}};};
 const document={documentId:docId,revisionId:'1',tabs:[{tabProperties:{tabId:'t.0'},documentTab:{body:{content:[paragraph(CTA,url),paragraph(ROBOTS_CODE)]}}}]};
 const registrar=createCtaRegistrar({pool:{query:async sql=>({rows:sql.includes('WHERE b.document_id')?[]:[{status:'verified'}]})},service:{registerSharedHomework:async input=>{seen=input;return{bindingId:'bound',assignmentId:'assigned',entryUrl:url};}},verifyClassroomCopy:async input=>{assert.equal(input.doc_id,docId);assert.equal(input.submission_id,'3');},context:{snapshot:async()=>({classes:[{erp_course_class_id:'1293',erp_class_name_snapshot:'IC1293'}]})},docs:{read:async()=>document},resolveOwner:async()=>({classId:'1293',studentRef:'owner'}),entryKey:'unused'});
 const result=await registrar({doc_id:docId,classroom_course_id:'1',coursework_id:'2',submission_id:'3',student_id:'4',class_name:'IC1293'});
 assert.equal(result.status,'verified');assert.equal(seen.code,ROBOTS_CODE);assert.equal(seen.documentId,docId);assert.equal(seen.tabId,'t.0');
});

test('Legacy Reading CTA requires an explicitly enabled Classroom source',async()=>{
 const docId='fixture_legacy_document_1234567890';
 const paragraph=text=>({paragraph:{elements:[{textRun:{content:text+'\n'}}]}});
 const document={documentId:docId,tabs:[{tabProperties:{tabId:'t.0'},documentTab:{body:{content:[paragraph(CTA),paragraph(CODE)]}}}]};
 const event={doc_id:docId,classroom_course_id:'1',coursework_id:'2',class_name:'IC1234',check_only:true};
 let checked=0;
 const registrar=createCtaRegistrar({
  docs:{read:async()=>document},service:{lessonCatalog:async()=>({classes:[{classCode:'IC1234'}]})},
  verifyClassroomCopy:async()=>{checked++;},legacyCtaSources:new Set(['1:2'])
 });
 assert.equal((await registrar(event)).status,'eligible');
 assert.equal((await registrar({...event,coursework_id:'3'})).status,'not_applicable');
 assert.equal(checked,1);
});


test('Đối soát CTA cá nhân đúng lần giao mà không ghi hoặc đăng ký lại link chung', async()=>{
 const docId='fixture_robots_personal_doc_12345', token=secret(), pageBase='https://example.test/reading-practice/';
 const code=ROBOTS_CODE, url=pageBase+'?assignmentCode='+code+'&documentId='+docId+'#login?entry='+token;
 const paragraph=(text,start,link)=>({paragraph:{elements:[{
   startIndex:start,endIndex:start+text.length+1,textRun:{content:text+'\n',textStyle:link?{link:{url:link}}:{}},
 }] }});
 function document(link){
  return {documentId:docId,revisionId:'1',tabs:[{tabProperties:{tabId:'t.0'},
    documentTab:{body:{content:[paragraph(CTA,1,link),paragraph(code,CTA.length+2)]}}}]};
 }
 const event={doc_id:docId,classroom_course_id:'11',coursework_id:'22',submission_id:'submission',
   student_id:'44',class_name:'IC1293'};
 const row={binding_id:'personal-binding',assignment_id:'personal-assignment',student_ref:'owner',tab_id:'t.0',entry_hash:hash(token),
   cta_verified_at:'verified',job_status:'verified',entry_url:url,class_id:'1293',class_code:'IC1293',assignment_status:'open',
   source_course_id:'11',source_work_id:'22',code,
   owner_proof:{verifiedAt:'verified',googleUserId:'44',courseId:'11',courseWorkId:'22',submissionId:'submission',
     code,tabId:'t.0',documentId:docId}};
 let saved=row, live=document(url), reads=0;
 const registrar=createCtaRegistrar({
  pool:{query:async(sql,ids)=>{
   assert.match(sql.trimStart(),/^SELECT/);assert.doesNotMatch(sql,/FOR UPDATE/);
   assert.deepEqual(ids,[docId,code]);
   if(sql.includes('classroom_delivery'))return {rows:[]};
   assert.match(sql,/b\.assignment_id/);reads++;
   return {rows:[saved]};
  }},
  service:{registerSharedHomework:()=>assert.fail('Must keep personal registration')},
  context:{snapshot:async()=>({classes:[{erp_course_class_id:'1293',erp_class_name_snapshot:'IC1293'}]})},
  docs:{read:async()=>live},resolveOwner:async()=>({classId:'1293',studentRef:'owner'}),
  verifyClassroomCopy:async e=>assert.deepEqual(e,event),pageBase,
 });
 const result=await registrar(event);
 assert.equal(result.entryMode,'homework');assert.equal(result.bindingId,row.binding_id);assert.equal(result.entryUrl,url);
 assert.deepEqual(await registrar(event),result);
 saved={...row,owner_proof:{...row.owner_proof,courseWorkId:'wrong'}};
 await assert.rejects(registrar(event),e=>e.code==='DOC_IDENTITY_MISMATCH');
 saved={...row,entry_hash:hash(secret())};
 await assert.rejects(registrar(event),e=>e.code==='CTA_STORED_LINK_INVALID');
 saved={...row,job_status:'processing'};
 await assert.rejects(registrar(event),e=>e.code==='CTA_PENDING');
 saved=row;live=document();
 await assert.rejects(registrar(event),e=>e.code==='DOC_READBACK_FAILED');
 assert.equal(reads,6);
});
