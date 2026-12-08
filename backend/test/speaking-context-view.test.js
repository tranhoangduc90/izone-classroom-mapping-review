import assert from 'node:assert/strict';
import test from 'node:test';
import {speakingCheckView} from '../src/speaking-check-retry.js';

test('Both Share views keep the link and present technical context after the current check ends',()=>{
 for (const statusKey of ['status','check_status']) {
  const link={id:'fixture-link',[statusKey]:'pending',share_url:'fixture-url',evidence:{}};
  const job={status:'review',last_error:'COMPARISON_CONTEXT_INSUFFICIENT'};
  const view=speakingCheckView(link,job,statusKey);
  assert.equal(view[statusKey],'rejected');
  assert.equal(view.check_code,'CHECK_REVIEW_REQUIRED');
  assert.equal(view.share_url,link.share_url);
  assert.equal(view.retryable,true);
  assert.match(view.evidence.checkMessage,/đủ ngữ cảnh/u);
  assert.equal(speakingCheckView({...link,[statusKey]:'accepted'},job,statusKey).evidence.checkMessage,undefined);
 }
});
