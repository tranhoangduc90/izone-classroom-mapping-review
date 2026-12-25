import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import request from 'supertest';
import {fixture} from './helpers.js';
import {authoredLesson} from '../src/authored-content.js';
import {createReadingService} from '../src/service.js';
import {createApp} from '../src/app.js';
import {uuid} from '../src/domain.js';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {buildPreHomework,DEEP_SEA_CODE} from '../src/pre-homework.js';
import {FROZEN_FOOD_CODE,validateFrozenFood,frozenFoodConfig} from '../src/frozen-food.js';

// Fake questions and answers only. The actual lesson stays in the private content store.
function sample(){
 const feedback={hint:'Try again',explanation:'Example'};
 return {code:FROZEN_FOOD_CODE,title:'Frozen Food',contentVersion:'unit',version:'sample',
  document:'<script>const x=__MATERIALS_PRE_SETUP__;</script>',
  glossary:Object.fromEntries(['conserving','insulated','shipment','were rationed','affordable','gradually'].map(k=>[k,'sample'])),
  vocabulary:Array.from({length:6},(_,i)=>({id:'v'+i,answer:'CAB'[i%3],...feedback})),
  practice:[['A1'],['B1','B3'],['A2','A3'],['A4']].map((evidence,i)=>({
   id:'p'+i,kind:i<2?'word':'judgment',answer:i<2?'example':'TRUE',evidence,...feedback}))};
}
function setup(){
 const pack=validateFrozenFood(sample()),stored=new Map(),events=[];
 const db={query:async(sql,params)=>{
  const key=JSON.stringify(params.slice(0,3));
  if(sql.startsWith('INSERT'))stored.set(key,{...stored.get(key),...params[3]});
  return {rows:stored.has(key)?[{marks:stored.get(key)}]:[]};
 }};
 const binding={id:'test-binding-private',code:pack.code,version:'unit',class_id:'71',class_code:'DEMO',
  student_ref:'learner-a',assignment_id:'lesson-a',content_id:'content-a'};
 const control={decision:'needs_support',scope:new Set(['DEMO']),native:'DEMO',reads:0};
 const supportPool={query:async()=>{control.reads++;if(control.offline)throw Error('unavailable');
  return {rows:control.decision?[{decision:control.decision}]:[]};}};
 const mappingAuthority={learner:async()=>({state:'mapped',classId:'71',studentRef:'learner-a',classCode:control.native})};
 const context={snapshot:async()=>({students:['a','b'].map(letter=>({erp_course_class_id:'71',public_id:'learner-'+letter,
  erp_student_contact_id:'contact-'+letter,status:'approved'})),
  memberships:['a','b'].map(letter=>({erp_course_class_id:'71',erp_student_contact_id:'contact-'+letter,source_state:'active'}))})};
 const frozenFood={classes:()=>control.scope,pack};
 const feature=buildPreHomework({pool:db,supportPool,mappingAuthority,context,frozenFood,
  activeClasses:new Set(['DEMO']),pack:{...pack,version:'other',document:'old'},report:e=>events.push(e)});
 const submit=(id,answer,evidence=[])=>feature.answer(binding,{item:id,answer,evidence,version:pack.version});
 return {db,feature,pack,frozenFood,events,control,binding,submit};
}

test('Frozen Food validates private material and never publishes unsolved keys',async()=>{
 const {feature,binding}=setup();
 for(const mutate of [
  p=>p.vocabulary.pop(),p=>p.practice[2].id='p1',p=>p.vocabulary[2].answer='D',
  p=>p.practice[2].evidence=['B1','B1'],p=>p.practice[0].evidence=['B4'],
  p=>p.document='bad',p=>p.glossary={other:'extra'},p=>p.code=DEEP_SEA_CODE,
 ]){
  const bad=sample();mutate(bad);assert.throws(()=>validateFrozenFood(bad));
 }
 const opened=await feature.open(binding);
 assert.deepEqual(opened.solutions,{});assert.equal(opened.correctPractice,0);
 assert.equal(opened.vocabulary,undefined);assert.equal(opened.practice,undefined);
});

