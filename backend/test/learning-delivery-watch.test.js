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
