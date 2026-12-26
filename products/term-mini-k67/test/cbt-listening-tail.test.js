import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {commitCbtListeningClock, listeningOperation} from '../src/cbt-listening-clock.js';

function fixture(storage, left, priorCount = 0) {
  const startedAt=Date.parse('2026-01-01T00:00:00.000Z');
  const session={id:randomUUID(),generation:1};
  const fromMs=10000-left;
  const interruptionId=randomUUID();
  const state={session,journey:{activated_at:new Date(startedAt),sections:{}},now:new Date(startedAt+15000)};
  const row={duration_ms:10000,revision:1,started_at_ms:startedAt,snapshot:{
    phase:'paused',resumeCount:priorCount,interruptionId,recoverable:true,positionMs:fromMs,
    observedAt:new Date(startedAt+fromMs).toISOString()}};
  const operation={operationId:randomUUID(),playerId:randomUUID(),expectedRevision:1,phase:'running',
    positionMs:10000,resumeCount:priorCount+1,interruptionId,recoverable:null,startedAt,
    observedAt:new Date(startedAt+11000).toISOString(),
    tailPlayback:{fromMs,throughMs:10000,rate:1,covered:true,nativeEnd:true}};
  const receipts=new Map();
  let writes=0,replays=0;
  const db={async query(sql,args){
    if(sql.startsWith('SELECT duration_ms'))return {rows:[row]};
    if(sql.startsWith('SELECT session_id'))return {rows:receipts.has(args[0])?[receipts.get(args[0])]:[]};
    if(sql.startsWith('UPDATE ')){writes++;row.revision=args[1];row.snapshot=JSON.parse(args[3]);return {rows:[]};}
    if(sql.startsWith('INSERT INTO ')){
      receipts.set(args[0],{session_id:args[1],request_sha256:args[2],receipt:JSON.parse(args[3])});
      return {rows:[]};
    }
    throw Error('Unexpected statement');
  }};
  return {operation,stats:()=>[writes,replays,receipts.size],async run(change={}){
    return commitCbtListeningClock(db,{state,operation:listeningOperation.parse({...operation,...change}),
      first:'listening',storage,onDuplicate(){replays++;}});
  }};
}

for(const storage of ['term','mini']){
  for(const left of [1,50,70,80])test(storage+' final '+left+' ms preserves the same receipt',async()=>{
    const f=fixture(storage,left,left===50?1:0);
    const result=await f.run();
    assert.equal(result.clock.remainingMs,0);
    assert.equal(result.clock.positionMs,10000);
    assert.equal(result.clock.resumeCount,f.operation.resumeCount);
    assert.deepEqual(await f.run(),result);
    assert.deepEqual(f.stats(),[1,1,1]);
  });
  test(storage+' rejects incomplete tail evidence and keeps normal progress rules',async()=>{
    const f=fixture(storage,80);
    for(const change of [{tailPlayback:undefined},{positionMs:9999},{resumeCount:0},{phase:'paused'},
      {observedAt:new Date(f.operation.startedAt+9999).toISOString()},
      ...[{fromMs:9921},{throughMs:9999},{rate:2},{covered:false},{nativeEnd:false}].map(
        p=>({tailPlayback:{...f.operation.tailPlayback,...p}}))]){
      await assert.rejects(f.run(change));
    }
    assert.deepEqual(f.stats(),[0,0,0]);
    await assert.rejects(fixture(storage,81).run());
    await assert.rejects(fixture(storage,1,2).run());
    const normal=fixture(storage,500);
    const result=await normal.run({positionMs:9600,tailPlayback:undefined});
    assert.equal(result.clock.remainingMs,400);
  });
}
