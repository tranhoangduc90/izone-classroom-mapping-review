import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeInsertionStages, checkSubmission } from '../src/speaking-checker.js';

const messages = [
  { role: 'assistant', text: 'Chèn X để giải thích vì sao A dẫn đến B.' },
  { role: 'user', text: 'Em hiểu, X nối A và B.' },
  { role: 'assistant', text: 'Giữ A là vé xe buýt rẻ hơn và B là không khí sạch hơn. Em thử thêm X.' },
  { role: 'user', text: 'Khi vé rẻ hơn thì người dân bỏ ô tô, ít xe xả khói và không khí sạch hơn.' },
  { role: 'assistant', text: 'Đúng rồi. Muốn làm thêm một câu có hướng dẫn không?' },
];
const absent = { status: 'not_observed', promptId: null, answerId: null };
const found = (promptId, answerId) => ({ status: 'found', promptId, answerId });
const guidedOnly = {
  introduction: found('C1', 'H2'), guided: found('C3', 'H4'), free: absent,
};
const input = { section: 'insert_middle', url: 'https://chatgpt.com/share/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', minimum: 3 };
const check = (analysis, overrides = {}) => checkSubmission(input, {
  readShare: async () => ({ messages }),
  analyzeStages: async () => analysis,
  analyzeCompletion: async () => ({ completed: false, confidence: 0.98 }),
  ...overrides,
});

test('nêu rõ phần tự do còn thiếu khi học viên đã làm phần có hướng dẫn', async () => {
  const result = await check(guidedOnly);
  assert.equal(result.kind, 'blocked');
  assert.equal(result.count, 2);
  assert.match(result.message, /thiếu phần luyện tự do/i);
  assert.deepEqual(result.completedTurns, [[1, 2], [3, 4]]);
});

test('thiếu ngữ cảnh được chuyển kiểm lại cùng link đã lưu', async () => {
  const result = await check({
    ...guidedOnly, introduction: { ...absent, status: 'insufficient_context' },
  });
  assert.equal(result.checkCode, 'CHECK_REVIEW_REQUIRED');
  assert.equal(result.count, 1);
  assert.match(result.message, /đã lưu link/i);
});

test('dẫn chứng sai vai hoặc dùng lại lượt luyện thành lỗi kỹ thuật', async () => {
  for (const free of [found('H4', 'C5'), found('C5', 'H4'), found('C3', 'H4')]) {
    assert.equal((await check({ ...guidedOnly, free })).kind, 'error');
  }
});

test('yêu cầu đúng một lần sửa và giữ cặp đã xác minh', async context => {
  const requests = [];
  context.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body).prompt);
    const result = requests.length === 1
      ? { ...guidedOnly, guided: found('C3', 'H99') }
      : guidedOnly;
    return Response.json({ text: JSON.stringify(result) });
  });
  assert.deepEqual(await analyzeInsertionStages(messages), guidedOnly);
  assert.equal(requests.length, 2);
  assert.match(requests[0], /\[C1\] CHATGPT/);
  assert.match(requests[1], /SỬA PHẢN HỒI TRƯỚC/);
});

test('lượt sửa không đổi cặp hợp lệ rồi tiếp tục qua như bài thiếu', async context => {
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({ text: JSON.stringify(calls === 1
      ? { ...guidedOnly, guided: found('C3', 'H99') }
      : { ...guidedOnly, introduction: absent }) });
  });
  await assert.rejects(analyzeInsertionStages(messages), { code: 'AI_SPEAKING_EVIDENCE_INVALID' });
  assert.equal(calls, 2);
});

test('xác nhận hoàn thành toàn bài từ chatbot vẫn được công nhận, với riêng bằng chứng của nó', async () => {
  const quote = 'Bạn đã hoàn thành toàn bộ bài luyện Chèn điểm giữa.';
  const result = await check({ ...guidedOnly, free: { ...absent, status: 'insufficient_context' } }, {
    readShare: async () => ({ messages: [...messages, { role: 'assistant', text: quote }] }),
    analyzeCompletion: async () => ({ completed: true, matched: true, confidence: 0.98,
      message: 6, quote, scope: 'whole_practice' }),
  });
  assert.equal(result.kind, 'pass');
  assert.equal(result.acceptanceBasis, 'chatbot_completion');
  assert.equal(result.completionEvidence.message, 6);
  assert.equal(result.countVerified, false);
  assert.equal(result.checkCode, undefined);
});
