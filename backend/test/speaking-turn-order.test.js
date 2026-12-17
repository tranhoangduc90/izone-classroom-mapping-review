import test from 'node:test';
import assert from 'node:assert/strict';
import {practiceTurns,analyzePracticeConversation} from '../src/speaking-practice-worker.js';
import {orderedOutcome} from '../src/speaking-story-outcome-checker.js';
import {checkSubmission} from '../src/speaking-checker.js';

const tutor=text=>({role:'assistant',text}), student=text=>({role:'user',text});
const q=tutor('Bước 3: Thực chiến IELTS Speaking Part 1\nQuestion 1\nWhat do you like to do in the summer?');
const a=student('I like going hiking in distant mountains with my family and exploring peaceful trails near rivers.');
const f=tutor('Great use of action verbs. Please add a detail.\nQuestion 2\nWhat do you buy at the market?');
const other=student('I often buy fresh vegetables, cheese, and bread for lunch.');
const g=tutor('Good examples of food and clear pronunciation.');
const repeat=student('I like going hiking in distant mountains with my family and exploring peaceful trails near rivers every July.');
const confirm=tutor('Lần này bạn đã nói lại câu trả lời thật tốt!');
const chat=[q,a,f,other,g,repeat,confirm];
const verdict=turns=>Response.json({text:JSON.stringify({matched:true,confidence:.93,turns})});
const yes={valid:true,revised:true}, no={valid:true,revised:false};
test('return after another question needs both a strong match and a tutor confirmation',async()=>{
  const turns=practiceTurns(chat);
  assert.equal(turns[0].repeat,6);
  assert.equal(turns[0].feedback,3);
  assert.equal(turns[1].answer,4);
  assert.doesNotMatch(turns[0].comment,/market/);
  assert.deepEqual(practiceTurns(chat.slice(0,6)),[]);
  const r=await analyzePracticeConversation(chat,'verbs',async()=>verdict([yes,no]));
  assert.deepEqual(r.completedTurns,[[1,2,3,6]]);
  assert.equal(r.orderSource,'server');
});
test('a new answer cannot be counted as a repeat, even with a bad model flag',async()=>{
  const r=await analyzePracticeConversation([q,a,f,other,g],'verbs',async()=>verdict([yes,yes]));
  assert.equal(r.completed,false);assert.equal(r.missingStep,'repeat');
});
test('a quote from feedback cannot replace a learner turn',async()=>{
  const r=await analyzePracticeConversation([q,a,f],'verbs',async()=>verdict([yes]));
  assert.equal(r.completed,false);assert.equal(r.missingStep,'repeat');
});
test('explicit return to an earlier answer after asking for clarification',()=>{
  const chat=[q,a,f,student('góp ý lại'),tutor('Góp ý câu trả lời ban đầu. '+a.text),repeat];
  const t=practiceTurns(chat);
  assert.equal(t[0].feedback,5);assert.equal(t[0].repeat,6);
  assert.ok(!practiceTurns([...chat.slice(0,5),other]).some(t=>t.repeat));
});
test('real transcript order is required',()=>{
  assert.ok(!practiceTurns([a,q,f,repeat,confirm]).some(t=>t.repeat));
  assert.equal(practiceTurns([tutor('Ví dụ: What do you like?'),a,f,repeat]).length,0);
});
test('invalid semantic response cannot grant a pass',async()=>{
  await assert.rejects(analyzePracticeConversation(chat,'verbs',async()=>verdict([yes])),{code:'PRACTICE_AI_UNCERTAIN'});
});

const story=[];
for(let i=1;i<=3;i++){
  story.push(tutor('Có hướng dẫn. Câu '+i+' Guided Practice. Actual Outcome '+i),
    student('Tôi tự lý giải vì sao kết quả này dẫn đến bài học '+i),tutor('Hãy viết đầy đủ phần kết.'),
    student('I made a mistake and learned a valuable lesson number '+i));
}
for(let i=1;i<=3;i++)story.push(tutor('Semi-Free Practice '+i),student('I chose to reflect on this value. It taught me how to prepare for challenge '+i));
story.push(tutor('Final challenge. IELTS Speaking Part 2'),student('I decided to put my training into practice and won.'),
  tutor('Explain the lesson bridge'),student('This showed me why patient preparation can lead to success.'),tutor('Good reflection.'));
