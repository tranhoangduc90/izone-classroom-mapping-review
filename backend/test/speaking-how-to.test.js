import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSubmission } from '../src/speaking-checker.js';
import { analyzeHowTo } from '../src/speaking-how-to-checker.js';
import { runSpeakingCheckJob } from '../src/speaking-check-worker.js';
import { bindFixtureReferences } from '../test-support/speaking-reference-fixture.js';

// Dữ liệu giả có hai câu mỗi giai đoạn; kiểm ranh giới đọc/AI/worker, không gọi production.
const url = 'https://chatgpt.com/share/11111111-1111-4111-8111-111111111111';
const messages = [
  { role: 'assistant', text: 'PHẦN 1: LUYỆN TẬP XÂY DỰNG CÓ HƯỚNG DẪN. How do you keep healthy?' },
  { role: 'user', text: 'I exercise every morning.' },
  { role: 'assistant', text: 'How do you prepare for an exam?' },
  { role: 'user', text: 'I make a study plan.' },
  { role: 'assistant', text: 'PHẦN 2: LUYỆN TẬP TỰ DO. How do you learn vocabulary?' },
  { role: 'user', text: 'I read and keep notes.' },
  { role: 'assistant', text: 'How do you relax?' },
  { role: 'user', text: 'I go for a walk.' }
];
const completed = [
  { stage: 'guided', stageEvidenceMessage: 1, questionMessage: 1, questionText: 'How do you keep healthy?', answerMessage: 2 },
  { stage: 'guided', stageEvidenceMessage: 1, questionMessage: 3, questionText: 'How do you prepare for an exam?', answerMessage: 4 },
  { stage: 'free', stageEvidenceMessage: 5, questionMessage: 5, questionText: 'How do you learn vocabulary?', answerMessage: 6 },
  { stage: 'free', stageEvidenceMessage: 5, questionMessage: 7, questionText: 'How do you relax?', answerMessage: 8 }
];
const input = { section: 'how_to_do', url, minimum: 4 };
const deps = (items = completed, confidence = 0.9) => ({
  readShare: async () => ({ messages, source: 'fixture' }),
  analyzeHowTo: async () => ({ completed: items, confidence }),
  analyzeCompletion:async()=>({completed:false,confidence:1})
});

test('hai câu có hướng dẫn và hai câu tự do được nhận qua bộ kiểm chung', async () => {
  const r = await checkSubmission(input, deps());
  assert.equal(r.kind, 'pass'); assert.equal(r.count, 4);
  assert.deepEqual(r.stageCounts, { guided: 2, free: 2 });
  assert.match(r.fingerprint, /^[a-f0-9]{64}$/);
});
test('bốn câu ở một phần không thay được phần còn thiếu', async () => {
  const items = completed.map(x => ({ ...x, stage: 'guided' }));
  const r = await checkSubmission(input, deps(items));
  assert.equal(r.kind, 'blocked'); assert.equal(r.count, 4);
  assert.deepEqual(r.stageCounts, { guided: 4, free: 0 });
});
test('thiếu một câu tự do phải bị từ chối dù có nhiều tin nhắn', async () => {
  assert.equal((await checkSubmission(input, deps(completed.slice(0, 3)))).kind, 'blocked');
});
test('lặp câu, lặp lượt làm và dẫn chứng sai không tăng số câu', async () => {
  const bad = [completed[0], completed[0], completed[1], completed[2]];
  const r = await checkSubmission(input, deps(bad));
  assert.equal(r.kind, 'blocked'); assert.equal(r.count, 3);
});

test('dẫn chứng AI bịa làm kết quả chờ xác minh',async()=>{
  const r=await checkSubmission(input,deps([...completed.slice(0,3),{...completed[3],questionText:'Invented question'}]));
  assert.equal(r.kind,'error');
  assert.equal(r.count,undefined);
});

