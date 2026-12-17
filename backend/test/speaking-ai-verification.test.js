import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchSpeakingEvidence,withSpeakingEvidenceDiagnostics} from '../src/speaking-ai-verification.js';
import {checkSubmission} from '../src/speaking-checker.js';
import {analyzePracticeConversation,runPracticeCheckJob} from '../src/speaking-practice-worker.js';
import {progressPayload, planProgressWrite, verifyProgressWrite} from '../src/speaking-progress-docs.js';
import {analyzeChatbotCompletion} from '../src/speaking-completion-policy.js';
import {bindFixtureReferences} from '../test-support/speaking-reference-fixture.js';

// Dữ liệu giả tại ranh giới AI thật: bắt dẫn chứng sai, sửa hữu hạn và giữ luật bài.
const url='https://chatgpt.com/share/11111111-1111-4111-8111-111111111111';
const messages=[],completed=[];
for(const stage of ['opening','before','during','after']){
 const q=messages.length+1;
 messages.push({role:'assistant',text:`Practise the ${stage} stage with these expressions.`},
  {role:'user',text:[1,2,3].map(n=>`My ${stage} complete practice sentence ${n}.`).join('\n')},
  {role:'assistant',text:'Here is feedback on your three sentences.'});
 completed.push({stage,questionMessage:q,questionText:`@m${q}.s1`,answers:[1,2,3].map(n=>({message:q+1,quote:`@m${q+1}.s${n}`})),feedbackMessage:q+2});
}
async function fixture(t,responses){
 const original=globalThis.fetch;const calls=[];
 globalThis.fetch=async(_url,options)=>{
  calls.push(JSON.parse(options.body));
  assert.ok(responses.length,'unexpected extra AI request');
  return Response.json({text:JSON.stringify(bindFixtureReferences(responses.shift(),calls.at(-1).prompt))});
 };
 t.after(()=>{globalThis.fetch=original;});
 const run=()=>checkSubmission({section:'story_sequence',url,minimum:1},{readShare:async()=>({source:'fixture',messages})});
 return {calls,run};
}
test('AI references are resolved to server-owned text and all original stages still pass',async t=>{
 const f=await fixture(t,[{confidence:0.95,completed}]);
 const result=await f.run();
 assert.equal(result.kind,'pass');assert.equal(result.count,1);assert.equal(result.completedTurns.length,4);
 assert.equal(f.calls.length,1);
});
test('a malformed AI quote gets one corrective request before producing a verified verdict',async t=>{
 const wrong=structuredClone(completed);wrong[0].questionText='This paraphrase does not occur in the chat';
 const f=await fixture(t,[{confidence:0.95,completed:wrong},{confidence:0.95,completed}]);
 assert.equal((await f.run()).kind,'pass');assert.equal(f.calls.length,2);
});
test('source references cannot move an answer to a different message or role',async t=>{
 const wrong=structuredClone(completed);wrong[0].answers[0].quote='@m1.s1';
 const f=await fixture(t,[{confidence:0.95,completed:wrong},{confidence:0.95,completed:wrong}]);
 assert.equal((await f.run()).kind,'error');assert.equal(f.calls.length,2);
});
test('valid incomplete work remains incomplete and does not request an AI repair',async t=>{
 const f=await fixture(t,[{confidence:0.95,completed:completed.slice(0,3)}]);
 assert.equal((await f.run()).kind,'blocked');assert.equal(f.calls.length,1);
});
test('unknown source references remain a technical error after the bounded repair',async t=>{
 const wrong=structuredClone(completed);wrong[0].questionText='@m999.s1';
 const f=await fixture(t,[{confidence:0.95,completed:wrong},{confidence:0.95,completed:wrong}]);
 assert.equal((await f.run()).kind,'error');assert.equal(f.calls.length,2);
});
test('an invalid repeat before feedback can be corrected to incomplete without granting credit',async()=>{
 const chat=[{role:'assistant',text:'Do you like reading?'},{role:'user',text:'I like reading every evening.'},{role:'assistant',text:'Please improve this answer.'}];
 const replies=[{confidence:.95,matched:true,completed:true,questionMessage:1,questionText:'@m1.s1',answerMessage:2,answerQuote:'@m2.s1',feedbackMessage:3,repeatMessage:2,repeatQuote:'@m2.s1'},
   {confidence:.95,matched:true,completed:false}];
 let calls=0;
 const result=await analyzePracticeConversation(chat,'Luyện đọc',async(_url,options)=>{
  calls++;return Response.json({text:JSON.stringify(bindFixtureReferences(replies.shift(),JSON.parse(options.body).prompt))});
 });
 assert.equal(calls,2);assert.equal(result.completed,false);
});
test('a numeric choice from an older snapshot at the same position is rejected',async t=>{
 let foreign;
 await fetchSpeakingEvidence('https://fixture.invalid',{body:JSON.stringify({prompt:'fixture'})},{
   messages:[{role:'assistant',text:'A different question.'},...messages.slice(1)],
   requireReferences:true,numberedReferences:true,derivePositions:true,
   call:async(_,opts)=>{
     foreign=bindFixtureReferences({questionText:'@m1.s1'},JSON.parse(opts.body).prompt).questionText;
     return Response.json({text:JSON.stringify({questionText:foreign})});
   }
 });
 assert.ok(Number.isSafeInteger(foreign));
 const wrong=structuredClone(completed);wrong[0].questionText=foreign;
 const f=await fixture(t,[{confidence:0.95,completed:wrong},{confidence:0.95,completed:wrong}]);
 const result=await f.run();
 assert.equal(result.kind,'error');assert.equal(result.errorCode,'AI_EVIDENCE_REFERENCE_UNKNOWN');
 assert.match(f.calls[1].prompt,/AI_EVIDENCE_REFERENCE_UNKNOWN/);
});
test('completion output missing confidence is repaired, without inventing a confidence or completion',async()=>{
 const chat=[{role:'assistant',text:'Bạn đã hoàn thành bước 1; tiếp theo còn phần luyện tự do.'}];
 const replies=[{completed:false},{completed:false,confidence:.95}];let calls=0;
 const result=await analyzeChatbotCompletion(chat,'Luyện đọc',async()=>{calls++;return Response.json({text:JSON.stringify(replies.shift())});});
 assert.equal(calls,2);assert.equal(result.completed,false);assert.equal(result.confidence,.95);
});