const input={url:'https://chatgpt.com/share/11111111-1111-4111-8111-111111111111',section:'story_outcome',minimum:1};
const deps=messages=>({readShare:async()=>({messages}),analyzeCompletion:async()=>({completed:false,confidence:1})});
test('server pins eight stages and keeps feedback that simultaneously introduces a new task',async t=>{
  const rows=orderedOutcome(story);
  assert.equal(rows.length,8);
  assert.deepEqual(rows[0].positions,[1,2,4,5]);
  assert.equal(rows[6].positions.at(-1),rows[7].positions[0]);
  const checks=Object.fromEntries(rows.map(x=>[x.stage,true]));
  t.mock.method(globalThis,'fetch',async()=>Response.json({text:JSON.stringify({confidence:.9,checks})}));
  const r=await checkSubmission(input,deps(story));
  assert.equal(r.kind,'pass');assert.equal(r.orderSource,'server');
  checks.free_ending=false;
  assert.equal((await checkSubmission(input,deps(story))).kind,'blocked');
  delete checks.free_ending;
  assert.equal((await checkSubmission(input,deps(story))).kind,'error');
});
test('missing tutor feedback, duplicate evidence and absent lessons cannot complete a structured story',()=>{
  assert.equal(orderedOutcome(story.slice(0,-1)),null);
  const partial=structuredClone(story);
  const duplicate=structuredClone(story);
  duplicate[5].text=duplicate[1].text;
  assert.equal(orderedOutcome(duplicate),null);
  partial[13].text='Only one incomplete response.';
  assert.equal(orderedOutcome(partial),null);
  assert.equal(orderedOutcome(story.slice(4)),null);
});
for(const section of ['story_detail','story_outcome']){
  test(section+' pasted history is not evidence of separate practice turns',async()=>{
    const messages=[student('Earlier work. '.repeat(100)+'Context window full'),tutor('Resume'),student('An edited paragraph.'),tutor('Good.')];
    const r=await checkSubmission({...input,section},deps(messages));
    assert.equal(r.checkCode,'CHECK_REVIEW_REQUIRED');assert.equal(r.countVerified,false);
  });
}

test('an unfinished redundancy drill needs the speaking phase and cannot pass',async()=>{
  const intro=tutor('Hoàn thành bước 1. Lặp từ, lặp ý. Bước 2: Rút gọn câu');
  const messages=[intro,a,tutor('1/3. Câu rút gọn')];
  const check=(m,title)=>analyzePracticeConversation(m,title,async()=>{throw Error('requires semantic review')});
  const result=await check(messages,'Tránh lặp từ / lặp ý');
  assert.equal(result.missingStep,'question');
  assert.equal(result.completed,false);
  await assert.rejects(check(messages,'Verbs'));
  await assert.rejects(check([...messages,q],'Tránh lặp từ / lặp ý'));
});

test('a preview of semi-free practice is not its first assignment',()=>{
  const m=structuredClone(story);
  m[10].text='Hãy viết đoạn kết.\nSau câu này, chúng ta sẽ chuyển sang PHẦN 3 – LUYỆN TẬP BÁN TỰ DO, nơi bạn phải tự chọn bài học.';
  const rows=orderedOutcome(m);
  assert.deepEqual(rows[2].positions,[9,10,12,13]);
  assert.deepEqual(rows[3].positions,[13,14,14,15]);
});

test('a tutor correction can be repeated only after a personal answer and explicit confirmation',async()=>{
  const feedback=tutor('Add the detail about July.\n'+repeat.text+'\nQuestion 2\nWhat do you buy at the market?');
  const receipt=tutor('Bạn đã sử dụng phiên bản nâng cấp của câu trả lời trước.');
  const messages=[q,a,feedback,repeat,receipt];
  const {confirmedRevisions}=await import('../src/speaking-practice-worker.js');
  assert.equal(confirmedRevisions(messages).length,1);
  const r=await analyzePracticeConversation(messages,'verbs',async()=>verdict([yes]));
  assert.deepEqual(r.completedTurns,[[1,2,3,4]]);
  for(const bad of [messages.slice(0,-1),[q,a,feedback,repeat,g],[q,repeat,feedback,repeat,receipt],
    [tutor(q.text+'\n'+a.text),a,feedback,repeat,receipt],[q,a,f,repeat,receipt],
    [q,a,tutor(f.text+'\n'+repeat.text),repeat,receipt]]){
    assert.equal(confirmedRevisions(bad).length,0);
  }
});
