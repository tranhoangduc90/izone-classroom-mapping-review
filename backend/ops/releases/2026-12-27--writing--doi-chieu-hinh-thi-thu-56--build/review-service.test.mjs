import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {reviewAction} from './review-service.mjs';

const auth = {classIds:['C'], subject:'X', email:'demo@example.invalid'};
const preview = {examId:'mock-test-k56-future', studentId:'S', classId:'C', attemptId:'A'};
const receipt = {...preview, receipt:randomUUID()};
const confirm = {...receipt, snapshot:'ab'.repeat(32)};
const bodies = {preview, confirm, receipt};

async function check(action, body, identity, valid=false) {
  const calls = [], result = {status:'ok'};
  const store = new Proxy(Object.create(null), {
    get:(_, key)=>(...args)=>{ calls.push([key,...args]); return result; }
  });
  const input = structuredClone({action, body, auth:identity});
  const run = ()=>reviewAction({...input, store});
  if (valid) assert.deepEqual(await run(), result);
  else await assert.rejects(run, Error);
  assert.deepEqual(calls, valid ? [[action,body,identity]] : []);
}

for (const [action,body] of Object.entries(bodies)) {
  test(action+' delegates exactly once', ()=>check(action,body,auth,true));
  test(action+' rejects malformed or extra fields', async ()=>{
    for (const bad of [null, [], 'C', 1]) await check(action,bad,auth);
    for (const key of Object.keys(body)) {
      const missing = {...body};
      delete missing[key];
      await check(action,missing,auth);
      for (const value of [null, 1, '', ' ', []])
        await check(action,{...body,[key]:value},auth);
    }
    for (const key of ['score','role','session','extra','receipt','snapshot'])
      if (!Object.hasOwn(body,key))
        await check(action,{...body,[key]:confirm[key] ?? 'x'},auth);
    await check(action,{...body,examId:'term-test-2-k56'},auth);
  });
  test(action+' requires exact class membership', async ()=>{
    for (const classIds of [[], ['D'], ['CC'], ['c'], 'C', null])
      await check(action,body,{...auth,classIds});
    await check(action,{...body,classId:'D'},auth);
    await check(action,body,null);
    await check(action,body,{...auth,classIds:['D','C']},true);
  });
}

test('invalid actions, receipts and snapshots', async ()=>{
  for (const action of ['publish','Preview','constructor','toString','__proto__',null])
    await check(action,preview,auth);
  for (const action of ['confirm','receipt'])
    for (const value of ['bad',randomUUID()+'x','z'.repeat(36)])
      await check(action,{...bodies[action],receipt:value},auth);
  for (const snapshot of ['a'.repeat(63),'a'.repeat(65),'A'.repeat(64),'g'.repeat(64)])
    await check('confirm',{...confirm,snapshot},auth);
});
