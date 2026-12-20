import test from 'node:test';
import assert from 'node:assert/strict';
import {joinSpeakingShares} from '../src/speaking-share-reader.js';

const prompt='Identify the key words and try making a natural opening sentence about your free time.';
const menu='\n\n---\n\nNếu bạn muốn, tôi có thể:\n\n- Thử một câu\n- Tìm ví dụ\n- Phân tích từ khóa';
const user=text=>({role:'user',text}), bot=text=>({role:'assistant',text});
const a={messages:[user('Start.'),bot(prompt+menu)]};
const b={messages:[user('Continue: '+prompt),bot('Your turn.'),user('I usually go swimming.'),bot('Well done.')]};
test('Match tutor reply before Share suggestions without editing stored evidence',()=>{
  const joined=joinSpeakingShares([a,b]);
  assert.equal(joined.messages_count,5);
  assert.equal(joined.messages[1].text,prompt+menu);
});
test('Reject just suggestions, missing practice, reversed order and ordinary trailing text',()=>{
  for(const pair of [[a,{messages:[user(menu),...b.messages.slice(1)]}],[a,{messages:b.messages.slice(0,2)}],[b,a],
    [{messages:[user('Start.'),bot(prompt+menu+'\nA different task follows.')]},b]])
    assert.throws(()=>joinSpeakingShares(pair),{code:'SHARE_CONTINUATION_INVALID'});
});