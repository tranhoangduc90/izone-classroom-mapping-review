import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCompletion} from '../src/speaking-completion-policy.js';
const quote='Xong phần 1.';
const proof={completed:true,matched:true,confidence:.99,scope:'whole_practice',message:1,quote};
for(const [suffix,stillRequired] of [
 ['Phần 2 part 1. phần 3',true],
 ['1. Phần 1\n# Tổng kết cả bài\n1. Phần 2 luyện\nĐã thực hành tốt.',false],
 ['## Tổng kết cả bài\nPhần 2 luyện\nĐã thực hành tốt.',false],
 ['## Tổng kết cả bài\nCâu hỏi trước?\nPhần 2 luyện\nĐã thực hành tốt.',false]
])test(suffix,()=>{
 const verify=()=>validateCompletion([{role:'assistant',text:quote+'\n'+suffix}],proof);
 if(stillRequired)assert.throws(verify,/COMPLETION_STEP_ONLY/);
 else assert.equal(verify().quote,quote);
});
test('Indented two-digit agenda item with an unanswered task is not a recap',()=>{
 const text=quote+'\n  ##  12.  Bước4: Thực hành Part 3\nWhich job would you choose?';
 assert.throws(()=>validateCompletion([{role:'assistant',text}],proof),/COMPLETION_STEP_ONLY/);
});
