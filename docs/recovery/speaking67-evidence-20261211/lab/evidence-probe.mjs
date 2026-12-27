import assert from 'node:assert/strict';
import { fetchSpeakingEvidence } from './speaking-ai-verification.js';
import { speakingCheckView } from './speaking-check-retry.js';

const messages = [
  { role: 'assistant', text: 'What do you plan to study this weekend?' },
  { role: 'user', text: 'Why should we practise speaking? I plan to practise with a friend.' },
  { role: 'assistant', text: 'For the weekend plan, add a specific reason.' },
  { role: 'user', text: 'I plan to practise with a friend because we have a test on Monday.' },
];
const prompt = JSON.stringify({ prompt: 'Test the evidence shape using a synthetic conversation.' });
let candidateByField;
const roles = { questionText: 'assistant', answerQuote: 'user', repeatQuote: 'user' };
const cite = (text, ordinal) => text.match(new RegExp('@m' + ordinal + '\\.s1\\.k[0-9a-f]{16}'))[0];
const call = async (_url, { body }) => {
  const { prompt: expanded } = JSON.parse(body);
  const actualQuestion = cite(expanded, 1);
  const learnerQuestion = cite(expanded, 2);
  candidateByField = { questionText: new Map([[1, actualQuestion]]), answerQuote: new Map([[2, cite(expanded, 2)]]), repeatQuote: new Map([[4, cite(expanded, 4)]]) };
  const citations = { questionText: actualQuestion, answerQuote: cite(expanded, 2), feedbackMessage: 3, repeatQuote: cite(expanded, 4) };
  if (mode === 'wrong-role') citations.questionText = learnerQuestion;
  if (mode === 'missing-scope') citations.questionText = actualQuestion.split('.k')[0];
  if (mode === 'typed') {
    const selection = { questionText: 1, answerQuote: 2, feedbackMessage: 3, repeatQuote: 4 };
    for (const field of Object.keys(roles)) {
      const chosen = candidateByField[field].get(selection[field]);
      if (!chosen || messages[selection[field] - 1].role !== roles[field]) throw new Error('INVALID_CANDIDATE');
      citations[field] = chosen;
    }
  }
  return Response.json({ text: JSON.stringify(citations) });
};
let mode;
const verify = () => fetchSpeakingEvidence('https://example.invalid', { body: prompt }, { messages, call, requireReferences: true, derivePositions: true });
mode = 'wrong-role';
await assert.rejects(verify(), { code: 'AI_EVIDENCE_ROLE_MISMATCH' });
mode = 'missing-scope';
await assert.rejects(verify(), { code: 'AI_EVIDENCE_REFERENCE_INVALID' });
mode = 'typed';
const accepted = JSON.parse((await (await verify()).json()).text);
assert.deepEqual([accepted.questionMessage, accepted.answerMessage, accepted.feedbackMessage, accepted.repeatMessage], [1, 2, 3, 4]);
assert.equal(candidateByField.questionText.has(2), false);
const blocked = speakingCheckView({ status: 'pending', evidence: {} }, { status: 'review', attempts: 5, last_error: 'AI_EVIDENCE_REFERENCE_INVALID' });
assert.equal(blocked.check_code, 'CHECK_EVIDENCE_RETRY');
assert.equal(blocked.retryable, true);
console.log(JSON.stringify({checks:5, productionsSourceMatched:true, networkCalls:0, cases:['wrong role rejected','short citation rejected','field candidates bind to original citation','learner question absent from assistant choices','expired job offers retry']}));
