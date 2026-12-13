import assert from 'node:assert/strict';
import test from 'node:test';
import {createLearningPortalClassReader} from '../src/learning-portal-class-reader.js';
import {createLearningPortalClassCache} from '../src/learning-portal-class-cache.js';
import {createLearningClassPolicy} from '../src/learning-class-policy.js';

const row = (id, courseId, status = 'on_going') => ({
  id, course_id: courseId, name: 'Lớp thử ' + id, status, started_at: '2026-09-01'
});
const tokenReader = () => ({
  count: 0, invalidated: [],
  async get() { return 'token' + ++this.count; },
  invalidate(token) { this.invalidated.push(token); }
});

test('Portal separates class detail from zero-indexed directory and checks identities', async () => {
  const paths = [];
  const reader = createLearningPortalClassReader({
    auth: tokenReader(),
    fetchImpl: async url => {
      const target = new URL(url);
      paths.push(target);
      if (target.pathname.endsWith('/10')) return Response.json({data: row(10, 4)});
      if (target.pathname.endsWith('/12')) return Response.json({data: row(10, 4)});
      const entry = target.searchParams.get('page_index') === '0' ? row(10, 4) : row(11, 5, 'completed');
      return Response.json({total: 2, data: [entry]});
    }
  });
  assert.equal((await reader.detail('10')).course_id, '4');
  await assert.rejects(reader.detail('12'), {code: 'PORTAL_CLASS_ID_MISMATCH'});
  assert.deepEqual((await reader.list()).map(x => [x.class_id, x.class_status]), [['10','on_going'],['11','completed']]);
  assert.deepEqual(paths.slice(2).map(path => path.searchParams.get('page_index')), ['0','1']);
});

test('Portal does not replace the directory with a repeated page', async () => {
  const reply = () => Response.json({total: 3, data: [row(10, 4),row(11, 5)]});
  const reader = createLearningPortalClassReader({auth: tokenReader(), fetchImpl: async () => reply()});
  await assert.rejects(reader.list(), {code:'PORTAL_CLASS_DIRECTORY_DUPLICATE'});
});

test('class metadata read retries an expired token once and defers after a 429', async () => {
  let time = 0;
  const auth = tokenReader(), statuses = [401, 200, 403, 429, 200], seen = [];
  const reader = createLearningPortalClassReader({
    auth, now: () => time,
    fetchImpl: async (_, request) => {
      seen.push(request.headers.Authorization);
      const status = statuses.shift();
      return Response.json(row(10,4),{status,headers:{'Retry-After':'2'}});
    }
  });
  await reader.detail('10');
  assert.deepEqual(auth.invalidated,['token1']);
  await assert.rejects(reader.detail('10'), {httpStatus:403});
  await assert.rejects(reader.detail('10'), {httpStatus:429});
  await assert.rejects(reader.detail('10'), {httpStatus:429});
  assert.equal(seen.length,4);
  time = 2000;
  assert.equal((await reader.detail('10')).class_id,'10');
});

test('same-class opens share a read, a hot class refreshes, and expired data cannot authorize', async () => {
  let time = 0, calls = 0, status = 'on_going', blocked = false, timer;
  const timers = {
    setTimeout(fn, ms) { timer={fn,ms};return 1; },
    clearTimeout() { timer=undefined; }
  };
  const cache = createLearningPortalClassCache(async id => {
    calls++;
    if (blocked) throw Error('test outage');
    return {class_id:id,course_id:'4',class_status:status,class_started_at:'2026-09-01'};
  }, {now:()=>time,timers});
  const timings = [{},{}];
  const reads = await Promise.all(timings.map(timing=>cache('10',{timing})));
  assert.equal(reads.length,2);
  assert.equal(calls,1);
  assert.deepEqual(timings.map(x=>x.classMetadataCache),['miss','coalesced']);
  time=timer.ms;
  status='completed';
  timer.fn();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,2);
  const timing = {};
  assert.equal((await cache('10',{timing})).class_status,'completed');
  assert.equal(timing.classMetadataCache,'hit');
  const policy=createLearningClassPolicy({pool:{},classReader:cache,now:()=>new Date('2026-12-09T12:00:00Z')});
  await assert.rejects(policy.deliveryCheck({fresh:true})('10'), {code:'CLASS_NOT_ONGOING'});
  time+=60000;
  blocked=true;
  await assert.rejects(policy.sourceCourseId('10'), {code:'CLASS_STATUS_UNAVAILABLE'});
  await assert.rejects(policy.classRead({canReadCourse56:true},'10'), {code:'CLASS_STATUS_UNAVAILABLE'});
});

