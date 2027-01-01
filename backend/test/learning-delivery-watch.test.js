import test from 'node:test';
import assert from 'node:assert/strict';
import {createDeliveryWatch} from '../src/learning-delivery-watch.js';
const start=Date.parse('2026-12-31T12:00:00Z');
test('IC2419 and a second class recover independently, two reads do not publish',async()=>{
  let now=start-6*3600000,fail=true,calls=0;
  const events=[];
  const watch=createDeliveryWatch({clock:()=>now,emit:e=>events.push(e),
    list:async()=>[{class_id:'1417'},{class_id:'42'}],
    inspect:async()=>({authorized:true,checkedAt:'2026-12-29T21:30:00Z',
      sessions:[{erpSessionId:'6',startsAt:'2026-12-31 19:00:00',proposalEligible:true}]}),
    verify:async id=>{calls++;if(id==='42'&&fail)throw Error();return 15;}});
  await Promise.all([watch.run(),watch.run()]);
  assert.deepEqual(events.map(e=>e.status),['ready','blocked']);
  assert.equal(events[0].reason,'expires_before_class');
  for(const minutes of [5,15,30]){
    now+=minutes*60000-1;
    const previous=calls;
    await watch.run();assert.equal(calls,previous);
    now++;await watch.run();assert.equal(calls,previous+1);
  }
  fail=false;now=start-2*3600000;await watch.run();
  assert.equal(events.at(-1).status,'recovered');
  now=start-1800000;await watch.run();assert.equal(events.at(-1).stage,'final');
  watch.close();const done=calls;await watch.run();assert.equal(calls,done);
});

import {backgroundSchedules} from '../src/learning-delivery-watch.js';
test('Background schedule reads expire at checkpoints, isolate failures and retry without stale fallback',async()=>{
  let now=start-360*60000-1,count=0;
  const read=backgroundSchedules(async id=>{
    count++;
    if(id==='2')throw Error('DOWN');
    return {sessions:[{startsAt:'2026-12-31 19:00:00'}]};
  },()=>now);
  await read('1');await read('1');assert.equal(count,1);
  now++;await read('1');assert.equal(count,2);
  await assert.rejects(()=>read('2'),/DOWN/);
  await assert.rejects(()=>read('2'),/DOWN/);
  now+=5*60000-1;await read('1');assert.equal(count,4);
  now++;await read('1');assert.equal(count,5);
});

test('Stop duplicate reads, check rights, revoked bookings, moved lessons, thresholds and safe errors',async()=>{
 let now=start-24*3600000-1,checks=0,authorized=false,booked=false,eligible=true;
 let time='2026-12-31 19:00:00',liveAt,count=0,error;
 const signals=[],slot=()=>({erpSessionId:'9',erpSessionNumber:6,proposalEligible:eligible,startsAt:time,booked});
 const w=createDeliveryWatch({clock:()=>now,emit:e=>signals.push(e),list:async()=>[{class_id:'7',class_name:'TEST'}],
 inspect:async()=>({authorized,liveAt,sessions:[slot()]}),verify:async()=>{checks++;if(error)throw error;return count;}});
 const read=async()=>{await w.run();return signals.at(-1);};
 assert.equal(await read(),undefined);
 now++;
 assert.deepEqual(await read(),{classId:'7',className:'TEST',sessionId:'9',sessionNumber:6,startsAt:time,stage:null,reason:'unverified',
   sourceCheckedAt:undefined,liveCheckedAt:undefined,code:'TEACHER_ACCESS_UNVERIFIED',attempt:1,status:'blocked',nextCheckAt:new Date(now+300000).toISOString()});
 assert.equal(checks,0);
 authorized=true;eligible=false;now+=300000;
 assert.equal((await read()).code,'SCHEDULE_REVIEW');
 assert.equal(checks,0);
 eligible=true;now+=900000;
 assert.equal((await read()).code,'EMPTY_ROSTER');
 now+=1800000;count=1.3;
 assert.equal((await read()).nextCheckAt,null);
 assert.equal(checks,2);
 now+=1000;await read();assert.equal(checks,2);
 count=1;liveAt=new Date(now).toISOString();
 assert.equal((await read()).status,'recovered');
 assert.equal(checks,3);
 await read();assert.equal(checks,3);
 booked=true;assert.equal((await read()).status,'assigned');
 const seen=signals.length;await read();assert.equal(signals.length,seen);
 booked=false;assert.equal((await read()).status,'ready');
 assert.equal(checks,4);
 time='2026-12-31 18:55:00';error={code:'invalid_private_data'};
 assert.equal((await read()).code,'ROSTER_UNAVAILABLE');
 now+=300000;error={code:'READ_FAILED'};
 assert.equal((await read()).code,'READ_FAILED');
 now+=900000;error=undefined;count=0;
 assert.equal((await read()).code,'EMPTY_ROSTER');
 now=start;await read();assert.equal(checks,7);
});
test('Directory and class failure recover independently and never publish',async()=>{
 let now=start,classes=[],broken=true;
 const signals=[];
 const w=createDeliveryWatch({clock:()=>now,emit:e=>signals.push(e),list:async()=>classes,
 inspect:async()=>{if(broken)throw Error();return {sessions:[]};}});
 await w.run();assert.equal(signals[0].code,'DIRECTORY_UNAVAILABLE');
 classes=[{class_id:'1'}];await w.run();
 assert.equal(signals[1].status,'recovered');
 assert.equal(signals[2].code,'CLASS_OR_SCHEDULE_UNAVAILABLE');
 broken=false;now+=299999;await w.run();assert.equal(signals.length,3);
 now++;await w.run();assert.equal(signals[3].status,'recovered');
});
test('Do not accept invalid schedule times or stale background schedules',async()=>{
 let now=start-12*3600000,calls=0;
 const r=backgroundSchedules(async id=>{calls++;return {sessions:[{startsAt:id==='1'?'2026-12-31 19:00:00':'invalid'}]};},()=>now);
 await assert.rejects(()=>r('2'),/SCHEDULE_UNAVAILABLE/);
 await r('1');now+=899999;await r('1');assert.equal(calls,2);
 now++;await r('1');assert.equal(calls,3);
});
test('Lost Portal schedule or directory at T30 alerts on the known slot only, recovery reads live again',async()=>{
 for(const cause of ['list','inspect']){
  let now=start-6*3600000,down=false,calls=0;
  const events=[];
  const watch=createDeliveryWatch({clock:()=>now,emit:e=>events.push(e),
    list:async()=>{if(down&&cause==='list')throw Error();return [{class_id:'5',class_name:'TEST'}];},
    inspect:async()=>{if(down)throw Error();return {authorized:true,sessions:[{erpSessionId:'12',erpSessionNumber:6,proposalEligible:true,startsAt:'2026-12-31 19:00:00'}]};},
    verify:async()=>++calls});
  await watch.run();assert.equal(events[0].count,1);
  down=true;now=start-1800001;await watch.run();assert.equal(events.filter(e=>e.sessionId).length,1);
  now++;await watch.run();await watch.run();
  const slots=events.filter(e=>e.sessionId);
  assert.equal(slots.length,2);assert.equal(slots[1].stage,'final');assert.equal(slots[1].code,'CLASS_OR_SCHEDULE_UNAVAILABLE');
  assert.equal(calls,1);
  down=false;now+=300000;await watch.run();assert.equal(events.at(-1).status,'recovered');assert.equal(calls,2);
 }
});
