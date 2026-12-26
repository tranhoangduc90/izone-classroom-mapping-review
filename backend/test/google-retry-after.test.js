import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSpeakingProgressGoogle} from '../src/speaking-progress-google.js';
import {homeworkRetrySeconds} from '../src/google-retry-after.js';

test('Speaking preserves a longer Google delay and never shortens queue backoff', async () => {
  const now = Date.UTC(2026,11,26);
  const google = createSpeakingProgressGoogle({credentials:{},call:async url=>
    url.startsWith('https://oauth2.googleapis.com/') ? Response.json({access_token:'fake',expires_in:600})
      : new Response(null,{status:429,headers:{'Retry-After':'185'}})});
  await assert.rejects(google.get('fakeDoc'), error=>{
    assert.equal(error.message,'DOC_HTTP_429');
    assert.equal(homeworkRetrySeconds(60,error.retryAfter,now),185);
    return true;
  });
  assert.equal(homeworkRetrySeconds(60,new Date(now+185000).toUTCString(),now),185);
  for(const header of ['185','0','invalid',undefined]){
    assert.equal(homeworkRetrySeconds(300,header,now),300);
  }
});
