import {test} from 'node:test';
import assert from 'node:assert/strict';
import {practiceContext} from '../src/practice-context.js';
const ref='12345678-abcd-4abc-bbbb-000000000000';
const row={id:'82',classCode:'IC1082',ready:true,studentRef:ref,name:'An'};
const good={apiVersion:1,capturedAt:new Date(200000).toISOString(),members:[row]};
let calls=[];
function context(source=()=>good){
 return practiceContext({url:'http://fixture/',key:'test',clock:()=>200000,
  fetcher:async (path,options)=>{calls.push([path,options]);return {ok:true,json:source};},
  fail:(code,message,status)=>{throw Object.assign(Error(message),{code,status});}});
}
const error={status:503,code:'PRACTICE_ROSTER_UNAVAILABLE',message:'Chưa xác minh được danh sách lớp đang học. Hãy thử lại sau.'};
test('live enrollment, stable identity and revocation',async()=>{
 const next={...row,id:'83',classCode:'IC1083',studentRef:ref.replace('1','2')};
 let members=[row,next];
 const c=context(()=>({...good,members}));
 assert.deepEqual(await c.classes(),[{id:'82',classCode:'IC1082'},{id:'83',classCode:'IC1083'}]);
 const [path,{headers,signal}]=calls[0];
 assert.equal(path,'http://fixture/v1/practice/rooms');assert.deepEqual(headers,{'x-k67-context-key':'test'});assert.ok(signal);
 assert.deepEqual(await c.student(82,ref),{studentRef:ref,name:'An'});
 assert.equal(await c.student('83',ref),undefined);
 members=[next];assert.deepEqual(await c.roster('82'),[]);
 members=[next,{...row,ready:false,studentRef:null,name:null}];
 await assert.rejects(c.roster(82),error);
 assert.equal((await c.roster('83')).length,1);
 members=[{...row,name:null,studentRef:null}];assert.deepEqual(await c.roster('82'),[]);
});
test('reject incomplete, ambiguous or stale records',async()=>{
 for(const raw of [{apiVersion:2},{capturedAt:'bad'},{members:[]},{members:{}},
 ...[-5001,120001].map(age=>({capturedAt:new Date(200000-age).toISOString()})),
 ...[{id:'0'},{id:'x'},{id:'2x'},{id:12},{classCode:'IC'},{classCode:'ICx'},{classCode:'IC2x'},{classCode:'xIC2'},
 {classCode:['IC2']},{ready:'true'},{studentRef:null},{studentRef:'bad'},{studentRef:[ref]},{name:' '},{name:10},
 {studentRef:'g'+ref.slice(1)},{studentRef:ref+'0'},{studentRef:'1'+ref},{studentRef:ref.slice(1)}].map(p=>({members:[{...row,...p}]})),
 ...[{id:'83'},{classCode:'IC1083'},{ready:false}].map(p=>({members:[row,{...row,studentRef:null,name:null,...p}]})),
 {members:[row,row]}])await assert.rejects(context(()=>({...good,...raw})).classes(),error);
 for(const age of [-5000,120000])assert.equal((await context(()=>({...good,capturedAt:new Date(200000-age).toISOString()})).classes()).length,1);
});
test('transport, JSON and timeouts fail once without a cached roster',async()=>{
 const timeout=AbortSignal.timeout;
 const times=[];
 AbortSignal.timeout=ms=>{times.push(ms);return timeout(ms);};
 try{
  let failures=0;
  for(const response of [null,{ok:false,json:()=>good},{ok:true,json(){throw Error();}} ,{ok:true,json:()=>({...good,members:[null]})}]){
   const c=practiceContext({url:'http://fixture',key:'x',clock:()=>200000,
    fetcher:async path=>{assert.equal(path,'http://fixture/v1/practice/rooms');if(!response)throw Error();return response;},
    fail:(code,message,status)=>{failures++;throw Object.assign(Error(message),{code,status});}});
   await assert.rejects(c.classes(),error);
  }
  assert.equal(failures,4);assert.deepEqual(times,[5000,5000,5000,5000]);
 }finally{AbortSignal.timeout=timeout;}
});
test('duplicate people and missing fields',async()=>{
 const second={...row,studentRef:ref.replace('1','2')};
 assert.equal((await context(()=>({...good,members:[row,second]})).roster(82)).length,2);
 for(const patch of [{id:'83',classCode:'IC1083',studentRef:ref},{id:['82']},{id:'x2'}, {studentRef:null},{name:null},{studentRef:ref.toUpperCase()}]){
  await assert.rejects(context(()=>({...good,members:[row,{...second,...patch}]})).student(82,ref),error);
 }
});
test('reject prefixed IDs and non-string labels, accept long ERP IDs',async()=>{
 for(const patch of [{id:'x82'},{name:new String('An')}]){
  await assert.rejects(context(()=>({...good,members:[{...row,...patch}]})).classes(),error);
 }
 assert.equal((await context(()=>({...good,members:[{...row,id:'1370'}]})).roster(1370)).length,1);
});
