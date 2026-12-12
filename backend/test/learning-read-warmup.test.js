import test from 'node:test';
import assert from 'node:assert/strict';
import {createPortalClassRosterReader} from '../src/learning-portal-class-roster.js';
import {createLearningClassPolicy} from '../src/learning-class-policy.js';
import {createScheduleMonitor} from '../src/learning-schedule-reconciliation.js';
import {createPortalAssignmentScheduleReader} from '../src/learning-portal-assignment-schedule.js';
import {createScheduleWarmup,watchUpcomingAssignments} from '../src/learning-read-warmup.js';

const flush=()=>new Promise(resolve=>setImmediate(resolve));
function clock(){
  let stamp=Date.parse('2026-12-12T10:00:00Z');
  const later=new Map(),ticks=new Set();
  return {now:()=>stamp,date:()=>new Date(stamp),
    timers:{
      setTimeout(fn,ms){later.set(fn,stamp+ms);return fn;},
      clearTimeout(fn){later.delete(fn);},
      setInterval(fn){ticks.add(fn);return fn;},
      clearInterval(fn){ticks.delete(fn);}
    },
    async advance(ms){
      stamp+=ms;
      for(const [fn,at] of [...later])if(at<=stamp){later.delete(fn);fn();}
      for(const fn of ticks)fn();
      await flush();
    }
  };
}
const query=async actor=>({classes:[{class_id:'10',can_manage:true}],assignments:[],ids:actor.readClassIds});
const rows=[{class_id:'10',class_status:'on_going',class_started_at:'2026-10-01',course_id:'4'}];

test('entry uses only granted classes, refresh never extends an incomplete catalog',async()=>{
  const time=clock(),calls=[];
  let fail=false;
  const policy=createLearningClassPolicy({now:time.date,timers:time.timers,directoryWarming:true,
    async directoryReader({background}){calls.push(background);if(fail)throw Error('incomplete');return rows;}});
  const plain=await policy.options({},query,{entry:true});
  assert.deepEqual(plain.ids,[]);assert.deepEqual(plain.assignmentClasses,[]);
  assert.equal(plain.assignmentClassStatus,'deferred');
  const viewer={canReadCourse56:true};
  assert.deepEqual((await policy.options(viewer,query,{entry:true})).ids,['10']);
  assert.deepEqual(calls,[true]);
  fail=true;
  await time.advance(44999);assert.equal(calls.length,1);
  await time.advance(5001);assert.equal(calls.length,2);
  assert.equal((await policy.options(viewer,query)).assignmentClassStatus,'ready');
  await time.advance(10001);
  await assert.rejects(policy.options(viewer,query,{entry:true}),{code:'CLASS_STATUS_UNAVAILABLE'});
  // The last authorized hit requested another background refresh at +5s. Its failure is shared.
  assert.deepEqual(calls,[true,true,true]);
  fail=false;
  await time.advance(6000);
  const restored=await Promise.all([policy.options(viewer,query),policy.options(viewer,query)]);
  for(const result of restored)assert.deepEqual(result.ids,['10']);
  assert.deepEqual(calls,[true,true,true,false]);
  const n=calls.length;
  await time.advance(75000);
  assert.equal(calls.length,n);
  policy.close();
});

test('a speculative read cannot replace a required fresh check or a still valid schedule on failure',async()=>{
  const time=clock(),calls=[];
  let waiting,fail=false;
  const monitor=createScheduleMonitor(async(id,{background})=>{
    calls.push(background);
    if(fail)throw Error('no connection');
    if(background)await new Promise(resolve=>{waiting=resolve;});
    return {classId:id,sessions:[{n:calls.length}]};
  },{now:time.now,timers:time.timers,cacheMs:30000,displayCacheMs:30000,cacheFromStart:true,refreshAhead:true});
  await Promise.all([monitor('12'),monitor('12')]);assert.deepEqual(calls,[false]);
  await time.advance(20000);assert.deepEqual(calls,[false,true]);
  const force=monitor('12',{fresh:true});await flush();assert.equal(calls.length,2);
  waiting();
  assert.equal((await force).sessions[0].n,3);
  fail=true;await time.advance(21000);
  assert.equal((await monitor('12')).sessions[0].n,3);
  await time.advance(10000);
  await assert.rejects(monitor('12'));
  const before=calls.length;
  await assert.rejects(monitor('12'));assert.equal(calls.length,before);
  fail=false;await time.advance(5500);
  if(waiting)waiting();
  assert.ok((await monitor('12')).sessions[0].n>3);
  monitor.close();
});