test('supplemental prompts publish numbered evidence by role instead of scoped strings',async()=>{
  const messages=[
    {role:'assistant',text:'What do you do to stay healthy?'},
    {role:'user',text:'I walk every morning because it gives me more energy.'},
    {role:'assistant',text:'Good. Add a concrete example from your routine.'},
    {role:'user',text:'I walk every morning. For example, I take a long walk before work.'}
  ];
  const result=await analyzePracticeConversation(messages,'Luyện nói',async(_url,options)=>{
    const {prompt}=JSON.parse(options.body);
    assert.doesNotMatch(prompt, /"@m[0-9]+[.]s[0-9]+"/);
    return Response.json({text:JSON.stringify(bindFixtureReferences({
      confidence:0.95,matched:true,completed:true,questionMessage:1,questionText:'@m1.s1',
      answerMessage:2,answerQuote:'@m2.s1',feedbackMessage:3,repeatMessage:4,repeatQuote:'@m4.s1'
    },prompt))});
  });
  assert.equal(result.completed,true);
});

test('an explicit incomplete supplemental result with unusable references is persisted without a retry', async () => {
  const conversation = { source: 'fixture', messages: [
    { role: 'assistant', text: 'What do you do to stay healthy?' },
    { role: 'user', text: 'I walk in the park every morning.' },
    { role: 'assistant', text: 'Add one benefit to your answer.' }
  ] };
  let providerCalls = 0;
  const failCodes = [];
  const completedChecks = [];
  const service = {
    async completePracticeCheck(result) {
      completedChecks.push(result);
      return { status: result.qualityPassed ? 'accepted' : 'rejected' };
    },
    async failPracticeCheckJob(result) { failCodes.push(result.errorCode); }
  };
  const outcome = await runPracticeCheckJob(service, {
    job_id: 'practice-fixture', share_url: url, exercise_id: 'walking', exercise_title: 'Hobbies'
  }, {
    readShare: async () => conversation,
    analyze: (messages, title) => analyzePracticeConversation(messages, title, async () => {
      providerCalls++;
      return Response.json({ text: JSON.stringify({
        confidence: 0.95, matched: true, completed: false,
        questionMessage: 1, questionText: '@m1.s1', answerQuote: 'I walk in the park.', repeatQuote: ''
      }) });
    }),
    analyzeCompletion: async () => ({ completed: false, confidence: 0.95 })
  });
  assert.deepEqual(outcome, { status: 'rejected' });
  assert.equal(providerCalls, 1);
  assert.deepEqual(failCodes, []);
  assert.equal(completedChecks.length, 1);
  assert.equal(completedChecks[0].qualityPassed, false);
  assert.equal(completedChecks[0].questionCount, 0);
  assert.equal(completedChecks[0].matchedExerciseId, 'walking');
  assert.deepEqual(completedChecks[0].evidence.completedTurns, []);
});

