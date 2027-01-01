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
