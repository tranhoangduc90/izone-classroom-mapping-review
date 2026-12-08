import assert from 'node:assert/strict';
import test from 'node:test';
import {checkHowToSubmission} from '../src/speaking-how-to-checker.js';
import {checkStorySubmission} from '../src/speaking-story-checker.js';
import {checkStoryDetailSubmission} from '../src/speaking-story-detail-checker.js';
import {checkStoryOutcomeSubmission} from '../src/speaking-story-outcome-checker.js';
import {checkObjectSubmission} from '../src/speaking-object-checker.js';
import {checkPersonSubmission} from '../src/speaking-person-checker.js';

const url='https://chatgpt.com/share/352205c6-cd1d-4707-9b39-237c2feaa309';
const snapshot={source:'fixture',messages:[
 {role:'assistant',text:'Em có thể kể lại phần vừa làm dở.'},
 {role:'user',text:'Em muốn đọc lại phần hướng dẫn ở trên.'},
]};
const kinds=[
 ['how_to',checkHowToSubmission,{completed:[]}],
 ['story_context',checkStorySubmission,{completed:[]}],
 ['story_detail',checkStoryDetailSubmission,{completed:[]}],
 ['story_outcome',checkStoryOutcomeSubmission,{completed:[]}],
 ['object_intro',checkObjectSubmission,{rounds:[]}],
 ['person_intro',checkPersonSubmission,{completed:[]}],
];
for (const [section,check,shape] of kinds) {
 test(section+' keeps a partial snapshot in the technical state and labels observed incompletion',async()=>{
  const outcome=context=>check({section,url},{
   readShare:async()=>snapshot,
   analyze:async()=>({confidence:.93,context,...shape}),
   analyzeCompletion:async()=>({completed:false,confidence:.93}),
  });
  const partial=await outcome('insufficient');
  assert.equal(partial.kind,'error');
  assert.equal(partial.errorCode,'SPEAKING_CONTEXT_INSUFFICIENT');
  const observed=await outcome('sufficient');
  assert.equal(observed.kind,'blocked');
 });
}
