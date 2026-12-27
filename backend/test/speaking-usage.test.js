import test from 'node:test';
import assert from 'node:assert/strict';
import {observeSpeakingUsage,withSpeakingWorkerProviderMetrics,speakingProviderCall} from '../src/speaking-provider-journal.js';
test('worker counts reported totals by claim and branch only',async t=>{
 const rows=[];
 t.mock.method(console,'info',line=>rows.push(JSON.parse(line)));
 const run=(id,branch,totals)=>withSpeakingWorkerProviderMetrics('check_main',{job_id:'00000000-0000-0000-0000-00000000000'+id,attempts:1},async()=>{
  for(const n of totals){
   const body={usageMetadata:{totalTokenCount:n},text:'PRIVATE'};
   const r=await speakingProviderCall(branch==='analysis'?'doctor_ai':'check_ai',async()=>({status:200,json:async()=>body}),{branch})();
   const data=await r.json();
   observeSpeakingUsage(branch,data);
   assert.equal(data,body);
  }
  observeSpeakingUsage(branch,{get usageMetadata(){throw Error('PRIVATE')}});
 });
 await Promise.all([run('1','evidence',[11,0,7,null,-1,'7',1.2,2**53]),run('2','analysis',[8]),run('3','completion',[0])]);
 assert.equal(rows.length,3);
 const get=id=>rows.find(r=>r.jobId.endsWith(id)).branches;
 assert.deepEqual(get('1').evidence.usage,{reported:3,totalTokens:18});
 assert.equal(get('1').evidence.started,8);
 assert.equal(get('1').analysis.usage,undefined);
 assert.deepEqual(get('2').analysis.usage,{reported:1,totalTokens:8});
 assert.deepEqual(get('3').completion.usage,{reported:1,totalTokens:0});
 assert.ok(!JSON.stringify(rows).includes('PRIVATE'));
});
test('a total must fit safely and cannot exceed the number of replies',async t=>{
 const rows=[];
 t.mock.method(console,'info',line=>rows.push(JSON.parse(line)));
 const job={job_id:'00000000-0000-0000-0000-000000000004',attempts:1};
 const report=n=>observeSpeakingUsage('evidence',{usageMetadata:{totalTokenCount:n}});
 await withSpeakingWorkerProviderMetrics('check_main',job,async()=>{
  const call=speakingProviderCall('check_ai',async()=>({status:200}));
  await call();
  report(2);
  report(5);
  await call();
  report(Number.MAX_SAFE_INTEGER);
 });
 assert.deepEqual(rows[0].branches.evidence.usage,{reported:1,totalTokens:2});
});
