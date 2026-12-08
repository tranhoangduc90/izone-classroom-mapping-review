import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSubmission, validCompleted } from '../src/speaking-checker.js';

const url='https://chatgpt.com/share/12121212-1212-4121-8121-121212121212';
const question='Why do people exercise?';
const messages=[
 {role:'assistant',text:question},
 {role:'user',text:'They exercise because it helps them sleep.'},
 {role:'assistant',text:'Feedback: add an example of someone who sleeps better after exercise.'},
 {role:'assistant',text:question},
 {role:'user',text:'Some exercise to reduce stress.'},
 {role:'assistant',text:'Feedback: say what kind of stress is reduced.'},
];
const first={questionMessage:1,questionText:question,answerMessage:2,feedbackMessage:3};
const repeated={questionMessage:4,questionText:question,answerMessage:5,feedbackMessage:6};
const badRole={...first,feedbackMessage:5};

test('L5 review keeps the three-turn rule, checks roles, and deduplicates questions',()=>{
 assert.deepEqual(validCompleted('review_clarify_middle',messages,[first,repeated,badRole]),[{positions:[1,2,3],category:''}]);
});

test('L6 reason-action uses an attempted answer without requiring feedback',async()=>{
 const result=await checkSubmission({section:'reason_action',url,minimum:1},{
  readShare:async()=>({messages:messages.slice(0,2)}),
  analyze:async()=>({confidence:.95,completed:[first]}),
 });
 assert.equal(result.kind,'pass');
 assert.deepEqual(result.completedTurns,[[1,2]]);
});

test('L6 benefit-harm accepts a valid link with a zero minimum without a model call',async()=>{
 const shouldNotCall=async()=>{throw Error('LINK_ONLY_UNEXPECTED_CALL');};
 const result=await checkSubmission({section:'benefit_harm',url,minimum:0},{
  readShare:shouldNotCall,analyze:shouldNotCall,analyzeCompletion:shouldNotCall,
 });
 assert.equal(result.kind,'pass');
 assert.equal(result.count,0);
 assert.equal(result.source,'link_only');
});