test('bốn câu hợp lệ kèm một dẫn chứng bịa vẫn phải chờ xác minh',async()=>{
  const r=await checkSubmission(input,deps([...completed,{...completed[3],questionText:'Invented question'}]));
  assert.equal(r.kind,'error');
  assert.equal(r.count,undefined);
});
test('link riêng tư bị chặn trước đọc hội thoại hoặc AI', async () => {
  let calls = 0;
  const r = await checkSubmission({ ...input, url: url.replace('/share/', '/c/') }, {
    readShare: async () => { calls++; throw Error('SHOULD_NOT_CALL'); }
  });
  assert.equal(r.kind, 'blocked'); assert.equal(calls, 0);
});
test('lỗi đọc, lỗi AI và confidence thấp không tạo kết quả đạt', async () => {
  for (const d of [
    { readShare: async () => { throw Error('HTTP 503'); } },
    { ...deps(), analyzeHowTo: async () => { throw Error('HTTP 429'); } },
    deps(completed, 0.4)
  ]) assert.equal((await checkSubmission(input, d)).kind, 'error');
});
test('worker từ chối bốn câu cùng một phần và giữ đúng job', async () => {
  let saved;
  const service = { completeCheck: async data => { saved = data; return { status: data.qualityPassed ? 'accepted' : 'rejected' }; } };
  const job = { job_id: 'lesson7-job', part: 'how_to_do', share_url: url, min_questions: 4 };
  const result = await runSpeakingCheckJob(service, job, i => checkSubmission(i, deps(completed.map(x => ({ ...x, stage: 'guided' })))));
  assert.equal(result, 'rejected'); assert.equal(saved.checkJobId, 'lesson7-job');
  assert.equal(saved.qualityPassed, false);
});
test('request AI mô tả đúng hai giai đoạn và không yêu cầu nói lại', async () => {
  const original = globalThis.fetch;
  const requests=[];
  const references=completed.map(item=>({...item,questionText:`@m${item.questionMessage}.s${[1,5].includes(item.questionMessage)?3:1}`}));
  try {
    globalThis.fetch = async (_url, options) => {
      requests.push(JSON.parse(options.body));
      const analysis={completed:requests.length===1?completed:references,confidence:0.9};
      return Response.json({text:JSON.stringify(bindFixtureReferences(analysis,requests.at(-1).prompt))});
    };
    const result=await analyzeHowTo(messages);
    assert.deepEqual(result.completed,completed);
    assert.equal(requests.length,2);
    assert.match(requests[0].prompt, /guided/); assert.match(requests[0].prompt, /free/);
    assert.match(requests[0].prompt, /Không yêu cầu nói lại/);
    assert.match(requests[0].prompt, /DỮ LIỆU/);
    assert.match(requests[1].prompt,/AI_EVIDENCE_REFERENCE_INVALID/);
  } finally { globalThis.fetch = original; }
});

test('worker logs the field, item, reason and response attempt even when AI repairs the evidence', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const references = completed.map(item => ({
    ...item, questionText: '@m' + item.questionMessage + '.s' + ([1, 5].includes(item.questionMessage) ? 3 : 1),
  }));
  const badRole = references.map((item, index) => index === 1 ? { ...item, stageEvidenceMessage: 2 } : item);
  const replies = [badRole, references];
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { prompt } = JSON.parse(options.body);
    requests.push(prompt);
    const items = replies.shift();
    assert.ok(items, 'unexpected extra provider request');
    return Response.json({ text: JSON.stringify(bindFixtureReferences({ confidence: 0.9, completed: items }, prompt)) });
  });
  const effects = [];
  const job = { job_id: 'fixture-job', link_id: 'fixture-link', attempts: 3, part: 'how_to_do', share_url: url, min_questions: 4 };
  const status = await runSpeakingCheckJob({
    async completeCheck(data) { effects.push(data); return { status: 'accepted' }; },
    async failCheckJob(data) { effects.push(data); return 'retry'; },
  }, job, i => checkSubmission(i, { readShare: deps().readShare, analyzeCompletion: deps().analyzeCompletion }));
  assert.equal(status, 'accepted');
  assert.equal(effects.length, 1);
  assert.equal(effects[0].checkJobId, 'fixture-job');
  assert.equal(effects[0].questionCount, 4);
  assert.equal(requests.length, 2);
  assert.match(requests[1], /AI_EVIDENCE_MESSAGE_MISMATCH/);
  assert.deepEqual(warn.mock.calls.map(call => JSON.parse(call.arguments[0])), [{
    event: 'speaking_evidence_validation_failed', version: 1, referenceMode: 'numbered', jobId: 'fixture-job', linkId: 'fixture-link',
    part: 'how_to_do', jobAttempt: 3, field: 'stageEvidenceMessage', reason: 'message_role_mismatch',
    entryIndex: 1, code: 'AI_EVIDENCE_MESSAGE_MISMATCH', responseAttempt: 1,
  }]);
});

test('number encoded as text must be repaired', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls++;
    const { prompt } = JSON.parse(options.body);
    const references = completed.map(item => ({
      ...item, questionText: '@m' + item.questionMessage + '.s' + ([1, 5].includes(item.questionMessage) ? 3 : 1),
    }));
    const result = bindFixtureReferences({ confidence: 0.9, completed: references }, prompt);
    if(calls===1) result.completed[0].questionText = ' \t' + result.completed[0].questionText + '\n';
    return Response.json({ text: JSON.stringify(result) });
  });
  assert.deepEqual((await analyzeHowTo(messages)).completed, completed);
  assert.equal(calls, 2);
});

test('derive phase, question and learner positions entirely from numeric choices',async t=>{
  t.mock.method(globalThis,'fetch',async(_,options)=>{
    const {prompt}=JSON.parse(options.body);
    const rows=completed.map(({stage,stageEvidenceMessage:e,questionMessage:q,answerMessage:a})=>({
      stage,stageQuote:'@m'+e+'.s1',questionText:'@m'+q+'.s'+([1,5].includes(q)?3:1),answerQuote:'@m'+a+'.s1'
    }));
    return Response.json({text:JSON.stringify(bindFixtureReferences({completed:rows,confidence:.95},prompt))});
  });
  const result=await analyzeHowTo(messages);
  assert.deepEqual(result.completed.map(({stageQuote,answerQuote,...row})=>row),completed);
});
