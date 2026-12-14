import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import {createLearningRouter} from '../src/learning-routes.js';
import {evaluateCompleteness} from '../src/learning-domain.js';
import {parseFormDefinition,parseResponses} from '../src/learning-contracts.js';

const id=uuid(), hash='a'.repeat(64);
const sent='private input must not be logged';
const options=n=>Array.from({length:n},(_,i)=>({id:'opt'+i,label:'Lựa chọn '+i}));
const picks=n=>options(n).map(o=>o.id);
function item(attrs) {
  return {itemFamilyId:uuid(),itemVersionId:id,position:1,prompt:'Câu thử',interactionType:'long_text',
    pedagogicalTypeCode:'reflection',layoutType:'plain_prompt',graderType:'none',required:false,...attrs};
}
const definition=q=>parseFormDefinition({schemaVersion:'FormDefinitionV1',formVersionId:uuid(),title:'Mẫu',kind:'mixed',
  blocks:[{blockId:uuid(),checkpoint:1,title:'Nháp',items:[q]}]});
const pathFor={draft:['patch','/attempts/draft'],part:['post','/attempts/checkpoints/submit'],final:['post','/attempts/submit']};
function payload(route,responses) {
  return {attemptToken:uuid(),definitionHash:hash,responses,...(route==='draft'?{revision:2}:{draftRevision:1}),
    ...(route==='part'?{checkpoint:1,blockId:uuid(),checkpointSubmissionId:uuid(),idempotencyKey:uuid()}:{}),
    ...(route==='final'?{submissionId:uuid()}:{})};
}
function fixture() {
  const state={connections:0,logs:[],fail:false};
  const pool={async connect(){state.connections++;
    if(state.fail)throw Object.assign(Error(sent),{code:'NUMBER_SCORE_INVALID',httpStatus:400});
    return {release(){},async query(){return {rows:[],rowCount:0}}};
  }};
  const app=express();
  app.use(express.json());
  app.use(createLearningRouter({pool,authenticate:(_q,_s,next)=>next(),logger:{info:s=>state.logs.push(JSON.parse(s))}}));
  app.use((error,req,res,next)=>res.status(500).json({ok:false,error:'INTERNAL_ERROR',requestId:uuid()}));
  return {state,send:(route,body)=>{const [method,path]=pathFor[route];return request(app)[method](path).send(body)}};
}
const count=n=>Object.fromEntries(Array.from({length:n},()=>[uuid(),sent]));
for(const route of Object.keys(pathFor)){
  test(route+' · cùng hợp đồng trước khi mở giao dịch',async()=>{
    const {state,send}=fixture();
    for(const [responses,success] of [
      [{},true],[{[id]:''},true],...[0,10,11,-1,1.5].map(correct=>[{[id]:{correct,total:10}},correct===0||correct===10]),
      ...[0,10,11,40,41].map(n=>[{[id]:picks(n)},n>0&&n<=40]),[count(100),true],[count(101),false]
    ]){
      const input=payload(route,responses),before=state.connections;
      const result=await send(route,input);
      assert.equal(state.connections-before,Number(success));
      if(success){assert.notEqual(result.status,500);continue;}
      assert.equal(result.status,400);
      assert.equal(result.text.includes(sent),false);
      if(Object.hasOwn(responses,id))assert.equal(result.body.itemVersionId,id);
      const record=state.logs.find(x=>x.correlation===result.body.requestId);
      assert.equal(record?.status,400);
      assert.equal(record?.phase,'input');
      assert.equal(record?.requestedRevision,route==='draft'?2:1);
      assert.match(record?.attemptTokenTrace,/^[0-9a-f]{16}$/);
      const raw=JSON.stringify(state.logs);
      for(const privateValue of [sent,input.attemptToken,id])assert.equal(raw.includes(privateValue),false);
    }
    state.fail=true;
    const failure=await send(route,payload(route,{}));
    assert.equal(failure.status,500);assert.equal(failure.body.error,'INTERNAL_ERROR');
    assert.ok(state.logs.some(r=>r.status===500&&r.failureId===failure.body.requestId));
  });
}
test('Ràng buộc theo đúng phiên bản, số ô, nhóm loại trừ và lựa chọn cũ',()=>{
 const checks=(attrs,good,bad)=>{
   const d=definition(item(attrs));
   for(const v of good)evaluateCompleteness(d,{[id]:v});
   for(const v of bad)assert.throws(()=>evaluateCompleteness(d,{[id]:v}),e=>e.httpStatus===400&&e.itemVersionId===id);
 };
 checks({interactionType:'number_score',interactionConfig:{min:2,max:10,step:2}},
   [{correct:2,total:10},{correct:10,total:10}],[{correct:0,total:10},{correct:3,total:10},{correct:7,total:11}]);
 checks({interactionType:'number_score',interactionConfig:{max:10,step:0.5}},[{correct:3,total:10}],[{correct:3,total:11}]);
 checks({interactionType:'multi_choice_group',layoutType:'multiple_choice_cards',options:options(40)},
   [picks(10),picks(11),picks(40)],[['opt1','opt1'],['unknown'],'opt1']);
 checks({interactionType:'multi_choice_group',layoutType:'multiple_choice_cards',kind:'survey',options:options(40),
   interactionConfig:{maxSelections:11,exclusiveOptionId:'opt39'}},[picks(11),['opt39']],[picks(12),['opt1','opt39']]);
 checks({interactionType:'multi_choice_group',layoutType:'matching_pairs',options:options(2),interactionConfig:{matchingPrompts:['A','B']}},
   [['','opt1']],[['opt1'],['opt1','unknown'],picks(11)]);
 checks({interactionType:'short_text',layoutType:'numbered_short_texts',interactionConfig:{responseCount:2}},
   [['','a']],[['1'],picks(10),picks(11)]);
 checks({interactionType:'single_choice',options:options(2)},['opt1',''],['opt3',picks(1)]);
 checks({interactionType:'multi_choice_group',graderType:'unordered_group_slot',groupId:'group',options:options(4)},
   ['opt0'],['opt5',picks(2)]);
 assert.throws(()=>parseResponses({[id]:[]}));
});
