import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPortalTokenReader,createPortalAssignmentScheduleReader} from '../src/learning-portal-assignment-schedule.js';
import {createLearningPortalClassReader} from '../src/learning-portal-class-reader.js';
import {createPortalClassRosterReader} from '../src/learning-portal-class-roster.js';
const issued = i => 'header.fixture'+i+'.signature';
const success = (i,expires_in=300)=>Response.json({access_token:issued(i),expires_in});
const fault = (status=503,headers={})=>Response.json({error_description:'never log my password'},{status,headers});
async function setup(t,answer,options={}) {
  const directory=await mkdtemp(join(tmpdir(),'token-fixture-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const credentialsFile=join(directory,'credentials.json');
  await writeFile(credentialsFile,JSON.stringify({username:'teacher@example.test',password:'secret-fixture'}));
  const f={clock:1700000000000,calls:[],active:0,peak:0,logs:[]};
  const log=line=>f.logs.push(JSON.parse(line));
  const reader=createPortalTokenReader({credentialsFile,now:()=>f.clock,random:()=>0,
    wait:async ms=>{f.clock+=ms},logger:{warn:log,info:log},...options,
    fetchImpl:async(_url,opts)=>{
      f.calls.push(f.clock);f.peak=Math.max(f.peak,++f.active);
      try{return await answer(f.calls.length,f,opts)}finally{f.active--}
    }});
  return Object.assign(f,{reader,get:(p={})=>reader.get(p)});
}
const attempt=promise=>promise.catch(()=>null);
const crowd=async(f,n=200)=>Promise.all(Array.from({length:n},()=>attempt(f.get())));
test('Một nguồn, 200 phiên, một lượt dò khi lỗi thoáng qua, không ghi thông tin riêng',async t=>{
 const f=await setup(t,i=>i===1?fault():success(i));
 const start=f.clock;
 assert.deepEqual(new Set(await crowd(f)),new Set([issued(2)]));
 assert.equal(f.calls.length,2);assert.equal(f.peak,1);assert.ok(f.clock-start<=5000);
 const row=f.logs.find(x=>x.operation==='portal_token_refresh'&&x.status==='failed');
 assert.equal(row.reason,'upstream_http_error');assert.equal(row.waiters,200);assert.equal(row.retryInMs,1000);
 assert.ok(!/never log|secret-fixture|example.test|signature/.test(JSON.stringify(f.logs)));
});
test('Quá hạn 8 giây, lượt kế tiếp được phục vụ sau một giây và không dùng 60 giây cũ',async t=>{
 const f=await setup(t,(i,f)=>{if(i===1){f.clock+=8000;throw new DOMException('timeout','TimeoutError')}return success(i)});
 assert.ok((await crowd(f)).every(x=>x===null));
 assert.equal(f.calls.length,1);f.clock+=999;assert.equal(await attempt(f.get()),null);
 f.clock+=1;assert.equal(await f.get(),issued(2));assert.equal(f.peak,1);
 assert.ok(f.logs.some(x=>x.reason==='timeout'&&x.durationMs===8000));
});
for(const ms of [60000,300000])test('Lỗi dài '+ms+' ms không nhân số lần xin theo số lớp',async t=>{
 let healthy=false;
 const f=await setup(t,i=>healthy?success(i):fault());
 const start=f.clock;
 while(f.clock-start<ms){await crowd(f,20);f.clock+=250;}
 assert.equal(f.peak,1);assert.ok(f.calls.length<=(ms===60000?7:11));
 assert.deepEqual(f.calls.slice(0,6).map(x=>x-start),[0,1000,3000,7000,15000,30000]);
 healthy=true;f.clock+=61000;assert.ok(await f.get());
});
test('Làm mới sớm không chặn thao tác, không kéo dài hạn hoặc dùng lại sau 401',async t=>{
 let release,begin;
 const running=new Promise(r=>{begin=r});
 const f=await setup(t,async i=>{if(i===2){begin();await new Promise(r=>{release=r});return fault()}return success(i)});
 assert.equal(await f.get(),issued(1));f.clock+=255000;
 assert.equal(await f.get(),issued(1));await running;
 assert.ok((await crowd(f)).every(x=>x===issued(1)));assert.equal(f.calls.length,2);
 f.reader.invalidate(issued(1));
 const joined=attempt(f.get());release();assert.equal(await joined,null);
 f.clock+=2000;assert.equal(await f.get(),issued(3));
 f.reader.invalidate(issued(1));assert.equal(await f.get(),issued(3));
 assert.equal(f.peak,1);
});
test('Hạn tính từ lúc xin, từ chối token hết hạn hoặc thiếu hạn, nhận biết việc tắt làm mới sớm',async t=>{
 const f=await setup(t,(i,f)=>{f.clock+=500;return success(i)}, {earlyRefresh:false});
 assert.equal(await f.get(),issued(1));f.clock+=269499;assert.equal(await f.get(),issued(1));f.clock++;assert.equal(await f.get(),issued(2));
 for(const seconds of [0,-1,null,0.1]){
  const failed=await setup(t,(i,f)=>{f.clock+=500;return success(i,seconds)});
  assert.equal(await attempt(failed.get()),null);
 }
});
test('Tôn trọng Retry-After, 401, 403 và lỗi cấu hình, phục hồi sau hạn',async t=>{
 for(const [code,s] of [[429,77],[401,60],[403,60],[400,60]]){
  const f=await setup(t,i=>i===1?fault(code,{'retry-after':String(s)}):success(i));
  assert.equal(await attempt(f.get()),null);f.clock+=s*1000-1;
  assert.ok((await crowd(f)).every(x=>!x));assert.equal(f.calls.length,1);f.clock++;
  assert.equal(await f.get(),issued(2));
 }
 const g=await setup(t,(i,f)=>i===1?fault(429,{'retry-after':new Date(f.clock+79000).toUTCString()}):success(i));
 assert.equal(await attempt(g.get()),null);g.clock+=78000;assert.equal(await attempt(g.get()),null);g.clock+=1000;
 assert.equal(await g.get(),issued(2));
});
test('DNS, TLS, kết nối, cấu trúc, JSON được phân loại mà không lộ nội dung lỗi',async t=>{
 for(const [code,reason] of [['ENOTFOUND','dns'],['EAI_AGAIN','dns'],['ECONNRESET','connection'],
  ['CERT_HAS_EXPIRED','tls'],['UND_ERR_CONNECT_TIMEOUT','timeout'],['badjson','invalid_json'],['payload','invalid_token_response']]){
  const f=await setup(t,()=>{if(code==='badjson')return new Response('secret-fixture');if(code==='payload')return Response.json({});
    throw new TypeError('secret-fixture',{cause:{code}})});
  assert.equal(await attempt(f.get({background:true})),null);
  assert.ok(f.logs.some(r=>r.reason===reason),code);assert.equal(f.calls.length,1);
  assert.ok(!JSON.stringify(f.logs).includes('secret-fixture'));
 }
});
test('Lớp, danh mục và lịch chia sẻ lần xin. Nguồn từ chối hai lần phải bỏ token cuối cùng',async t=>{
 const f=await setup(t,i=>success(i));
 const info=[];
 const logger={info:line=>info.push(JSON.parse(line))};
 const fetchImpl=async url=>url.endsWith('class-sessions')?Response.json([]):
   Response.json({id:22,course_id:4,name:'Mẫu',status:'on_going',started_at:'2026-10-09'});
 const reader=createLearningPortalClassReader({auth:f.reader,fetchImpl,logger});
 const schedule=createPortalAssignmentScheduleReader({tokenReader:f.reader,fetchImpl});
 const timing={};
 await Promise.all([reader.detail('22'),schedule('33',{sourceTiming:timing}),schedule('44')]);
 assert.equal(f.calls.length,1);assert.ok(timing.tokenTrace);assert.equal(timing.tokenTrace,info[0].tokenTrace);
 const roster=createPortalClassRosterReader({tokenReader:f.reader,fetchImpl:async()=>fault(401)});
 await assert.rejects(roster('22'));assert.equal(f.calls.length,2);
 assert.equal(await f.get(),issued(3));
});
test('Phản hồi 401 đến muộn không xóa mã mới và không nhận lại mã cũ trong thời hạn',async t=>{
 const f=await setup(t,i=>success(i===3?1:i));
 const first=await f.get();
 f.clock+=250001;
 assert.equal(await f.get(),first);
 while(!f.logs.some(r=>r.status==='ok'&&r.background))await new Promise(resolve=>setImmediate(resolve));
 f.reader.invalidate(first);
 const next=await f.get();
 assert.equal(next,issued(2));f.reader.invalidate(next);
 assert.equal(await attempt(f.get()),null);
 assert.equal(f.calls.length,3);
});
test('Chính sách dự phòng vẫn đợi đủ khi Portal yêu cầu trên một phút',async t=>{
 const f=await setup(t,i=>i===1?fault(429,{'Retry-After':'121'}):success(i),{recovery:false});
 assert.equal(await attempt(f.get()),null);
 f.clock+=120999;assert.equal(await attempt(f.get()),null);
 f.clock++;assert.equal(await f.get(),issued(2));assert.equal(f.calls.length,2);
});
test('Công tắc quay về quy tắc cũ giữ đúng 60 giây',async t=>{
 const f=await setup(t,i=>i===1?fault():success(i),{recovery:false});
 assert.equal(await attempt(f.get()),null);f.clock+=59999;assert.equal(await attempt(f.get()),null);
 f.clock++;assert.equal(await f.get(),issued(2));
});