test('supplemental verdicts still require valid flags and evidence before accepting', async () => {
  const messages = [
    { role: 'assistant', text: 'What do you do to stay healthy?' },
    { role: 'user', text: 'I walk in the park every morning.' },
    { role: 'assistant', text: 'Add one benefit to your answer.' },
    { role: 'user', text: 'I walk in the park every morning to get more exercise.' }
  ];
  const claimedCompletion = {
    confidence: 0.95, matched: true, completed: true,
    questionMessage: 1, questionText: '@m1.s1', answerMessage: 2, answerQuote: '@m2.s1',
    feedbackMessage: 3, repeatMessage: 4, repeatQuote: '@m4.s1'
  };
  for (const [proposal, code] of [
    [{ ...claimedCompletion, repeatQuote: '' }, 'AI_EVIDENCE_REFERENCE_INVALID'],
    [{ ...claimedCompletion, repeatQuote: undefined }, 'PRACTICE_AI_EVIDENCE_INVALID'],
    [{ ...claimedCompletion, repeatQuote: 999_999 }, 'AI_EVIDENCE_REFERENCE_UNKNOWN'],
    [{ completed: false, matched: 'true', confidence: 0.95 }, 'PRACTICE_AI_UNCERTAIN'],
    [{ completed: 'false', matched: true, confidence: 0.95 }, 'PRACTICE_AI_UNCERTAIN'],
    [{ completed: false, matched: true }, 'PRACTICE_AI_UNCERTAIN']
  ]) {
    await assert.rejects(analyzePracticeConversation(messages, 'Hobbies', async (_url, options) => {
      const { prompt } = JSON.parse(options.body);
      return Response.json({ text: JSON.stringify(bindFixtureReferences(proposal, prompt)) });
    }), { code });
  }
});


test('stringified numeric choice requires correction to a JSON number', async t => {
  const original=globalThis.fetch;
  let calls=0;
  globalThis.fetch=async (_url,options)=>{
    calls++;
    const {prompt}=JSON.parse(options.body);
    const bound=bindFixtureReferences({confidence:0.95,completed},prompt);
    if(calls===1) bound.completed[0].questionText='  '+bound.completed[0].questionText+'\n';
    return Response.json({text:JSON.stringify(bound)});
  };
  t.after(()=>{globalThis.fetch=original;});
  const result=await checkSubmission({section:'story_sequence',url,minimum:1},{readShare:async()=>({source:'fixture',messages})});
  assert.equal(result.kind,'pass');
  assert.equal(calls,2);
});