test('a canary class uses Portal on success and failure while other classes keep the prior reader', async () => {
  let legacyReads=0, shouldFail=false;
  const policy=createLearningClassPolicy({
    pool:{},portalSourceForClass:id=>String(id)==='10',
    classReader:async id=>{
      assert.equal(id,'10');
      if(shouldFail)throw Error('Portal outage');
      return {course_id:'4'};
    },
    directoryReader:async()=>{
      legacyReads++;
      return [{class_id:'10',course_id:'5'},{class_id:'11',course_id:'5'}];
    }
  });
  assert.equal(await policy.sourceCourseId('10'),'4');
  assert.equal(legacyReads,0);
  shouldFail=true;
  await assert.rejects(policy.sourceCourseId('10'),{code:'CLASS_STATUS_UNAVAILABLE'});
  assert.equal(legacyReads,0);
  assert.equal(await policy.sourceCourseId('11'),'5');
  assert.equal(legacyReads,1);
});

test('Portal timeouts and invalid payloads are distinct in source telemetry', async () => {
  const traces = [];
  const responses = [
    () => { throw new DOMException('fixture', 'TimeoutError'); },
    () => { throw new DOMException('fixture', 'TimeoutError'); },
    () => new Response('invalid JSON'),
    () => Response.json({data: {id: 12}})
  ];
  const reader = createLearningPortalClassReader({
    auth: {get: async () => 'fixture-token'},
    fetchImpl: async () => responses.shift()(),
    logger: {info: record => traces.push(JSON.parse(record))}
  });
  const outcomes = ['PORTAL_CLASS_TIMEOUT', 'PORTAL_CLASS_JSON_INVALID', 'PORTAL_CLASS_ROW_INVALID'];
  for (const code of outcomes) await assert.rejects(reader.detail('12'), {code});
  assert.deepEqual(traces.map(trace => trace.status), outcomes);
  assert.deepEqual(traces.map(trace => trace.upstreamGets), [2,1,1]);
  assert.ok(traces.every(trace => trace.classId==='12'));
});

test('a missing class stays missing and a failed directory page can be retried', async () => {
  const visited = [];
  let broken = true;
  const reader = createLearningPortalClassReader({
    auth: tokenReader(),
    fetchImpl: async url => {
      const target = new URL(url);
      if (target.pathname.endsWith('/99')) return Response.json({}, {status:404});
      const page = target.searchParams.get('page_index');
      visited.push(page);
      if (page === '1' && broken) return Response.json({}, {status:503});
      return Response.json({total:2,data:page==='0'?[row(10,4)]:[row(11,5)]});
    }
  });
  await assert.rejects(reader.detail('99'), {httpStatus:404});
  await assert.rejects(reader.list(), {httpStatus:503});
  broken = false;
  assert.deepEqual((await reader.list()).map(value=>value.class_id), ['10','11']);
  assert.deepEqual(visited, ['0','1','0','1']);
});

