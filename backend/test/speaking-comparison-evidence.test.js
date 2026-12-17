import test from 'node:test';
import assert from 'node:assert/strict';
import { checkComparisonSubmission } from '../src/speaking-comparison-checker.js';
import { withSpeakingEvidenceDiagnostics } from '../src/speaking-ai-verification.js';

function fixture() {
  const messages=[],completed=[];
  for (const stage of ['guided','free']) {
    for (const number of [1,2,3]) {
      const start=messages.length+1;
      const question='How do you compare activity '+number+' in the '+stage+' stage?';
      messages.push({role:'assistant',text:question},{role:'user',text:'People practise more at home than at school.'});
      const row={stage,stageEvidenceMessage:start,questionMessage:start,questionText:question,
        answerMessage:start+1};
      if (stage==='free') {
        messages.push({role:'user',text:'I compared the number of daily practice sessions.'},
          {role:'assistant',text:'That comparison is supported.'});
        row.reflectionMessage=start+2;
        row.feedbackMessage=start+3;
      }
      completed.push(row);
    }
  }
  return {messages,completed};
}

for (const section of ['comparison_direct','comparison_extended']) {
  test(section+' repairs a bad reflection and still requires all three per stage',async t=>{
    const {messages,completed}=fixture();
    const observed=[],calls=[];
    t.mock.method(globalThis,'fetch', async (_url, options)=>{
      const {prompt}=JSON.parse(options.body);
      calls.push(prompt);
      const candidates=structuredClone(completed);
      if(calls.length===1) {
        candidates[3].reflectionMessage=candidates[3].feedbackMessage;
      }
      if(calls.length===3)candidates.pop();
      return Response.json({text:JSON.stringify({confidence:.95,completed:candidates})});
    });
    const run=()=>checkComparisonSubmission({section,url:'https://chatgpt.com/share/11111111-1111-4111-8111-111111111111'},
      {readShare:async()=>({source:'fixture',messages})});
    const accepted=await withSpeakingEvidenceDiagnostics(d=>observed.push(d),run);
    assert.equal(accepted.kind,'pass');
    assert.deepEqual(accepted.stageCounts,{guided:3,free:3});
    assert.equal(calls.length,2);
    assert.match(calls[1],/reflectionMessage/);
    assert.equal(observed[0].field,'reflectionMessage');
    const incomplete=await run();
    assert.equal(incomplete.kind,'blocked');
    assert.deepEqual(incomplete.stageCounts,{guided:3,free:2});
    assert.equal(calls.length,3);
  });
}
test('So sánh chuyển lỗi kỹ thuật khi thiếu ngữ cảnh, giữ ngưỡng 3+3', async () => {
  const {messages,completed}=fixture();
  const partial=completed.slice(0,-1);
  const input={section:'comparison_extended',url:'https://chatgpt.com/share/11111111-1111-4111-8111-111111111111'};
  const run=context=>checkComparisonSubmission(input,{
    readShare:async()=>({messages}),analyzeComparison:async()=>({context,completed:partial,confidence:0.98}),
  });
  assert.equal((await run('insufficient')).errorCode,'COMPARISON_CONTEXT_INSUFFICIENT');
  assert.deepEqual((await run('sufficient')).stageCounts,{guided:3,free:2});
});

test('question ids bind to the original assistant message only',async t=>{
  const {messages,completed}=fixture();
  const {analyzeComparison}=await import('../src/speaking-comparison-checker.js');
  let id=1;
  t.mock.method(globalThis,'fetch',async()=>Response.json({text:JSON.stringify({confidence:.95,completed:[{...completed[0],questionText:id}]})}));
  assert.equal((await analyzeComparison('comparison_direct',messages)).completed[0].questionText,completed[0].questionText);
  id=2;
  await assert.rejects(analyzeComparison('comparison_direct',messages),{code:'AI_EVIDENCE_INVALID'});
});