test('a rejected practice question guides the existing repair to a different complete turn and logs its position', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const messages = [
    { role: 'assistant', text: 'What do you do on weekends?' },
    { role: 'user', text: 'I go hiking with my sister every Saturday.' },
    { role: 'assistant', text: 'Add the reason you go hiking.' },
    { role: 'user', text: 'I go hiking with my sister every Saturday because it helps us relax.' },
    { role: 'assistant', text: 'Bạn thường đi đâu vào cuối tuần?' },
    { role: 'user', text: 'We usually go to a quiet park near our house.' },
    { role: 'assistant', text: 'Add what you like about that park.' },
    { role: 'user', text: 'We usually go to a quiet park because there are plenty of trees.' }
  ];
  const complete = [];
  const failed = [];
  const prompts = [];
  const result = await runPracticeCheckJob({
    async completePracticeCheck(data) { complete.push(data); return { status: 'accepted' }; },
    async failPracticeCheckJob(data) { failed.push(data); },
  }, { job_id: 'practice-fixture', link_id: 'fixture-link', part: 'practice_1', attempts: 0,
    share_url: url, exercise_id: 'fluency', exercise_title: 'Hobbies' }, {
    readShare: async () => ({ source: 'fixture', messages }),
    analyze: (input, title) => analyzePracticeConversation(input, title, async (_url, options) => {
      const { prompt } = JSON.parse(options.body);
      prompts.push(prompt);
      const repair = prompt.split('SỬA PHẢN HỒI TRƯỚC:')[1] || '';
      const q = /tin số 5/.test(repair) && /tìm một chu trình khác trong cùng hội thoại/i.test(repair) ? 1 : 5;
      const response = { confidence: .95, matched: true, completed: true,
        questionMessage: q, questionText: '@m' + q + '.s1',
        answerMessage: q + 1, answerQuote: '@m' + (q + 1) + '.s1', feedbackMessage: q + 2,
        repeatMessage: q + 3, repeatQuote: '@m' + (q + 3) + '.s1' };
      return Response.json({ text: JSON.stringify(bindFixtureReferences(response, prompt)) });
    }),
    analyzeCompletion: async () => ({ completed: false, confidence: .95 }),
  });
  assert.deepEqual(result, { status: 'accepted' });
  assert.equal(prompts.length, 2);
  assert.deepEqual(failed, []);
  assert.equal(complete.length, 1);
  assert.equal(complete[0].checkJobId, 'practice-fixture');
  assert.equal(complete[0].questionCount, 1);
  assert.deepEqual(complete[0].evidence.completedTurns, [[1, 2, 3, 4]]);
  for (const independent of [true, false]) {
    const documentId = independent ? 'independent-fixture-doc' : 'legacy-fixture-doc';
    const assignmentCode = '67-speaking-fixture';
    const tabId = 't.0';
    const payload = progressPayload({
      parts: [{ part_key: 'freestyle' }], requiredPracticeCount: 1, assignmentCode, documentId, independent,
      links: [{ kind: 'practice', slot: 1, status: 'accepted', question_count: complete[0].questionCount }],
    });
    const row = { document_id: documentId, tab_id: tabId, assignment_code: assignmentCode, payload, last_text: '', last_link: '' };
    const cell = elements => ({ content: [{ paragraph: { elements } }] });
    const heading = cell([{ textRun: { content: 'TÌNH TRẠNG NỘP BÀI SPEAKING\n' } }]);
    const document = elements => ({
      documentId, revisionId: 'fixture-revision', tabs: [{ tabProperties: { tabId },
        documentTab: { body: { content: [
          { paragraph: { elements: [{ textRun: { content: assignmentCode + '\n' } }] } },
          { table: { tableRows: [{ tableCells: [heading] }, { tableCells: [cell(elements)] }] } },
        ] } },
      }],
    });
    const before = document([{ startIndex: 100, endIndex: 101, textRun: { content: '\n' } }]);
    const plan = planProgressWrite(before, row);
    assert.equal(plan.revisionId, 'fixture-revision');
    assert.equal(plan.requests.filter(r => r.insertText).length, 1);
    const inserted = plan.requests.find(r => r.insertText).insertText;
    const hyperlink = plan.requests.find(r => r.updateTextStyle?.textStyle?.link).updateTextStyle;
    assert.equal(inserted.location.tabId, tabId);
    assert.equal(hyperlink.range.tabId, tabId);
    assert.equal(hyperlink.textStyle.link.url, payload.link);
    assert.equal(new URL(payload.link).searchParams.get('documentId'), documentId);
    assert.match(inserted.text, /Bổ trợ 1: đã xác nhận/);
    const linkStart = hyperlink.range.startIndex - inserted.location.index;
    const linkEnd = hyperlink.range.endIndex - inserted.location.index;
    const run = (from, to, textStyle) => ({ startIndex: 100 + from, endIndex: 100 + to,
      textRun: { content: (inserted.text + '\n').slice(from, to), textStyle } });
    const readBack = document([
      run(0, linkStart), run(linkStart, linkEnd, { link: hyperlink.textStyle.link }), run(linkEnd, inserted.text.length + 1),
    ]);
    assert.equal(verifyProgressWrite(readBack, row), true);
    assert.equal(planProgressWrite(readBack, row).requests.length, 0);
    assert.throws(() => planProgressWrite({ ...before, documentId: 'wrong-doc' }, row), /DOC_IDENTITY_MISMATCH/);
  }
  assert.deepEqual(warn.mock.calls.map(call => JSON.parse(call.arguments[0])), [{
    event: 'speaking_evidence_validation_failed', version: 2, jobId: 'practice-fixture',
    linkId: 'fixture-link', part: 'practice_1', jobAttempt: 0, field: 'questionText',
    reason: 'practice_question_shape_unverified', messagePosition: 5,
    code: 'PRACTICE_QUESTION_UNVERIFIED', responseAttempt: 1, referenceMode: 'numbered',
  }]);
});