test('a foreground network error shares one retry and a new process cache starts cold', async () => {
  const traces = [];
  let calls = 0;
  let fail = false;
  const reader = createLearningPortalClassReader({
    auth: tokenReader(),
    logger: {info: message => traces.push(JSON.parse(message))},
    fetchImpl: async () => {
      calls++;
      if (fail || calls === 1) throw new TypeError('fixture network unavailable');
      return Response.json({data:row(10,4)});
    }
  });
  const cache = createLearningPortalClassCache(reader.detail,{backgroundRefresh:false});
  const timing = [{},{}];
  await Promise.all(timing.map(entry=>cache('10',{timing:entry})));
  assert.equal(calls,2);
  assert.equal(traces[0].networkRetries,1);
  assert.deepEqual(timing.map(entry=>entry.classMetadataCache),['miss','coalesced']);
  await cache('10');
  assert.equal(calls,2);
  const afterRestart = createLearningPortalClassCache(reader.detail,{backgroundRefresh:false});
  const cold = {};
  await afterRestart('10',{timing:cold});
  assert.equal(cold.classMetadataCache,'miss');
  assert.equal(calls,3);
  fail = true;
  await assert.rejects(reader.detail('10',{background:true}),{code:'PORTAL_CLASS_SOURCE_ERROR'});
  assert.equal(calls,4);
  assert.equal(traces.at(-1).networkRetries,0);
});

function portalDirectoryFixture(fault) {
  const calls = [];
  let active = 0, peak = 0;
  const reader = createLearningPortalClassReader({auth: tokenReader(), fetchImpl: async url => {
    const index = Number(new URL(url).searchParams.get('page_index'));
    calls.push(index);
    peak = Math.max(peak, ++active);
    try {
      // Make page 1 finish last inside the first parallel batch.
      await new Promise(resolve => index === 1 ? setTimeout(resolve, 10) : setImmediate(resolve));
      if (index === 2 && fault === 'rate') return new Response(null, {status:429, headers:{'retry-after':'60'}});
      const total = 1307;
      const data = Array.from({length:Math.min(250, total - index * 250)}, (_, i) => row(index * 250 + i + 1, 4));
      if (index === 2 && fault === 'short') data.pop();
      if (index === 2 && fault === 'duplicate') data[0] = row(1, 4);
      return Response.json({total: index === 2 && fault === 'changed' ? total + 1 : total, data});
    } finally { active--; }
  }});
  return {reader, calls, peak:()=>peak, active:()=>active};
}

test('only a waiting course-wide picker promotes a single, ordered directory read', async () => {
  const query = ({readClassIds}) => ({classes:readClassIds.map(class_id => ({class_id, can_manage:false}))});
  for (const mode of ['direct', 'joining', 'disabled', 'non-entry']) {
    const fixture = portalDirectoryFixture();
    const policy = createLearningClassPolicy({directoryReader: fixture.reader.list, directoryWarming: mode !== 'disabled'});
    try {
      if (mode === 'joining') {
        policy.warmDirectory();
        await Promise.resolve();
      }
      const read = () => policy.options({canReadCourse56:true}, query, {entry:mode !== 'non-entry'});
      for (const result of await Promise.all([read(),read(),read()])) {
        assert.deepEqual(result.classes.map(r => r.class_id), Array.from({length:1307}, (_, i) => String(i+1)));
        assert.equal(result.assignmentClasses.length, 0);
      }
      await read();
      assert.deepEqual(fixture.calls,[0,1,2,3,4,5]);
      assert.equal(fixture.peak(), ['direct', 'joining'].includes(mode) ? 3 : 1);
    } finally { policy.close(); }
  }
});

test('a failed directory batch drains all siblings, grants nothing, and stops before the next batch', async () => {
  for (const fault of ['short','changed','duplicate','rate']) {
    const fixture = portalDirectoryFixture(fault);
    const policy = createLearningClassPolicy({directoryReader: fixture.reader.list, directoryWarming:true});
    try {
      const read = () => policy.options({canReadCourse56:true}, () => assert.fail('unverified access'), {entry:true});
      await assert.rejects(read(), {code:'CLASS_STATUS_UNAVAILABLE'});
      assert.equal(fixture.active(), 0);
      await assert.rejects(read(), {code:'CLASS_STATUS_UNAVAILABLE'});
      if (fault === 'rate') await assert.rejects(fixture.reader.detail('1'), {httpStatus:429});
      assert.deepEqual(fixture.calls,[0,1,2,3]);
    } finally { policy.close(); }
  }
});
