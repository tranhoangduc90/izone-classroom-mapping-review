import test from 'node:test';
import assert from 'node:assert/strict';
import {joinSpeakingShares,checkSpeakingSegments} from '../src/speaking-share-reader.js';
import {parseSpeakingShareUrl} from '../src/speaking-homework.js';
import {conversationSnapshot} from '../src/speaking-conversation-snapshot.js';
const link=n=>'https://chatgpt.com/share/'+String(n).padStart(32,'0');
const user=text=>({role:'user',text}),bot=text=>({role:'assistant',text});
const prompt='Now explain exactly what you saw when you reached the top of the mountain.';
const a={messages:[user('I hiked alone yesterday.'),bot(prompt)]};
const b={messages:[user('Tiếp tục từ đây: '+prompt),bot('Tell me more.'),user('I saw clouds moving across the valley.'),bot('Great. Now tell me how you felt about the walk down the mountain.') ]};
const c={messages:[user(b.messages.at(-1).text),bot('Continue please.'),user('I was sad to leave.'),bot('Thank you.')]};
test('normalize each share and refuse duplicates or private links',()=>{
  assert.equal(parseSpeakingShareUrl(link(1)+'?x=1\n'+link(2)).url,link(1)+' '+link(2));
  for(const list of [[link(1),link(1)+'?x=2'],[link(1),'https://chatgpt.com/c/test'],[1,2,3,4].map(link)])
    assert.throws(()=>parseSpeakingShareUrl(list.join(' ')));
});
test('real roles retained, context removed and checkpoint fingerprints stable',()=>{
  const joined=joinSpeakingShares([a,b,c]);
  assert.equal(joined.messages.length,8);
  assert.equal(joined.continuation[0].fingerprint,conversationSnapshot(a).fingerprint);
  assert.deepEqual(joined.continuation.map(x=>x.begin),[1,3,6]);
  assert.equal(joined.messages[3].text,b.messages[2].text);
});
test('reverse order, copy of model, missing original, time reversal and unrelated links fail',()=>{
  for(const parts of [[b,a],[a,c],[a,a],[a,{messages:b.messages.slice(0,2)}],
    [a,{messages:[user(prompt),bot(prompt),user(prompt),bot('OK')]}],
    [{messages:[user('Context window full'),bot(prompt)]},b],
    [{messages:[a.messages[0],{...a.messages[1],create_time:50}]},{messages:[{...b.messages[0],create_time:10},...b.messages.slice(1)]}]])
    assert.throws(()=>joinSpeakingShares(parts),{code:'SHARE_CONTINUATION_INVALID'});
});
test('no stitching across image, independently complete segment allowed',async()=>{
  const isolated=joinSpeakingShares([{segments:[a,b]},c]);
  assert.equal(isolated.messages,undefined);
  const winner=await checkSpeakingSegments(isolated,async s=>({pass:s===c}),r=>r.pass);
  assert.equal(winner.verifiedSegment,3);
});
import {runPracticeCheckJob} from '../src/speaking-practice-worker.js';
test('practice checks the actual reply across links and never accepts context alone',async()=>{
  for(const completed of [true,false]){
    let saved;
    const answer=joinSpeakingShares([a,b]);
    await runPracticeCheckJob({completePracticeCheck:async data=>(saved=data)},
      {job_id:'fixture',share_url:link(1)+' '+link(2),exercise_id:'exercise',exercise_title:'practice'},
      {readShare:async()=>answer,analyze:async messages=>{
        assert.equal(messages.length,5);
        return {matched:true,completed};
      },analyzeCompletion:async()=>assert.fail('completion shortcut')});
    assert.equal(saved.qualityPassed,completed);
    assert.deepEqual(saved.evidence.continuation,answer.continuation);
    assert.equal(saved.snapshot.fingerprint,conversationSnapshot(answer).fingerprint);
  }
});
