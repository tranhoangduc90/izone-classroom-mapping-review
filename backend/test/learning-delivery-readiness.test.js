import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryReadiness,makeupWindow,verifiedSessionMembers,portalStart} from '../src/learning-delivery-readiness.js';
const startsAt='2026-12-31 19:00:00',start=Date.parse('2026-12-31T12:00:00Z'),hour=3600000;
const checkedAt='2026-12-29T21:30:00Z';
const inspect=(now,checked=checkedAt)=>deliveryReadiness({now,startsAt,checkedAt:checked});
test('IC2419 predicts the 16:30 expiry at 13:00, before the 19:00 lesson',()=>{
  assert.equal(portalStart(startsAt),start);
  assert.equal(inspect(start-6*hour).reason,'expires_before_class');
  for(const [hours,before,due] of [[6,null,'initial'],[2,'initial','recover'],[0.5,'recover','final']]){
    const now=start-hours*hour;
    assert.equal(inspect(now-1).stage,before);
    assert.equal(inspect(now).stage,due);
    assert.equal(inspect(now+1).stage,due);
  }
  assert.equal(inspect(start+1),null);
  assert.equal(inspect(start,'2026-12-31T12:00:01Z').reason,'unverified');
  assert.equal(inspect(start,'2026-12-31T12:00:00').reason,'unverified');
  for(const [hours,before,after] of [[24,null,'aging'],[36,'expires_before_class','expired']]){
    const now=start-hour,base=now-hours*hour;
    for(const offset of [-1,0,1])assert.equal(inspect(now,new Date(base-offset).toISOString()).reason,offset>0?after:before);
  }
});
test('24h from actual delivery even at the end of the 72h window',()=>{
  assert.equal(makeupWindow(startsAt,start-1),null);
  assert.equal(makeupWindow(startsAt,start).closesAt,'2027-01-01T12:00:00.000Z');
  assert.equal(makeupWindow(startsAt,start+72*hour-1).closesAt,'2027-01-04T11:59:59.999Z');
  for(const delta of [0,1])assert.equal(makeupWindow(startsAt,start+72*hour+delta),null);
  assert.equal(makeupWindow('2026-02-30 19:00:00',start),null);
});
test('same size substitution, duplicate, cancelled, wrong class and missing rows all fail closed',()=>{
  const data=[1,2].map(student_id=>({student_id,class_session_id:6,course_class_id:42}));
  const session={course_class_id:42,class_session_id:6,status:1};
  const check=(rows,ids=['1','2'],sessions=[session])=>verifiedSessionMembers({data:rows,meta:{class_sessions:sessions}},'42','6',ids);
  assert.equal(check(data),true);
  for(const args of [[data,['1','3']],[data,['1','1']],[[...data,data[0]]],[data.slice(1)],
    [data,undefined,[{...session,status:4}]],[data,undefined,[session,session]],[[data[0],{...data[1],course_class_id:45}]]])
    assert.throws(()=>check(...args),{code:'MAKEUP_ROSTER_UNVERIFIED'});
});