test('general checks request a bounded correction for the wrong speaker position', async t => {
  const chat = [
    {role:'assistant',text:'What do you do on weekends?'},
    {role:'user',text:'I try to stay active on weekends.'},
    {role:'assistant',text:'Please mention which activity.'},
    {role:'user',text:'I go hiking on Saturdays to stay active.'},
  ];
  const calls = [];
  const observed = [];
  const valid = {questionMessage:1,answerMessage:2,feedbackMessage:3,repeatMessage:4};
  t.mock.method(globalThis,'fetch',async (_url, options) => {
    const {prompt}=JSON.parse(options.body);
    calls.push(prompt);
    const value=calls.length===1 ? {...valid,feedbackMessage:4} : valid;
    return Response.json({text:JSON.stringify({confidence:.95,completed:[value]})});
  });
  const outcome=await withSpeakingEvidenceDiagnostics(d=>observed.push(d),()=>checkSubmission({
    section:'freestyle',url,minimum:1,
  },{readShare:async()=>({messages:chat})}));
  assert.equal(outcome.kind,'pass');
  assert.equal(calls.length,2);
  assert.match(calls[1],/feedbackMessage/);
  assert.equal(observed[0].field,'feedbackMessage');
  assert.equal(observed[0].messagePosition,4);
});


