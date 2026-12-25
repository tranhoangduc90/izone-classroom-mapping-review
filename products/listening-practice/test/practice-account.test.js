import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyPracticeAccount as verify} from '../src/practice-account.js';
const verifyPracticeAccount=(scope,fetcher)=>verify(scope,(code,message,status)=>{throw Object.assign(Error(message),{status,code});},fetcher);
const scope={code:'67-practice-reading_q',classId:'82',studentRef:'id',classRef:'IC1082',ticket:'a'.repeat(43)};
const denied={status:403,code:'PRACTICE_ACCOUNT_REQUIRED',message:'Hãy tải lại trang để xác minh tài khoản Google của lớp.'};
const unavailable={status:503,code:'PRACTICE_IDENTITY_UNAVAILABLE',message:'Chưa xác minh được tài khoản. Hãy thử lại.'};
test('bound request and fail closed',async()=>{
 let calls=0;
 const ok=async(url,init)=>{
  calls++;
  assert.equal(url,'https://ducizone.ddns.net/homework-writing67-api/api/access/practice-confirm');
  assert.deepEqual(init.headers,{'Content-Type':'application/json'});
  assert.equal(init.method,'POST');assert.equal(init.redirect,'error');
  assert.deepEqual(JSON.parse(init.body),scope);assert.ok(init.signal);
  return {ok:true,status:200,json:async()=>({verified:true})};
 };
 const prev=AbortSignal.timeout;
 try{
  AbortSignal.timeout=ms=>{assert.equal(ms,10000);return prev(ms);};
  await verifyPracticeAccount(scope,ok);assert.equal(calls,1);
 }finally{AbortSignal.timeout=prev;}
 for(const ticket of [undefined,[scope.ticket],scope.ticket.slice(1),scope.ticket+'0','!'+scope.ticket,scope.ticket+'!',scope.ticket.slice(1)+'!']){
  await assert.rejects(verifyPracticeAccount({...scope,ticket},ok),denied);
 }
 assert.equal(calls,1);
 for(const status of [403,500,200]){
  await assert.rejects(verifyPracticeAccount(scope,async()=>({status,ok:status===200,json:()=>({verified:status===500})})),status===500?unavailable:denied);
 }
 for(const verified of [1,'true',null,undefined])await assert.rejects(verifyPracticeAccount(scope,async()=>({ok:true,json:()=>({verified})})),unavailable);
 await assert.rejects(verifyPracticeAccount(scope,async()=>{throw Error('timeout')}),unavailable);
});
