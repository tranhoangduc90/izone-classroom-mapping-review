// Synthetic input only. Run from a copy of the preview API with its own dependencies and empty data directory.
import {randomUUID as id} from 'node:crypto';
import {mkdtemp} from 'node:fs/promises';
import assert from 'node:assert/strict';
import request from 'supertest';
import {createLearningDemoApp,createPGlitePool,openLearningDemoDatabase} from './src/learning-demo.js';
import {createLearningDemoGrant} from './src/learning-demo-grant.js';
import {parseFormDefinition,parseFormGradingKey} from './src/learning-contracts.js';
import {sha256,stableStringify} from './src/learning-domain.js';

const baseline=process.env.BEFORE==='1';
const db=await openLearningDemoDatabase(await mkdtemp('/tmp/isolated-preview-'));
try {
 const pool=createPGlitePool(db),origin='https://fixture.example.test',secret=id();
 const formVersionId=id(),assignmentId=id(),token=id(),number=id(),multi=id(),text=id();
 const choices=Array.from({length:40},(_,i)=>({id:'o'+i,label:'Mục '+(i+1)}));
 const survey={kind:'survey',maxScore:0,required:false,graderType:'none',skillCodes:['reading']};
 const definition=parseFormDefinition({schemaVersion:'FormDefinitionV1',kind:'mixed',courseCode:'67',formVersionId,
   title:'Phiếu lớp mẫu',blocks:[{title:'Học viên thử',blockId:id(),checkpoint:1,items:[
    {...survey,itemFamilyId:id(),itemVersionId:number,position:1,prompt:'Số câu đúng',interactionType:'number_score',
      pedagogicalTypeCode:'self_reported_score',layoutType:'plain_prompt',interactionConfig:{min:0,max:10,step:1}},
    {...survey,itemFamilyId:id(),itemVersionId:text,position:2,prompt:'Em muốn góp ý gì?',interactionType:'long_text',
      pedagogicalTypeCode:'reflection',layoutType:'plain_prompt'},
    {...survey,itemFamilyId:id(),itemVersionId:multi,position:3,prompt:'Chọn các mục phù hợp',interactionType:'multi_choice_group',
      pedagogicalTypeCode:'multiple_choice',layoutType:'multiple_choice_cards',interactionConfig:{maxSelections:40},options:choices}
   ]}]});
 const gradingKey=parseFormGradingKey({schemaVersion:'FormGradingKeyV1',formVersionId,graderVersion:1,items:{},groups:{}});
 const source={sourceAssignmentId:assignmentId,blockReleases:[],title:definition.title,definition,gradingKey,
   definitionHash:sha256(stableStringify(definition)),className:'Lớp mẫu',courseCode:'67',sessionNumber:1};
 const grant=createLearningDemoGrant({assignmentId,publicToken:token,definitionHash:source.definitionHash,secret});
 const app=createLearningDemoApp({pool,fetchSource:async key=>{assert.equal(key,token);return source;},allowedOrigin:origin,grantSecret:secret});
 const headers={origin,'x-progress-log-demo':'1'};
 const call=async (path,body,status=200,special={},method='post')=>{
   const result=await request(app)[method]('/api/'+path).set({...headers,...special}).send(body);
   if(status!==result.status)console.log('unexpected',path,result.status,result.body?.error);
   assert.equal(result.status,status);return result.body;
 };
 const dbCount=async table=>Number((await pool.query('SELECT count(*) AS n FROM learning.'+table)).rows[0].n);
 const {run}=await call('demo/runs',{grant},201);
 const {publicToken,teacherToken}=run;
 await call('demo/runs/open-blocks',{},200,{'x-demo-teacher-token':teacherToken});
 const {assignment}=await call('learning/assignments/open',{publicToken});
 const {definitionHash,roster}=assignment;
 const login=i=>({publicToken,studentRef:roster[i].studentRef,clientIdempotencyKey:id(),identityConfirmed:true});
 const resume=(i,status=200)=>call('learning/attempts/resume',login(i),status);
 const first=await resume(0,404);
 if(!baseline)assert.equal(first.error,'ATTEMPT_NOT_FOUND');
 assert.equal(await dbCount('attempt'),0);
 const {attempt}=await call('learning/attempts/start',login(0),201),attemptToken=attempt.attemptToken;
 const draft=(responses,revision,code=200)=>call('learning/attempts/draft',{attemptToken,definitionHash,responses,revision},code,{},'patch');
 await draft({[text]:'đang làm'},1);
 if(baseline){
   await resume(0,404);
   console.log('BASELINE no resume endpoint after a successful save');
 }else{
   const wrong=await draft({[text]:'thử',[number]:{correct:11,total:10}},2,400);
   assert.equal(wrong.itemVersionId,number);assert.equal(wrong.error,'INVALID_DRAFT');assert.equal(wrong.reason,'NUMBER_SCORE_INVALID');
   const read=await resume(0);
   assert.equal(read.attempt.draftRevision,1);assert.deepEqual(read.attempt.draft,{[text]:'đang làm'});
   await resume(1,404);
   assert.equal(await dbCount('attempt'),1);
   const responses={[text]:'vẫn giữ nội dung',[number]:{correct:9,total:10},[multi]:choices.map(o=>o.id)};
   await draft(responses,2);
   const {attempt:again}=await resume(0);
   assert.equal(again.attemptToken,attemptToken);
   assert.equal(again.draftRevision,2);assert.deepEqual(again.draft,responses);
   assert.equal(await dbCount('attendance_event'),0);
   const base={attemptToken,definitionHash,draftRevision:2,responses};
   const bad={...responses,[multi]:[...responses[multi],choices[0].id]};
   await draft(bad,3,400);
   const part={...base,checkpoint:1,blockId:assignment.definition.blocks[0].blockId,checkpointSubmissionId:id(),idempotencyKey:id()};
   await call('learning/attempts/checkpoints/submit',{...part,responses:bad},400);
   await call('learning/attempts/submit',{...base,responses:bad,submissionId:id()},400);
   assert.equal(await dbCount('attendance_event'),0);
   await call('learning/attempts/checkpoints/submit',part,201);
   const last={...base,submissionId:id()};
   const final=await call('learning/attempts/submit',last);assert.equal(final.receipt.submissionId,last.submissionId);
   assert.deepEqual((await call('learning/attempts/submit',last)).receipt,final.receipt);
   assert.equal(await dbCount('submission'),1);await resume(0,404);
   assert.equal(await dbCount('attempt'),1);
   console.log('PASS demo identity, invalid 11, corrected 9, 40/41, one final receipt');
 }
}finally{await db.close()}