test('a supported IELTS instruction starts a turn but a response to the next numbered question does not finish it', async t => {
  for (const switchQuestion of [false,true]) {
    await t.test(switchQuestion?'another question':'same question', async () => {
      const chat = [
        {role:'assistant',text:switchQuestion?'What is your hometown like?':'Tell me about your hometown.'},
        {role:'user',text:'I live near the river.'},
        {role:'assistant',text:switchQuestion?'Good. Add a reason.\n### Question 2 – Travel\nWhere do you go on holiday?':'Please explain why you like living there.'},
        {role:'user',text:switchQuestion?'I usually go to the coast in July.':'I live near the river and like the quiet walking paths.'},
      ];
      const prompts=[];
      const full={confidence:.95,matched:true,completed:true,questionMessage:1,questionText:'@m1.s1',
        answerMessage:2,answerQuote:'@m2.s1',feedbackMessage:3,repeatMessage:4,repeatQuote:'@m4.s1'};
      const outcome=await analyzePracticeConversation(chat,'Mô tả nơi ở',async (_url, options)=>{
        const {prompt}=JSON.parse(options.body);
        prompts.push(prompt);
        const reply=prompts.length===1?full:{confidence:.95,matched:true,completed:false};
        return Response.json({text:JSON.stringify(bindFixtureReferences(reply,prompt))});
      });
      assert.equal(outcome.completed,!switchQuestion);
      assert.equal(prompts.length,switchQuestion?2:1);
      if(switchQuestion)assert.match(prompts[1],/PRACTICE_QUESTION_CHANGED/);
    });
  }
});

test('a reference bound to the wrong message identifies the conflicting positions for one repair', async t => {
  const wrong = structuredClone(completed);
  wrong[0].questionText = '@m4.s1';
  const f = await fixture(t, [
    { confidence: 0.95, completed: wrong },
    { confidence: 0.95, completed },
  ]);
  const diagnostics = [];
  const result = await withSpeakingEvidenceDiagnostics(d => diagnostics.push(d), f.run);
  assert.equal(result.kind, 'pass');
  assert.equal(f.calls.length, 2);
  const repair = f.calls[1].prompt.split('SỬA PHẢN HỒI TRƯỚC:')[1];
  assert.match(repair, /questionText.*tin 4.*questionMessage.*tin 1/);
  assert.match(repair, /không dùng lại cặp/i);
  assert.equal(diagnostics[0].code, 'AI_EVIDENCE_MESSAGE_MISMATCH');
  assert.equal(diagnostics[0].messagePosition, 4);
  assert.equal(diagnostics[0].declaredPosition, 1);
  assert.equal(diagnostics[0].declaredPositionType, 'number');
});

test('repair cannot discard a previously bound reference while fixing another field', async t => {
  const wrong = structuredClone(completed);
  wrong[1].questionText = '@m1.s1';
  const changed = structuredClone(completed);
  changed[0].answers[0].quote = '@m2.s2';
  const f = await fixture(t, [
    { confidence: 0.95, completed: wrong },
    { confidence: 0.95, completed: changed },
  ]);
  const outcome = await f.run();
  assert.equal(outcome.kind, 'error');
  assert.equal(outcome.errorCode, 'AI_EVIDENCE_REPAIR_CHANGED_VALID_REFERENCE');
  assert.equal(f.calls.length, 2);
});

test('mismatched supplemental evidence cannot be rewritten as incomplete by dropping a bound question', async () => {
  const chat = [
    { role: 'assistant', text: 'What do you do on weekends?' },
    { role: 'user', text: 'I like to stay active on weekends.' },
    { role: 'assistant', text: 'Please give a concrete example.' },
    { role: 'user', text: 'I go hiking on Saturdays to stay active.' },
  ];
  const responses = [
    { confidence: 0.95, matched: true, completed: true, questionMessage: 1, questionText: '@m1.s1',
      answerMessage: 2, answerQuote: '@m4.s1', feedbackMessage: 3, repeatMessage: 4, repeatQuote: '@m4.s1' },
    { confidence: 0.95, matched: true, completed: false },
  ];
  let calls = 0;
  const call = async (_url, options) => {
    const prompt = JSON.parse(options.body).prompt;
    return Response.json({ text: JSON.stringify(bindFixtureReferences(responses[calls++], prompt)) });
  };
  await assert.rejects(analyzePracticeConversation(chat, 'Luyện câu trả lời', call),
    { code: 'AI_EVIDENCE_REPAIR_CHANGED_VALID_REFERENCE' });
  assert.equal(calls, 2);
});


