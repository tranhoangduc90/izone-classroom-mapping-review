import assert from 'node:assert/strict';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {claimLearningJobs,runLearningJobBatch} from '../src/learning-outbox.js';
import {startLearningAttendanceWorker} from '../src/learning-attendance-worker.js';

const ids=[1,2,3].map(i=>'11111111-1111-4111-8111-11111111111'+i);
const type='sync_portal_attendance';
test('Hub and legacy worker cannot take each other’s assignments',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(`CREATE SCHEMA learning;
 CREATE TABLE learning.outbox_job(id uuid PRIMARY KEY, job_type text, payload jsonb, status text DEFAULT 'queued',
 next_attempt_at timestamptz DEFAULT now(),created_at timestamptz DEFAULT now(),lease_until timestamptz,
 worker_id text,attempt_count integer DEFAULT 0,max_attempts integer DEFAULT 5,leased_at timestamptz,
 updated_at timestamptz,entity_key text,unit_key text,operation_key text,idempotency_key text);
 CREATE SCHEMA portal_delivery;
 CREATE TABLE portal_delivery.writer_route(assignment_id integer PRIMARY KEY,enabled boolean);
 INSERT INTO portal_delivery.writer_route VALUES(1,true),(2,false),(3,true);`);
 for(const [i,id] of ids.entries())await db.query(
  'INSERT INTO learning.outbox_job(id,job_type,payload) VALUES ($1,$2,$3)',[id,type,JSON.stringify({assignmentId:i+1})]);
 const client={query:(...args)=>db.query(...args),release(){}};
 const pool={connect:async()=>client};
 const common={pool,workerId:'hub',jobTypes:[type],limit:3,leaseSeconds:60};
 let called=false;
 const empty=await runLearningJobBatch({...common,claimPolicy:{select:async()=>[],claimed(){called=true;}},
  handler(){called=true;}});
 assert.deepEqual(empty,[]);assert.equal(called,false);
 const policy={
  select:async c=>{assert.equal(c,client);return [ids[2]];},
  claimed:async(c,jobs)=>{
   assert.equal(c,client);assert.deepEqual(jobs.map(j=>j.id),[ids[2]]);
   const {rows}=await c.query('SELECT worker_id FROM learning.outbox_job WHERE id=$1',[ids[2]]);
   assert.equal(rows[0].worker_id,'hub');
   throw Error('registration failed');
  }
 };
 await assert.rejects(claimLearningJobs({...common,claimPolicy:policy}),/registration failed/);
 assert.deepEqual((await db.query('SELECT DISTINCT attempt_count FROM learning.outbox_job')).rows,[{attempt_count:0}]);
 const accepted=[];
 const jobs=await claimLearningJobs({...common,claimPolicy:{...policy,claimed:async(c,list)=>accepted.push(...list)}});
 assert.deepEqual(jobs,accepted);assert.deepEqual(jobs.map(j=>j.id),[ids[2]]);
 // Stop after the real transaction commits, before any outside handler can write.
 async function tick(){
  const called=[],errors=[];
  let finish;
  const done=new Promise(resolve=>{finish=resolve;});
  const isolated={connect:async()=>({...client,release:finish}),query:async()=>({rowCount:1})};
  const worker=startLearningAttendanceWorker({pool:isolated,pollMs:60000,handler:async j=>{
   called.push(j.id);return {...j,status:'complete'};
  }});
  const timeout=setTimeout(()=>{errors.push('timeout');finish();},5000);
  try{await done;await worker.stop();assert.deepEqual(errors,[]);return called;}
  finally{clearTimeout(timeout);}
 }
 assert.deepEqual(await tick(),[ids[1]]);
 assert.deepEqual(await tick(),[]);
 assert.deepEqual((await db.query('SELECT status,attempt_count FROM learning.outbox_job WHERE id=$1',[ids[0]])).rows,
  [{status:'queued',attempt_count:0}]);
 await db.exec('DROP TABLE portal_delivery.writer_route');
 assert.deepEqual(await tick(),[ids[0]]);
 const extra='11111111-1111-4111-8111-111111111114';
 await db.query('INSERT INTO learning.outbox_job(id,job_type,payload) VALUES ($1,$2,$3)',[extra,'other','{}']);
 const legacy=await claimLearningJobs({pool,workerId:'other-worker'});
 assert.deepEqual(legacy.map(j=>[j.id,j.attemptCount,j.workerId]),[[extra,1,'other-worker']]);
});
test('unscoped calls, job filters and transaction participants remain compatible',async()=>{
 const queries=[];
 const client={release(){},async query(sql,args){
  if(args)queries.push(args);
  return {rows:[]};
 }};
 const pool={connect:async()=>client};
 for(const jobTypes of [undefined,[],[type,type],['other',type]]){
  assert.deepEqual(await claimLearningJobs({pool,workerId:'existing',jobTypes}),[]);
 }
 assert.deepEqual(queries,[
  ['existing',10,120,null],['existing',10,120,null],
  ['existing',10,120,[type]],['existing',10,120,['other',type]]
 ]);
 assert.deepEqual(await runLearningJobBatch({pool,workerId:'batch'}),[]);
 assert.deepEqual(queries.at(-1),['batch',10,120,null]);
 const none=async()=>[];
 assert.deepEqual(await claimLearningJobs({pool,workerId:'scoped',claimPolicy:{select:none}}),[]);
 assert.equal(queries.length,5);
});
test('a supplied ownership policy overrides the legacy filter',async()=>{
 const calls=[];
 let finish;
 const done=new Promise(resolve=>{finish=resolve;});
 const client={release:finish,async query(sql,args){
  calls.push(args||sql);
  return {rows:[]};
 }};
 const claimPolicy={select:async db=>{assert.equal(db,client);calls.push('select');return [ids[0]];},
  claimed:async(db,jobs)=>{assert.equal(db,client);assert.deepEqual(jobs,[]);calls.push('claimed');}};
 const worker=startLearningAttendanceWorker({pool:{connect:async()=>client},handler:async()=>{},claimPolicy});
 const timeout=setTimeout(finish,3500);
 try{await done;await worker.stop();}finally{clearTimeout(timeout);}
 assert.deepEqual(calls,['BEGIN','select',['learning-attendance-'+process.pid,1,90,[type],[ids[0]]],'claimed','COMMIT']);
});
test('no background worker without both dependencies',async()=>{
 let count=0;
 const pool={connect:async()=>{count++;throw Error('unexpected');}};
 for(const options of [{pool},{handler(){}}]){
  const worker=startLearningAttendanceWorker(options);
  assert.equal(worker.stop(),undefined);
 }
 assert.equal(count,0);
});
test('route discovery survives empty results and caches a positive lookup',async()=>{
 const queries=[];
 let ticks=0,probes=0,finish;
 const done=new Promise(resolve=>{finish=resolve;});
 const client={
  async query(sql){
   if(sql.includes('to_regclass')){
    probes++;
    return {rows:probes===1?[]:[{route:'portal_delivery.writer_route'}]};
   }
   if(sql.includes('SELECT j.id'))queries.push(sql.includes('NOT EXISTS'));
   return {rows:[]};
  },
  release(){if(++ticks===3)finish();}
 };
 const worker=startLearningAttendanceWorker({pool:{connect:async()=>client},handler:async()=>{},pollMs:10});
 const timeout=setTimeout(finish,2500);
 try{await done;await worker.stop();}finally{clearTimeout(timeout);}
 assert.equal(probes,2);
 assert.deepEqual(queries,[false,true,true]);
});
