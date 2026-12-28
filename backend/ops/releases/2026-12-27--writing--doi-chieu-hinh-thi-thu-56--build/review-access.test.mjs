import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {reviewAccess} from './review-access.mjs';

const now=1000, email='teacher@example.invalid', subject='lab-01';
const owner=Object.freeze({email,subject,enabled:true});
const token=Object.freeze({kind:'teacher',account:email,subject,expires:now+1});
const allocation=Object.freeze({policy:'figure-1',examId:'mock-test-k56-future',
  imageSha:'b'.repeat(64)});
const sha=s=>createHash('sha256').update(s).digest('hex');
const expected={examId:allocation.examId,imageSha:allocation.imageSha,
  accountKey:sha('["teacher@example.invalid","lab-01"]'),enabled:true};

function deny(o,t,a){
  assert.equal(reviewAccess(o,t,a,now,()=>assert.fail('unexpected hash')),null);
}
test('matching teacher one tick before expiry',()=>{
  assert.deepEqual(reviewAccess(owner,token,allocation,now,sha),expected);
});
test('disabled keeps receipt identity without enabling review',()=>{
  for(const enabled of [false,undefined,null,0,1,'true']){
    assert.deepEqual(reviewAccess({...owner,enabled},token,allocation,now,sha),
      {...expected,enabled:false});
  }
  deny({...owner,enabled:false},{...token,subject:'lab-02'},allocation);
});
test('missing or wrong session',()=>{
  for(const t of [undefined,null,{}, {...token,kind:'student'},
    {...token,kind:undefined},{...token,account:email.toUpperCase()},
    {...token,account:undefined},{...token,subject:undefined}])
    deny(owner,t,allocation);
});
test('matching email with different subject is rejected',()=>{
  deny(owner,{...token,subject:'lab-02'},allocation);
});
test('expiry is exclusive and must be a safe integer',()=>{
  for(const expires of [now-1,now,undefined,null,'1001',1000.5,NaN,Infinity,2**53])
    deny(owner,{...token,expires},allocation);
});
test('legacy and missing allocations',()=>{
  for(const a of [null,undefined,{}, {...allocation,policy:'legacy'}])
    deny(owner,token,a);
});
test('missing or blank owner identity even when session agrees',()=>{
  deny(null,token,allocation);
  deny(undefined,token,allocation);
  for(const x of [undefined,null,1,'',' \t ']){
    deny({...owner,email:x},{...token,account:x},allocation);
    deny({...owner,subject:x},{...token,subject:x},allocation);
  }
});
