import test from 'node:test';
import assert from 'node:assert/strict';
import {newAttemptGate,matchNewAttempt} from './rollout67.mjs';
const pack={id:'R16'};
const normal={version:'v1',class_id:'1124',assignment_id:'class-a'};
const doc={version:'v1',classroom_course_id:'312',classroom_delivery_id:'delivery-a'};
const rows=[['R16','v1','assignment','1124','class-a'],['R16','v1','classroom','312','delivery-a']];
test('Only the signed-in binding selected for new practice can start support',()=>{
  const enabled=newAttemptGate(JSON.stringify(rows));
  for(const b of [normal,doc]){
    assert.equal(enabled(pack,b),true);
    assert.equal(enabled({id:'R15'},b),false);
    assert.equal(enabled(pack,{...b,version:'v2'}),false);
    assert.equal(enabled(pack,{...doc,...normal}),false);
    assert.equal(newAttemptGate('[]')(pack,b),false);
    for(const k of Object.keys(b)){
      assert.equal(enabled(pack,{...b,[k]:null}),false);
      assert.equal(enabled(pack,{...b,[k]:'other'}),false);
    }
  }
  for(const bad of ['{}','[[1]]','[null]','[["R16","v1","other","1124","class-a"]]'])assert.throws(()=>newAttemptGate(bad));
});
test('Closing new attempts preserves historical reads',()=>{
  const original=process.env.K67_NEW_SCOPES;
  const lib={match:()=>pack};
  try{
    delete process.env.K67_NEW_SCOPES;
    assert.equal(matchNewAttempt(lib,normal),null);
    process.env.K67_NEW_SCOPES=JSON.stringify(rows);
    assert.equal(matchNewAttempt(lib,normal),pack);
    assert.equal(matchNewAttempt(null,normal),null);
    delete process.env.K67_NEW_SCOPES;
    assert.equal(matchNewAttempt(lib,normal),null);
    assert.equal(lib.match(normal,true),pack);
  }finally{
    if(original===undefined)delete process.env.K67_NEW_SCOPES;
    else process.env.K67_NEW_SCOPES=original;
  }
});
test('Reject malformed rollout before any lesson is available',()=>{
  for(const invalid of [{},'abc',null,32]){
    assert.throws(()=>newAttemptGate(JSON.stringify(invalid)),/Invalid K67 rollout/);
    assert.throws(()=>newAttemptGate(JSON.stringify([invalid])),/Invalid K67 target/);
  }
  for(const target of [rows[0].slice(0,4),[...rows[0],'extra'],{length:5},['x','v1','other','123','d']]){
    assert.throws(()=>newAttemptGate(JSON.stringify([rows[0],target])),/Invalid K67 target/);
  }
  for(const value of ['',null,42,0,' 1124','1124 ',['1124'],false]){
    const target=[...rows[0]];target[3]=value;
    assert.throws(()=>newAttemptGate(JSON.stringify([target])),/Invalid K67 target/);
  }
  assert.equal(newAttemptGate('')(pack,normal),false);
  const allow=newAttemptGate(JSON.stringify(rows));
  assert.equal(allow(null,normal),false);
  assert.equal(allow(pack,null),false);
  assert.equal(allow(null,null),false);
  for(const value of [undefined,null,0]){
    const bad=newAttemptGate(JSON.stringify([['R16','v1','assignment',String(value),'class-a']]));
    assert.equal(bad(pack,{...normal,class_id:value}),false);
  }
});
