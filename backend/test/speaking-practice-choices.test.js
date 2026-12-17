import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePracticeConversation } from '../src/speaking-practice-worker.js';

const exercises = [
  ['Dạng động từ: to-V', 'What do you plan to do this weekend?', 'I plan to go cycling.', 'I plan to go cycling early because it is cooler in the morning.'],
  ['Mệnh đề quan hệ', 'Who was your favourite teacher?', 'I liked my history teacher.', 'I liked my history teacher, who used stories to explain difficult ideas.'],
  ['Dạng từ sau linking verbs', 'How did you feel when you moved?', 'I felt nervous.', 'I felt nervous at first, but my new neighbours seemed friendly.'],
  ['Lợi ích – Tác hại', 'How does online learning affect students?', 'It saves time.', 'It saves travel time, but students may feel isolated when lessons are fully online.'],
  ['Thì quá khứ khi kể chuyện', 'Tell me about a difficult journey.', 'I missed a train.', 'I missed a train last year, so I called a friend and caught the next one.'],
  ['Từ nối khi so sánh', 'How are the two places different?', 'The city is busier.', 'The city is busier, whereas the village has fewer people and quieter streets.'],
];

function makeChat(question, answer, repeat) {
  return [
    { role: 'assistant', text: question },
    { role: 'user', text: answer },
    { role: 'assistant', text: 'Please add a concrete detail or explain why.' },
    { role: 'user', text: repeat },
  ];
}

function reply(payload) {
  return Response.json({ text: JSON.stringify(payload) });
}

const complete = { confidence: .95, matched: true, completed: true,
  questionText: 1, answerQuote: 2, feedbackMessage: 3, repeatQuote: 4 };

for (const [exercise, question, answer, repeat] of exercises) {
  test(`numbered evidence identifies the complete turn for ${exercise}`, async () => {
    const result = await analyzePracticeConversation(makeChat(question, answer, repeat), exercise, async (_url, options) => {
      const { prompt } = JSON.parse(options.body);
      assert.match(prompt, /\[1\] assistant \(questionText, feedbackQuote\)/);
      assert.match(prompt, /\[2\] user \(answerQuote, repeatQuote\)/);
      assert.match(prompt, /\{"id":1,"text":/);
      assert.doesNotMatch(prompt, /@m\d+\.s\d+\.k[0-9a-f]+/);
      return reply(complete);
    });
    assert.deepEqual(result.completedTurns, [[1, 2, 3, 4]]);
  });
}

test('a learner quoting a question is never a valid question candidate', async () => {
  const chat = makeChat('What do you plan to do this weekend?',
    'What do you plan to do this weekend?', 'I plan to read because it helps me relax.');
  let calls = 0;
  await assert.rejects(analyzePracticeConversation(chat, 'Dạng động từ: to-V', async () => {
    calls++;
    return reply({ ...complete, questionText: 2 });
  }), { code: 'AI_EVIDENCE_ROLE_MISMATCH' });
  assert.equal(calls, 2);
});

test('only a numeric choice from the current catalog may bind a reference', async () => {
  const chat = makeChat(...exercises[0].slice(1));
  await assert.rejects(analyzePracticeConversation(chat, exercises[0][0],
    async () => reply({ ...complete, questionText: '@m1.s1' })), { code: 'AI_EVIDENCE_REFERENCE_INVALID' });
  await assert.rejects(analyzePracticeConversation(chat, exercises[0][0],
    async () => reply({ ...complete, questionText: 999 })), { code: 'AI_EVIDENCE_REFERENCE_UNKNOWN' });
});

test('feedback selection is a segment, even when its id differs from message position', async () => {
  const [exercise, question, answer, repeat] = exercises[0];
  const chat = makeChat(question, answer, repeat);
  chat[0].text='Practice today.\n'+question;
  const result=await analyzePracticeConversation(chat,exercise,async()=>reply({
    confidence:.97,matched:true,completed:true,questionText:2,answerQuote:3,feedbackQuote:4,repeatQuote:5
  }));
  assert.deepEqual(result.completedTurns,[[1,2,3,4]]);
});

test('same message can finish feedback and open a new question, never certify its answer as a repeat',async()=>{
  const chat=makeChat('Tell me about your hometown.','My town has many temples.','My mother is an English teacher.');
  chat[2].text='Good use of the present tense.\n### Question 2\nWhat does your mother do?';
  const partial={confidence:.96,completed:false,matched:true,review:{status:'missing',next:'repeat'},questionText:1,answerQuote:2,feedbackQuote:3};
  const check=payload=>analyzePracticeConversation(chat,'S-V',async()=>reply(payload));
  assert.equal((await check(partial)).missingStep,'repeat');
  await assert.rejects(check({...partial,feedbackQuote:5}),{code:'PRACTICE_PROGRESS_INVALID'});
  await assert.rejects(check({...complete,feedbackQuote:3,repeatQuote:6}),{code:'PRACTICE_QUESTION_CHANGED'});
});

test('opening tutor instructions are not evidence and do not shift original positions',async()=>{
  const [exercise,question,answer,repeat]=exercises[0];
  const setup={role:'user',text:'Bạn là một gia sư IELTS Speaking chuyên nghiệp. '+'EXAMPLE_ONLY '.repeat(100)};
  const chat=[setup,...makeChat(question,answer,repeat)];
  const result=await analyzePracticeConversation(chat,exercise,async(_,opts)=>{
    const {prompt}=JSON.parse(opts.body);
    assert.doesNotMatch(prompt,/EXAMPLE_ONLY/);
    assert.match(prompt,/\[2\] assistant/);
    return reply({matched:true,completed:true,confidence:.95,questionText:1,answerQuote:2,feedbackQuote:3,repeatQuote:4});
  });
  assert.deepEqual(result.completedTurns,[[2,3,4,5]]);
  assert.ok(chat[0].text.includes('EXAMPLE_ONLY'));
});