test('Doctor evidence remains bound to the original learner message',async()=>{
 const messages=[
  {role:'assistant',text:'What makes commuting difficult?'},
  {role:'user',text:'I cannot always find a bus that reaches my office.'}
 ];
 const result=await fetchSpeakingEvidence('https://example.invalid/fixture',{
  method:'POST',body:JSON.stringify({prompt:'Find one Doctor recommendation.'})
 },{
  messages,requireReferences:true,
  call:async(_url,options)=>{
   const {prompt}=JSON.parse(options.body);
   const result=bindFixtureReferences({evidenceMessage:2,evidenceQuote:'@m2.s1'},prompt);
   return Response.json({text:JSON.stringify(result)});
  },
  validate:value=>assert.equal(value.evidenceQuote,messages[1].text)
 });
 assert.equal(JSON.parse((await result.json()).text).evidenceQuote,messages[1].text);
});

test('bài bổ trợ chỉ nêu thiếu nói lại khi dẫn chứng ba bước đầu có vai và thứ tự đúng', async () => {
  const messages = [
    {role:'assistant',text:'How often do you use the local library?'},
    {role:'user',text:'I visit the library two or three times a month.'},
    {role:'assistant',text:'Please add a reason and give your full answer again.'},
  ];
  const partial={confidence:0.98,matched:true,completed:false,review:{status:'missing',next:'repeat'},
    questionMessage:1,questionText:'@m1.s1',answerMessage:2,answerQuote:'@m2.s1',feedbackMessage:3};
  const call=result=>async(_url,options)=>Response.json({
    text:JSON.stringify(bindFixtureReferences(result,JSON.parse(options.body).prompt))
  });
  assert.equal((await analyzePracticeConversation(messages,'Luyện nói',call(partial))).missingStep,'repeat');
  await assert.rejects(analyzePracticeConversation(messages,'Luyện nói',call({...partial,feedbackMessage:2})),
    {code:'PRACTICE_PROGRESS_INVALID'});
  const incomplete={confidence:0.98,matched:true,completed:false,review:{status:'insufficient_context'}};
  assert.equal((await analyzePracticeConversation(messages,'Luyện nói',call(incomplete))).needsReview,true);
});

test('story evidence derives positions from scoped references when the model omits duplicate indices',async t=>{
 const refs=completed.map(({questionMessage,answers,...entry})=>({
   ...entry,answers:answers.map(({quote})=>({quote}))
 }));
 const f=await fixture(t,[{confidence:0.95,completed:refs}]);
 const result=await f.run();
 assert.equal(result.kind,'pass');
 assert.equal(result.completedTurns.length,4);
 assert.equal(f.calls.length,1);
});

test('supplemental speaking recognizes a revision after feedback explicitly returns to the first question',async()=>{
 const chat=[
   {role:'assistant',text:'Who was your favourite teacher at school, and why did you like him or her?'},
   {role:'user',text:'I really liked my secondary school physics teacher because he made lessons quite interesting. He showed us simple experiments in class.'},
   {role:'assistant',text:'Question 2:\nWhat do you like most about your hometown?'},
   {role:'user',text:'Could you give feedback on my earlier answer?'},
   {role:'assistant',text:'Your first answer was: I really liked my secondary school physics teacher because he made lessons quite interesting. Use a relative clause with who.'},
   {role:'user',text:'I really liked my secondary school physics teacher, who made his lessons engaging with simple experiments.'},
 ];
 let calls=0;
 const outcome=await analyzePracticeConversation(chat,'Mệnh đề quan hệ',async(_url,options)=>{
   calls++;
   const prompt=JSON.parse(options.body).prompt;
   const reply={confidence:.95,matched:true,completed:true,questionMessage:1,questionText:'@m1.s1',
     answerMessage:2,answerQuote:'@m2.s1',feedbackMessage:5,repeatMessage:6,repeatQuote:'@m6.s1'};
   return Response.json({text:JSON.stringify(bindFixtureReferences(reply,prompt))});
 });
 assert.equal(outcome.completed,true);
 assert.deepEqual(outcome.completedTurns,[[1,2,5,6]]);
 assert.equal(calls,1);
});
