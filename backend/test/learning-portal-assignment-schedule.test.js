import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyPortalSubmissionWindow } from '../src/learning-portal-window.js';
import { canRefreshBoundSchedule } from '../src/learning-schedule-identity.js';
import { createPortalAssignmentScheduleReader, assignmentPortalSchedule, portalAssignmentTargets, projectPortalJourney } from '../src/learning-portal-assignment-schedule.js';

const tokenUrl = 'https://accounts.izone.edu.vn/realms/izone/protocol/openid-connect/token';
const scheduleUrl = id => `https://gateway.izone.edu.vn/portal/v1/course-classes/${id}/class-sessions`;
const firstToken = 'fixture.payload.signature';
const secondToken = 'new-fixture.payload.signature';
const credentials = { username: 'reader@example.test', password: 'fixture password&+', clientId: 'test-client' };

async function writeCredentials(t) {
  const directory = await mkdtemp(join(tmpdir(), 'progress-portal-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'credentials.json');
  await writeFile(file, JSON.stringify(credentials), { mode: 0o600 });
  return file;
}

function replyFor(classId) {
  return Response.json({ data: [{
    course_class_id: Number(classId), class_session_id: 45, status: '1',
    session_start_datetime: '2026-11-26T18:00:00', session_end_datetime: '2026-11-26T20:00:00'
  }] });
}

test('Portal schedule signs in once for concurrent classes and sends only the bearer token to the gateway', async t => {
  let signIns = 0;
  const requested = [];
  const reader = createPortalAssignmentScheduleReader({
    credentialsFile: await writeCredentials(t),
    fetchImpl: async (url, options) => {
      assert.equal(options.redirect, 'error');
      if (url === tokenUrl) {
        signIns += 1;
        assert.equal(options.method, 'POST');
        assert.deepEqual(Object.fromEntries(options.body), {
          grant_type: 'password', client_id: credentials.clientId,
          username: credentials.username, password: credentials.password
        });
        return Response.json({ access_token: firstToken, expires_in: 300 });
      }
      const classId = url === scheduleUrl('1001') ? '1001' : '1002';
      assert.equal(url, scheduleUrl(classId));
      assert.deepEqual(options.headers, { Accept: 'application/json', Authorization: `Bearer ${firstToken}` });
      assert.equal(options.body, undefined);
      requested.push(classId);
      return replyFor(classId);
    }
  });
  const [first, second] = await Promise.all([reader('1001'), reader('1002')]);
  assert.equal(signIns, 1);
  assert.deepEqual(requested.sort(), ['1001', '1002']);
  assert.equal(second.classId, '1002');
  assert.deepEqual(first, { classId: '1001', sessions: [{
    erpSessionId: '45', startsAt: '2026-11-26 18:00:00', endsAt: '2026-11-26 20:00:00',
    date: '2026-11-26', statusCode: 1
  }] });
});

test('a rejected sign-in pauses further sign-ins and sends no schedule requests', async t => {
  let signIns = 0;
  const log = [];
  const reader = createPortalAssignmentScheduleReader({
    credentialsFile: await writeCredentials(t),
    logger: { warn: line => log.push(JSON.parse(line)) },
    fetchImpl: async url => {
      assert.equal(url, tokenUrl);
      signIns += 1;
      return Response.json({ error: 'invalid_grant', error_description: credentials.password },
        { status: 400, headers: { 'cf-ray': 'test-ray' } });
    }
  });
  await assert.rejects(reader('1001'), { message: 'PORTAL_SCHEDULE_UNAVAILABLE' });
  await assert.rejects(reader('1002'), { message: 'PORTAL_SCHEDULE_UNAVAILABLE' });
  assert.equal(signIns, 1);
  assert.ok(Number.isFinite(Date.parse(log[0]?.serverOccurredAt)));
  assert.deepEqual(log, [{
    type: 'progress_log_read', operation: 'portal_schedule_token', status: 'failed',
    serverOccurredAt: log[0].serverOccurredAt,
    httpStatus: 400, requestId: 'test-ray', reason: 'invalid_grant'
  }]);
});

test('a gateway 401 drops the token for the next call and a wrong-class response is still rejected', async t => {
  const signInTokens = [firstToken, secondToken];
  const usedTokens = [];
  const reader = createPortalAssignmentScheduleReader({
    credentialsFile: await writeCredentials(t),
    fetchImpl: async (url, options) => {
      if (url === tokenUrl) return Response.json({ access_token: signInTokens.shift(), expires_in: 300 });
      usedTokens.push(options.headers.Authorization);
      if (usedTokens.length === 1) return new Response(null, { status: 401 });
      return replyFor('1003');
    }
  });
  await assert.rejects(reader('1001'), { message: 'PORTAL_SCHEDULE_UNAVAILABLE' });
  assert.deepEqual(usedTokens, [`Bearer ${firstToken}`]);
  await assert.rejects(reader('1001'), { message: 'PORTAL_SCHEDULE_CLASS_MISMATCH' });
  assert.deepEqual(usedTokens, [`Bearer ${firstToken}`, `Bearer ${secondToken}`]);
});

test('a reader without credentials sends no request', async () => {
  const reader = createPortalAssignmentScheduleReader({
    fetchImpl: async () => assert.fail('unexpected upstream request')
  });
  await assert.rejects(reader('1001'), { message: 'PORTAL_SCHEDULE_UNAVAILABLE' });
});

test('Portal-first only offers ordinals before an unknown status that could change the ordering',()=>{
  const slot=(id,date,statusCode)=>({erpSessionId:id,date,statusCode,startsAt:date+' 18:30:00',endsAt:date+' 21:00:00'});
  const raw={classId:'1001',sessions:[
    slot('201','2026-11-26',0),slot('202','2026-11-27',99),slot('203','2026-11-29',0)]};
  assert.deepEqual(portalAssignmentTargets(assignmentPortalSchedule('1001',raw)),[]);
  const newSchedule=assignmentPortalSchedule('1001',raw,{portalFirst:true});
  assert.equal(newSchedule.ambiguous,true);
  assert.deepEqual(portalAssignmentTargets(newSchedule).map(item=>[item.erpSessionId,item.erpSessionNumber]),[['201',1]]);
});


test('A deleted row at the same time as a cancelled lesson does not move the next teaching slot',()=>{
  const sessions=[1,4,5,2,0].map((statusCode,i)=>{
    const date='2026-11-'+[20,24,27,27,30][i];
    return {erpSessionId:String(201+i),date,statusCode,startsAt:date+' 18:30:00',endsAt:date+' 21:00:00'};
  });
  const schedule=assignmentPortalSchedule('1001',{classId:'1001',sessions},{portalFirst:true});
  assert.equal(schedule.ambiguous,false);
  assert.deepEqual(portalAssignmentTargets(schedule).map(row=>[row.erpSessionId,row.erpSessionNumber]),[['201',1],['205',2]]);
  assert.equal(JSON.parse(schedule.attendanceFingerprint)[1][2][3],5);
});

test('Portal holiday has no ordinal and keeps the next teaching session writable', () => {
  const slot = (id, date, statusCode) => ({ erpSessionId: id, date, statusCode,
    startsAt: date + ' 18:30:00', endsAt: date + ' 21:00:00' });
  const before = [slot('201','2026-11-26',1), slot('203','2026-11-29',0)];
  const raw = { classId: '1001', sessions: [before[0], slot('202','2026-11-27',4), before[1]] };
  const schedule = assignmentPortalSchedule('1001', raw, { portalFirst: true });
  assert.equal(schedule.ambiguous, false);
  assert.deepEqual(portalAssignmentTargets(schedule).map(slot => [slot.erpSessionId, slot.erpSessionNumber]),
    [['201', 1], ['203', 2]]);
  assert.equal(schedule.sessions[1].erpSessionNumber, null);
  assert.equal(JSON.parse(schedule.attendanceFingerprint)[1][1][3], 4);
  const window = { serverNow: '2026-11-29T12:00:00Z', reason: null };
  assert.equal(applyPortalSubmissionWindow(window, schedule, '203').canSubmit, true);
  const holiday = applyPortalSubmissionWindow(window, schedule, '202');
  assert.equal(holiday.canSubmit, false);
  assert.equal(holiday.portalSession.status, 'cancelled');
  const old = assignmentPortalSchedule('1001', { classId: '1001', sessions: before });
  assert.equal(canRefreshBoundSchedule({ targetSessionId: '203', scheduleFingerprint: old.attendanceFingerprint },
    { targetSessionId: '203', scheduleFingerprint: schedule.attendanceFingerprint }), true);
  assert.equal(canRefreshBoundSchedule({ targetSessionId: '202', scheduleFingerprint: schedule.attendanceFingerprint },
    { targetSessionId: '202', scheduleFingerprint: schedule.attendanceFingerprint }), false);
});

test('Lịch sử nhiều số lưu chỉ đánh dấu liên kết, giữ nguyên phiếu, lịch nghỉ và khóa thao tác',()=>{
 const view={totalSessions:3,sessions:[2,6,7,96,98,100].map(sessionNumber=>({sessionNumber,assignmentId:sessionNumber===2?'saved':null}))};
 const slot=(id,num,day,statusCode=1)=>({erpSessionId:id,erpSessionNumber:num,startsAt:day+' 18:30:00',date:day,proposalEligible:statusCode===1,statusCode});
 const schedule={sessions:[slot('12',2,'2026-09-17'),slot('16',null,'2026-10-01',2),slot('17',6,'2026-10-05'),slot('18',7,'2026-10-08')]};
 const plan=[{sessionNumber:2,erpSessionId:'12'},{sessionNumber:6,erpSessionId:'16'},{sessionNumber:7,erpSessionId:'17'}];
 const rows=[{session_number:100,portal_session_id:'12',comment_slot:'preview'},
   {session_number:96,portal_session_id:'18',comment_slot:'saved'},
   {session_number:6,portal_session_id:'17'},{session_number:98,portal_session_id:'12',portal_target_conflict:true}];
 const run=s=>projectPortalJourney(view,s,plan,rows,'2026-10-09');
 const result=run(schedule),links=new Map(result.portalSchedule.links.map(link=>[link.storageSessionNumber,link]));
 assert.deepEqual(result.sessions.map(s=>s.sessionNumber),view.sessions.map(s=>s.sessionNumber));
 assert.equal(result.sessions[0].assignmentId,'saved');assert.equal(result.totalSessions,3);
 assert.equal(links.get(100).id,links.get(2).id);assert.equal(links.get(100).commentSlot,'preview');
 assert.equal(links.get(6).historyConflict,true);assert.equal(links.get(7).historyConflict,undefined);
 assert.equal(links.get(96).id,'18');assert.equal(links.get(96).commentSlot,'saved');
 assert.equal(links.get(98).reviewRequired,true);assert.equal(result.sessions[4].scheduleStatus,'needs_review');
 assert.equal(result.portalSchedule.entries.find(s=>s.id==='16').status,'cancelled');
 assert.equal(run({...schedule,scheduleStale:true}).sessions[0].scheduleStatus,'temporarily_unavailable');
 assert.equal(run({...schedule,ambiguous:true}).portalSchedule.ambiguous,true);
 assert.equal(view.sessions[0].portalSessionNumber,undefined);
});

test('Đếm nhóm trùng theo lớp và mã Portal, tách các đích mâu thuẫn và lịch cũ',async()=>{
 const {calendarCounts}=await import('../src/learning-portal-assignment-schedule.js');
 const entries=[{id:'p',status:'active',sessionNumber:2},{id:'q',status:'cancelled',sessionNumber:3}];
 const links=[2,100,101].map(storageSessionNumber=>({id:'p',storageSessionNumber}));
 links.push({id:'q',storageSessionNumber:96},{id:'q',storageSessionNumber:4});
 assert.deepEqual(calendarCounts({entries,links}),{historyState:'observed',linkedHistoryGroups:1,historyConflicts:0});
 assert.deepEqual(calendarCounts({entries,links,stale:true}),{historyState:'unverified'});
 assert.deepEqual(calendarCounts({entries,links,ambiguous:true}),{historyState:'unverified'});
 links[1].historyConflict=true;links[2].reviewRequired=true;
 assert.deepEqual(calendarCounts({entries,links}),{historyState:'observed',linkedHistoryGroups:0,historyConflicts:2});
 assert.deepEqual(calendarCounts(null),{});
});
