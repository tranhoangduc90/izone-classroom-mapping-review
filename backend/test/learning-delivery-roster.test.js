import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryRosterSource,rosterProblem} from '../src/learning-delivery-roster.js';
test('live assignment follows the running course, even outside the old class list',()=>{
  for(const course of ['4','5']){
    for(const id of ['1417','2018']){
      const sources=deliveryRosterSource(id,course,'all');
      assert.deepEqual([...sources],[[id,'intraday']]);
      assert.equal(deliveryRosterSource(id,course,''),undefined);
    }
  }
});
test('pilot never enables another class or course',()=>{
  assert.equal(deliveryRosterSource(1417,4,'1417, 1234').get('1417'),'intraday');
  for(const args of [['141','4','1417'],['1417',null,'all'],['1417','45','all'],['0','5','all'],['1417','4','off']])
    assert.equal(deliveryRosterSource(...args),undefined);
});
test('distinguish missing registration, identity, changed list and outage',()=>{
  assert.deepEqual(['ROSTER_SOURCE_INCOMPLETE','ROSTER_READ_SUPERSEDED','PROGRESS_ROSTER_IDENTITY_CONFLICT','ROSTER_SOURCE_UNAVAILABLE','other'].map(rosterProblem),
    ['incomplete','source_changed','identity_conflict','unavailable','verification_failed']);
});
test('scope is exact and optional',()=>{
  assert.equal(deliveryRosterSource(123,5,'28, 123 ').get('123'),'intraday');
  assert.equal(deliveryRosterSource('123','5',null),undefined);
  assert.equal(deliveryRosterSource('a123','5','all'),undefined);
  assert.equal(deliveryRosterSource('123a','5','all'),undefined);
});

import {deliveryStage} from '../src/learning-delivery-stage.js';
test('Operator stages isolate watch, pilot, both courses and makeup',()=>{
 const stage=value=>deliveryStage({LEARNING_DELIVERY_STAGE_FILE:'demo'},()=>value);
 for(const value of ['','off','pilot:0','pilot:1a','observe:all','pilot:1234567890123456789',null])
   assert.deepEqual(stage(value),{});
 assert.deepEqual(stage('observe:1417'),{watch:'1417',live:undefined,makeup:false});
 assert.deepEqual(stage('pilot:1417'),{watch:'1417',live:'1417',makeup:false});
 assert.deepEqual(stage('all'),{watch:'all',live:'all',makeup:false});
 assert.deepEqual(stage('makeup\n'),{watch:'all',live:'all',makeup:true});
});
test('Stage uses explicit env only without a file and fails closed on bad reads',()=>{
  const env={LEARNING_DELIVERY_WATCH:'2',LEARNING_DELIVERY_LIVE_ROSTER:'1'};
  for(const flag of ['1','0','',undefined]){
    assert.deepEqual(deliveryStage({...env,LEARNING_DELIVERY_MAKEUP:flag}),
      {watch:'2',live:'1',makeup:flag==='1'});
  }
  const file={...env,LEARNING_DELIVERY_MAKEUP:'1',LEARNING_DELIVERY_STAGE_FILE:'stage.txt'};
  const calls=[];
  const read=(...args)=>{calls.push(args);return ' pilot:1\n';};
  assert.deepEqual(deliveryStage(file,read),{watch:'1',live:'1',makeup:false});
  assert.deepEqual(calls,[['stage.txt','utf8']]);
  assert.deepEqual(deliveryStage(file,()=> 'xpilot:1'),{});
  assert.deepEqual(deliveryStage(file,()=>{throw Object.assign(Error(),{code:'ENOENT'});}),{});
});

test('A missing rollout never selects even a single digit class',()=>{
  for(const rollout of [null,'',false,0])
    assert.equal(deliveryRosterSource('1','4',rollout),undefined);
});