test('All 10 marks are authoritative, independent of other assignments, learners and lessons',async()=>{
 const {feature,db,pack,binding:b,submit,events}=setup();
 const blocked=target=>assert.rejects(feature.gate(target,db),{code:target.code===DEEP_SEA_CODE?'PRE_HOMEWORK_REQUIRED':'FROZEN_PRE_HOMEWORK_REQUIRED'});
 const retry=await submit('v0','A');assert.equal(retry.feedback,'Try again');
 for(const row of pack.vocabulary)assert.equal((await submit(row.id,row.answer)).correct,true);
 for(const evidence of [['B1'],['B1','B1'],['B1','B3','B2']]){
  const result=await submit('p1','example',evidence);assert.equal(result.correct,false);assert.equal(result.solutions.p1,undefined);
 }
 for(const row of pack.practice.slice(0,3))assert.equal((await submit(row.id,' '+row.answer.toUpperCase()+' ',row.evidence.toReversed())).correct,true);
 await blocked(b);assert.equal((await submit('p3','TRUE',['A4'])).done,true);
 await feature.gate(b,db);
 await blocked({...b,assignment_id:'other'});await blocked({...b,student_ref:'learner-b'});
 await blocked({...b,code:DEEP_SEA_CODE});
 assert.ok(events.some(e=>e.action==='blocked'&&e.correctPractice===3));
 assert.ok(events.some(e=>e.action==='allowed'));
 assert.doesNotMatch(JSON.stringify(events),/test-binding-private|lesson-a|learner-a|example|contact-a/);
});

test('Current classifications, disabled classes, mapping failures and missing material are distinct',async()=>{
 const {feature,db,control,binding:b,frozenFood}=setup();
 const notReady={code:'PRE_HOMEWORK_STATUS_UNAVAILABLE'};
 const normal={needsSupport:false};
 for(const decision of ['standard','pending',null]){
  control.decision=decision;assert.deepEqual(await feature.open(b),normal);
  await assert.rejects(feature.answer(b,{version:'sample',item:'v0',answer:'C'}),{code:'PRE_HOMEWORK_NOT_AVAILABLE'});
 }
 control.decision='needs_support';control.offline=true;
 await assert.rejects(feature.gate(b,db),notReady);
 const reads=control.reads;control.scope=new Set();
 assert.deepEqual(await feature.open(b),normal);assert.equal(control.reads,reads);
 assert.deepEqual(await feature.open({...b,code:'unrelated'}),normal);
 control.scope=new Map([['DEMO','71']]);control.offline=false;
 await assert.rejects(feature.gate({...b,class_id:'99'},db),notReady);
 await assert.rejects(feature.gate({...b,version:'other'},db),notReady);
 const native={...b,classroom_delivery_id:'native',assignment_id:null,class_code:'Descriptive name'};
 assert.equal((await feature.open(native)).needsSupport,true);
 control.native='OTHER';await assert.rejects(feature.gate({...native,class_code:'DEMO'},db),notReady);
 frozenFood.pack=null;await assert.rejects(feature.gate(b,db),notReady);
 assert.equal((await feature.open({...b,code:DEEP_SEA_CODE})).document,'old');
});

test('Frozen scope switches independently and follows the trusted K67 registry',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'reading-scope-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const packPath=join(dir,'content.json'),scopePath=join(dir,'scope.json');
 assert.equal(frozenFoodConfig({}),null);
 writeFileSync(packPath,JSON.stringify(sample()));writeFileSync(scopePath,'[]');
 const feature=frozenFoodConfig({packPath,scopePath});
 assert.equal((await feature.classes()).size,0);
 writeFileSync(scopePath,'["DEMO"]');assert.ok((await feature.classes()).has('DEMO'));
 writeFileSync(scopePath,'{"currentK67":true}');
 const read={query:async sql=>{assert.match(sql,/FROM mapping.k67_cta_classes$/);return {rows:[{class_code:'DEMO',id:'71'}]}}};
 assert.equal((await feature.classes(read)).get('DEMO'),'71');
 await assert.rejects(feature.classes({query:async()=>({rows:[]})}));
 writeFileSync(scopePath,'invalid');await assert.rejects(feature.classes(read));
});