test('two simultaneous warmups maximum, stop when idle, cap and restrict to scoped IDs',async()=>{
  const time=clock(),called=[],release=[];
  const monitor=createScheduleWarmup({now:time.now,timers:time.timers,limit:4,allowed:id=>id!=='10',
    refresh:id=>{called.push(id);return new Promise(resolve=>release.push(resolve));}});
  for(const id of ['10','-2','15','20','25','30','35'])monitor.touch(id,undefined,{upcoming:true});
  await time.advance(2100);
  assert.deepEqual(called,['15','20']);
  await time.advance(2100);assert.equal(called.length,2);
  release.forEach(fn=>fn());await flush();await time.advance(500);
  assert.deepEqual(called,['15','20','25','30']);
  release.forEach(fn=>fn());await flush();await time.advance(75000);
  assert.equal(called.length,4);monitor.close();
});

test('the pinned list is a warmup hint only and stops with the router',async()=>{
  const time=clock(),seen=[];
  const watcher=watchUpcomingAssignments({timers:time.timers,
    pool:{async query(sql){assert.match(sql,/LIMIT 12/);return {rows:[{class_id:'11'}]};}},
    monitor:{warm:id=>seen.push(id)},warmDirectory:()=>seen.push('directory')});
  await flush();assert.deepEqual(seen,['11','directory']);
  watcher.close();await time.advance(61000);assert.equal(seen.length,2);
});

test('a schedule 429 backs off across classes, including forced reads, until retry-after',async()=>{
  const time=clock();
  let n=0;
  const read=createPortalAssignmentScheduleReader({now:time.now,tokenReader:{get:async()=>'test'},
    fetchImpl:async()=>++n===1?new Response('',{status:429,headers:{'Retry-After':'15'}}):Response.json({data:[]})});
  const sent={},deferred={};
  await assert.rejects(read('12',{sourceTiming:sent}),{httpStatus:429});
  await time.advance(14999);
  await assert.rejects(read('14',{sourceTiming:deferred}),{httpStatus:429});
  assert.equal(sent.upstreamGets,1);assert.equal(sent.httpStatus,429);
  assert.equal(deferred.upstreamGets,0);
  assert.equal(n,1);
  await time.advance(1);assert.equal((await read('14')).sessions.length,0);assert.equal(n,2);
});

test('roster telemetry counts upstream GETs across reauthorization without identifying learners',async()=>{
  const events=[],codes=[401,200,429],record=line=>events.push(JSON.parse(line));
  const list=createPortalClassRosterReader({
    fetchImpl:async()=>Response.json({meta:{
      class_sessions:[{course_class_id:2139}],
      class_registrations:[{student_id:50001,full_name:'Not in log',status:'on_going'}]
    }},{status:codes.shift()}),
    tokenReader:{get:async()=>'secret-fixture',invalidate(){}},logger:{info:record,warn:record}
  });
  const [a,b]=await Promise.all([list('2139',{background:true}),list('2139')]);
  assert.equal(a,b);assert.equal(a,await list('2139'));
  await assert.rejects(list('2139',{fresh:true}),{code:'PORTAL_ROSTER_UNAVAILABLE'});
  assert.equal(a,await list('2139'));
  assert.deepEqual(events.map(row=>[row.background,row.upstreamGets,row.httpStatus,row.status]),
    [[true,2,200,'verified'],[false,1,429,'unavailable']]);
  assert.ok(events.every(e=>Number.isFinite(Date.parse(e.serverOccurredAt))));
  assert.doesNotMatch(JSON.stringify(events),/50001|Not in log|secret-fixture/);
});