import {retryIntervals} from '../src/learning-delivery-readiness.js';
test('strict local schedules and absolute instants',()=>{
  assert.deepEqual(retryIntervals,[300000,900000,1800000]);
  for(const bad of [' '+startsAt,startsAt+' ','2026-02-29 19:00:00','2026-02-28 25:00:00',null])
    assert.ok(Number.isNaN(portalStart(bad)));
  const now=start-8*hour;
  assert.equal(inspect(now,new Date(now).toISOString()).reason,null);
  assert.equal(inspect(now,new Date(now).toISOString()).check,false);
  assert.equal(inspect(now,'2026-12-31T11:00:00+07:00').reason,null);
  assert.equal(inspect(now,'2026-12-31T04:00:00Z ').reason,'unverified');
  assert.equal(inspect(start,'2026-12-31T12:00:00Z').check,true);
  assert.equal(inspect(now).check,true);
  assert.equal(inspect(now,new Date(start-36*hour).toISOString()).expiresBeforeClass,true);
});
test('every scope and session must agree and be uniquely identified',()=>{
  const cell={class_session_id:'65',student_id:123,course_class_id:'45'};
  const s={id:65,course_class_id:45,status:'1'};
  const base={course_class_id:45,meta:{course_class_id:45,class_sessions:[s]},data:[cell]};
  const check=(p,ids=['123'])=>verifiedSessionMembers(p,'45','65',ids);
  const error={code:'MAKEUP_ROSTER_UNVERIFIED',message:'MAKEUP_ROSTER_UNVERIFIED'};
  assert.equal(check(base),true);
  assert.equal(check({...base,data:[{...cell,class_session_id:55},cell]}),true);
  assert.throws(()=>check(base,[]),error);
  for(const payload of [null,{}, {data:[cell]}, {...base,data:{}}, {...base,meta:{}},
    {...base,course_class_id:3},{...base,meta:{...base.meta,course_class_id:7}},
    {...base,meta:{class_sessions:[{...s,id:22}]}},{...base,meta:{class_sessions:[{...s,course_class_id:12}]}},
    {...base,meta:{class_sessions:[{...s,status:''}]}},{...base,data:[{...cell,class_session_id:99}]},
    ...['a1','1a','000','1234567890123456789'].map(student_id=>({...base,data:[cell,{...cell,student_id}]}))])
    assert.throws(()=>check(payload),error);
});
test('Non-text timestamps and trailing content never count as verified',()=>{
  const now=start-8*hour;
  for(const bad of [['2026-12-31T04:00:00Z'],'2026-12-31 04:00:00Z '])
    assert.equal(inspect(now,bad).reason,'unverified');
});
test('Ignore empty or unrelated cells, but require an identified cell in the scoped session',()=>{
  const meta={class_sessions:[{id:65,course_class_id:45,status:1}]};
  const row={class_session_id:65,student_id:123};
  const check=data=>verifiedSessionMembers({meta,data},'45','65',['123']);
  assert.equal(check([null,row]),true);
  assert.throws(()=>check([null]),{code:'MAKEUP_ROSTER_UNVERIFIED'});
});

test('Only zero cells in an exactly matched session can proceed to ERP verification',()=>{
  const slot={class_session_id:65,course_class_id:45,status:0,session_start_datetime:'2026-12-31T19:00:00'};
  const check=(data,changes={})=>verifiedSessionMembers({meta:{class_sessions:[{...slot,...changes}]},data},'45','65',['123'],startsAt);
  const cell={class_session_id:65,student_id:123};
  assert.equal(check([]),'no_cells');
  assert.equal(check([cell]),true);
  assert.equal(check([cell],{session_start_datetime:startsAt}),true);
  assert.equal(check([{...cell,class_session_id:66}]),'no_cells');
  const bad={code:'MAKEUP_ROSTER_UNVERIFIED'};
  for(const session_start_datetime of [undefined,null,'','2026-12-31T19:00:01','2026-12-31T19:00:00Z'])
    assert.throws(()=>check([],{session_start_datetime}),bad);
  for(const class_session_id of [null,undefined,0,-1,'','00','1x','x1','1234567890123456789'])
    assert.throws(()=>check([{class_session_id}]),bad);
  assert.throws(()=>check([{...cell,student_id:124}]),bad);
  assert.throws(()=>check([null]),bad);
});
test('Original session accepts short and long numeric ids without coercion',()=>{
 for(const id of ['1','123456789012345678']){
  assert.equal(verifiedSessionMembers({meta:{class_sessions:[{id,course_class_id:5,status:0,session_start_datetime:startsAt}]},
   data:[{class_session_id:id,student_id:4}]},'5',id,['4'],startsAt),true);
 }
});
test('Portal time must round-trip exactly even with parseable extra text',()=>{
  for(const text of [' '+startsAt,startsAt+'.000',startsAt+'Z'])
    assert.ok(Number.isNaN(portalStart(text)));
});