// Exercise the existing HTTP and transactional paths with private keys replaced by a toy lesson.
function sampleContent() {
 const code=FROZEN_FOOD_CODE;
 const lesson=authoredLesson(code);
 const sentence='An example is on the desk.';
 const p=text=>({runs:[{text,background:'#fff2cc'}]});
 const passage=Object.fromEntries(lesson.paragraphs.map(id=>[id,sentence]));
 const key={},entries={};
 const groups=lesson.groups.map(meta=>{
  const questions=[];
  for(let n=meta.start;n<=meta.end;n++){
   const word=meta.kind==='completion';
   const text=word?'The example is on the ___.':'There is an example on the desk.';
   questions.push({n,text});
   key[n]=[word?'desk':'TRUE'];
   entries[n]={number:n,kind:meta.kind,answer:key[n],prompt:p(text),reason:[p(sentence)],
    evidenceGroups:[{paragraph:lesson.paragraphs[0],speaker:'',paragraphs:[p(sentence)],marks:[{start:21,end:25,background:'#fff2cc'}]}]};
  }
  return {...meta,instruction:'Read the example.',questions,...(meta.kind==='tfng'
   ?{options:['TRUE','FALSE','NOT GIVEN'].map(value=>({value,text:value}))}:{maxWords:1})};
 });
 return {code,version:'unit',totalMs:lesson.totalMs,key,explanations:{entries},
  definition:{authored:true,lesson,passage,mcq:[],groups}};
}

test('Frozen Food HTTP with SQL preserves progress, blocks early starts and keeps the old attempt on a failed reset',async t=>{
 const f=await fixture(sampleContent());t.after(f.close);
 const {pool,studentRef,token,registration}=f;
 const {classId,classCode}=registration;
 await pool.query(readFileSync(new URL('../db/011-pre-homework-progress.sql',import.meta.url),'utf8').split('GRANT')[0]);
 const member={erp_course_class_id:classId,erp_student_contact_id:'40001'};
 const context={...f.context,snapshot:async()=>({
  students:[{...member,public_id:studentRef,status:'approved'}],memberships:[{...member,source_state:'active'}]})};
 let unavailable=false;
 const pack=validateFrozenFood(sample());
 const preHomework=buildPreHomework({pool,context,
  frozenFood:{pack,classes:async()=>new Map([[classCode,classId]])},
  supportPool:{query:async()=>{
   if(unavailable)throw Error('fixture offline');
   return {rows:[{decision:'needs_support'}]};
  }}});
 const service=createReadingService({pool,context,
  // This fixture has no live Google account. The production verifier is tested independently.
  verifyAccount:async scope=>{if(!scope.code||!scope.studentRef||!scope.classId||!scope.classRef)throw Error('INCOMPLETE_ACCOUNT_SCOPE');},
  clock:f.clock,pageBase:'https://example.test/reading-practice/',preHomework});
 const app=createApp({pool,service,origins:['https://example.test']});
 const auth=r=>r.set('Authorization','Bearer '+token);
 const post=(action,body)=>auth(request(app).post('/api/'+action)).send(body);
 const progress=()=>auth(request(app).get('/api/pre-homework'));
 const jobs=async()=>Number((await pool.query('SELECT count(*) n FROM reading_practice.doc_job')).rows[0].n);
 const before=await jobs(),start={owner:'device1',operationId:uuid()};
 const answer=(row,evidence=row.evidence||[])=>post('pre-homework/answer',{version:pack.version,item:row.id,answer:row.answer,evidence});
 assert.deepEqual((await progress().expect(200)).body.solutions,{});
 await Promise.all(pack.vocabulary.slice(0,2).map(row=>answer(row).expect(200)));
 for(const row of [...pack.vocabulary.slice(2),...pack.practice.slice(0,3)])await answer(row).expect(200);
 const last=pack.practice[3];
 assert.equal((await answer(last,[]).expect(200)).body.correct,false);
 const partial=(await progress().expect(200)).body;
 assert.deepEqual([partial.done,partial.correctVocabulary,partial.correctPractice],[false,6,3]);
 assert.equal((await post('begin',start).expect(409)).body.error.code,'FROZEN_PRE_HOMEWORK_REQUIRED');
 assert.equal((await service.read({token})).attempts.length,0);
 assert.equal(await jobs(),before);
 assert.equal((await answer(last).expect(200)).body.done,true);
 const opened=(await post('begin',start).expect(200)).body;
 const attemptId=opened.attempts[0].id;
 assert.equal(opened.attempts[0].remainingMs,1200000);
 assert.equal((await post('begin',start).expect(200)).body.attempts[0].id,attemptId);
 assert.equal(await jobs(),before+1);
 unavailable=true;
 const prior=await service.read({token});
 await post('reset',{...start,operationId:uuid(),attemptId,lease:opened.lease}).expect(503);
 assert.deepEqual(await service.read({token}),prior);
 assert.equal(await jobs(),before+1);
});
