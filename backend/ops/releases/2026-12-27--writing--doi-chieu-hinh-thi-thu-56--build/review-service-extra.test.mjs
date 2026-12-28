import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewAction} from './review-service.mjs';

const auth={subject:'X',email:'demo@example.invalid',classIds:['C']};
const body={examId:'mock-test-k56-a',classId:'C',studentId:'S',attemptId:'A'};
const uuid='abcdef01-2345-4000-8000-000000000001';
async function reject(b=body,a=auth,action='preview'){
  let calls=0;
  const store={[action](){calls++}};
  await assert.rejects(reviewAction({action,body:b,auth:a,store}),
    {name:'Error',message:'REVIEW_INVALID'});
  assert.equal(calls,0);
}

test('trusted identity fields',async()=>{
  await reject(body,null);
  for(const key of ['subject','email'])
    for(const value of [undefined,null,7,'','  '])
      await reject(body,{...auth,[key]:value});
});

test('plain body and exam boundaries',async()=>{
  await reject(Object.assign(Object.create(null),body));
  await reject(Object.assign(Object.create({}),body));
  for(const suffix of ['', 'a'.repeat(33),'a!','A','a-b'])
    await reject({...body,examId:'mock-test-k56-'+suffix});
  await reject({...body,examId:'x'+body.examId});
  for(const suffix of ['a','9'.repeat(32)]){
    const b={...body,examId:'mock-test-k56-'+suffix},result={status:'ok'};
    const store={preview:()=>result};
    assert.equal(await reviewAction({action:'preview',body:b,auth,store}),result);
  }
});

test('UUID version, variant, case and anchors',async()=>{
  for(const receipt of ['x'+uuid,uuid+'x',uuid.toUpperCase(),
    uuid.replace('-4000','-1000'),uuid.replace('-8000','-7000')])
    await reject({...body,receipt},auth,'receipt');
});
