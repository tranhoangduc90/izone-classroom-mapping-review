import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import express from 'express';
import {measureDraftDisplay,parseEvent} from '../ops/progress-log-draft-display-report.mjs';
import {draftDisplayReadTiming,registerDraftDisplayTimings} from '../src/learning-draft-display-timings.js';

test('draft timing uses exact revision and preserves uncertainty, discarded samples and replay classifications',()=>{
  const assignmentId=randomUUID();
  const same={assignmentId,schemaVersion:1};
  const sinceMs=Date.parse('2026-12-01T07:00:00Z');
  const untilMs=sinceMs+60_000;
  const ackAt=sinceMs+6_000;
  const ack=(revision,at=ackAt)=>({...same,type:'progress_log_draft_ack',status:200,analyticsRevision:revision,serverOccurredAt:new Date(at).toISOString()});
  const read=(readId,screen,revision)=>({...same,type:'progress_log_draft_display_read',readId,screen,revision,responseAtMs:ackAt+1});
  const sample=(readId,outcome,lower,upper)=>({...same,type:'progress_log_draft_display_sample',readId,outcome,
    visibleFromMs:ackAt+lower,visibleByMs:ackAt+upper,receivedAtMs:ackAt+8_000});
  const events=[ack('1',sinceMs),ack('2'),ack('3'),ack('4'),ack('4',ackAt+1),ack(undefined),
    read('a','overview','2'),read('b','overview','3'),read('c','question','3'),read('d','question','4'),read('e','question','2'),read('f','overview','1'),
    sample('a','rendered',700,805),sample('a','rendered',700,805),sample('b','rendered',1980,2050),
    sample('c','manual',850,910),sample('d','rendered',600,701),sample('e','rendered',-10,-2),sample('f','rendered',200,300)];
  const otherAssignment=randomUUID();
  events.push(...[ack('2'),read('a','overview','2'),sample('a','rendered',700,4000)]
    .map(event=>({...event,assignmentId:otherAssignment})));
  const result=measureDraftDisplay(events,{assignmentId,sinceMs,untilMs});
  assert.equal(result.distinctDraftAcks,2);
  assert.equal(result.ambiguousAcks,1);
  assert.equal(result.surfaces.overview.pairedSamples,2);
  assert.equal(result.surfaces.overview.withinTwoSeconds,1);
  assert.equal(result.surfaces.overview.uncertain,1);
  assert.equal(result.surfaces.overview.renderedWithoutMatchingAck,1);
  assert.deepEqual(result.surfaces.overview.upperBoundMs,{p50:805,p95:2050,max:2050});
  assert.equal(result.surfaces.question.counts.manual,1);
  assert.equal(result.surfaces.question.alreadyVisible,1);
  assert.equal(result.surfaces.question.renderedWithoutMatchingAck,1);
  assert.deepEqual(parseEvent('timestamp '+JSON.stringify(events[1])),events[1]);
  assert.equal(parseEvent('truncated log {'),null);
});

test('lỗi ghi log không chặn phản hồi đọc thống kê nháp',()=>{
  const assignmentId=randomUUID();
  const requestAtMs=Date.now()-1;
  const result=draftDisplayReadTiming({info(){throw new Error('Fixture logger unavailable');}},
    {assignmentId,screen:'question',revision:'14',requestAtMs});
  assert.equal(result.revision,'14');
  assert.equal(result.requestAtMs,requestAtMs);
  assert.ok(result.responseAtMs>=requestAtMs);
  assert.match(result.readId,/^[\da-f-]{36}$/u);
});

test('only authorized teacher assignments in the enabled cohort can record bounded timing metadata',async()=>{
  const assignmentId=randomUUID();
  const disabledAssignmentId=randomUUID();
  const log=[];
  const teacher={email:'teacher@example.test',canAccessAllClasses:false};
  const logger={info:value=>log.push(JSON.parse(value))};
  const app=express();
  app.use(express.json());
  const router=express.Router();
  registerDraftDisplayTimings({router,logger,displayTimingClassIds:['1294'],
    pool:{query:async(_statement,[id])=>({rows:[{class_id:id===assignmentId?'1294':'1300'}]})},
    authenticate:(req,res,next)=>{
      if(!req.get('authorization'))return res.sendStatus(401);
      req.reviewer=teacher;
      return next();
    },assignmentRead:async actor=>actor});
  app.use(router);
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/teacher/draft-display-timings';
  const headers={'Content-Type':'application/json',authorization:'test-only'};
  const read=draftDisplayReadTiming(logger,{assignmentId,revision:'22',screen:'overview',requestAtMs:Date.now()-10});
  const now=Date.now();
  const sample={readId:read.readId,visibleFromMs:now-50,visibleByMs:now,outcome:'rendered'};
  const send=(body,requestHeaders=headers)=>fetch(url,{method:'POST',headers:requestHeaders,body:JSON.stringify(body)});
  try{
    assert.equal((await send({assignmentId,samples:[sample]},{'Content-Type':'application/json'})).status,401);
    assert.equal((await send({assignmentId:disabledAssignmentId,samples:[sample]})).status,404);
    assert.equal((await send({assignmentId,samples:[{...sample,answer:'private'}]})).status,400);
    assert.equal((await send({assignmentId,samples:Array(13).fill(sample)})).status,400);
    assert.equal((await send({assignmentId,samples:[sample,{...sample,visibleFromMs:now-100000}]})).status,204);
    assert.equal(log.length,2);
    assert.equal(log[0].revision,'22');
    assert.deepEqual(Object.keys(log[1]).sort(),['assignmentId','outcome','readId','receivedAtMs','schemaVersion','type','visibleByMs','visibleFromMs']);
    assert.ok(!JSON.stringify(log).includes(teacher.email));
  }finally{
    await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }
});
