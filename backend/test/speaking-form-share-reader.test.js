import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createSpeakingFormShareReader } from '../src/speaking-form-share-reader.js';
import { SHARE_OPENING_ATTACHMENT } from '../src/speaking-share-reader.js';

const token='a'.repeat(44);
const url='https://chatgpt.com/share/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const messages=[
  { role:'assistant',text:'How often do you visit your local library?' },
  { role:'user',text:'I go twice a week after lessons.' },
];
function fixture(readShare) {
  const app=express();
  app.use(express.json());
  app.post('/read',createSpeakingFormShareReader({ token, readShare }));
  return request(app);
}
test('Form Share reader requires its own token and canonicalizes the public Share before reading',async()=>{
  assert.equal(createSpeakingFormShareReader({ token:'' }),null);
  const seen=[];
  const api=fixture(async raw=>{
    seen.push(raw);
    return { messages:[{role:'system',text:'metadata'},...messages], conversationTitle:'Practice', owner:'internal' };
  });
  await api.post('/read').send({url}).expect(401);
  await api.post('/read').set('Authorization','Bearer '+token).send({url:'https://example.org/share/anything'}).expect(422);
  assert.deepEqual(seen,[]);
  const result=await api.post('/read').set('Authorization','Bearer '+token).send({url:url+'?source=fixture'}).expect(200);
  assert.equal(result.headers['cache-control'],'private, no-store');
  assert.deepEqual(seen,[url]);
  assert.deepEqual(result.body,{ conversationTitle:'Practice', messages });
});
test('Form Share ignores preview-only results and returns a distinct code for attachments',async()=>{
  const response=api=>api.post('/read').set('Authorization','Bearer '+token).send({url});
  assert.deepEqual((await response(fixture(async()=>({messages:[]}))).expect(422)).body,
    {code:'FORM_SHARE_TRANSCRIPT_EMPTY'});
  const denied=fixture(async()=>{throw Object.assign(new Error('private response'),{code:SHARE_OPENING_ATTACHMENT});});
  assert.deepEqual((await response(denied).expect(422)).body,{code:SHARE_OPENING_ATTACHMENT});
});
