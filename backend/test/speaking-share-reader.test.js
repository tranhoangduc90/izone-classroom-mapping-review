import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { gzipSync } from 'node:zlib';
import { readSpeakingShare } from '../src/speaking-share-reader.js';

// Dữ liệu giả: một hội thoại có hai lượt; không dùng bài hoặc link học viên thật.
function conversationHtml() {
  const values = [];
  function encode(value) {
    const index = values.length;
    values.push(null);
    if (Array.isArray(value)) values[index] = value.map(encode);
    else if (value && typeof value === 'object') {
      values[index] = Object.fromEntries(Object.entries(value).map(([key, item]) => [`_${encode(key)}`, encode(item)]));
    } else values[index] = value;
    return index;
  }
  encode({ title: 'Fixture conversation', current_node: 'b', mapping: {
    a: { parent: null, message: { id: 'a', author: { role: 'user' }, content: { content_type: 'text', parts: ['Practice answer'] } } },
    b: { parent: 'a', message: { id: 'b', author: { role: 'assistant' }, content: { content_type: 'text', parts: ['Feedback'] } } },
  } });
  return `<!DOCTYPE html><script>window.__reactRouterContext.streamController.enqueue(${JSON.stringify(JSON.stringify(values))});</script>`;
}

async function fixture(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const local = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  const realGet = https.get;
  const calls = { direct: 0, fallback: 0 };
  // Chuyển HTTP thật về loopback; giữ parser/header limits của Node để bắt đúng lỗi.
  globalThis.fetch = (url, options) => {
    if (new URL(url).hostname === 'chatgpt.com') { calls.direct++; return realFetch(local, { ...options, redirect: 'manual' }); }
    calls.fallback++;
    if(calls.fallbackReplies?.length){const reply=calls.fallbackReplies.shift();return Promise.resolve(Response.json(reply.body,{status:reply.status}));}
    return Promise.resolve(calls.fallbackHtml
      ? Response.json({ data: calls.fallbackHtml })
      : new Response('unavailable', { status: 502 }));
  };
  https.get = (_url, options, callback) => { calls.direct++; return http.get(local, options, callback); };
  t.after(async () => { globalThis.fetch = realFetch; https.get = realGet; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return calls;
}

test('reads a real response with 24 KiB headers while the gateway is unavailable', async t => {
  const calls = await fixture(t, (_req, res) => { res.setHeader('x-large-header', 'a'.repeat(24 * 1024)); res.end(conversationHtml()); });
  const result = await readSpeakingShare('https://chatgpt.com/share/fixture-header-overflow');
  assert.equal(result.source, 'direct');
  assert.deepEqual(result.messages.map(m => m.text), ['Practice answer', 'Feedback']);
  assert.equal(calls.fallback, 0);
});

test('recovers a transient page without conversation data with bounded direct attempts', async t => {
  let requests = 0;
  const calls = await fixture(t, (_req, res) => { res.end(++requests === 1 ? '<!DOCTYPE html><title>Please retry</title>' : conversationHtml()); });
  const result = await readSpeakingShare('https://chatgpt.com/share/fixture-incomplete-page');
  assert.equal(result.messages.length, 2);
  assert.equal(calls.direct, 2);
  assert.equal(calls.fallback, 0);
});

test('keeps permanent failure bounded and does not turn it into accepted content', async t => {
  const calls = await fixture(t, (_req, res) => { res.end('<!DOCTYPE html><title>Unavailable</title>'); });
  await assert.rejects(readSpeakingShare('https://chatgpt.com/share/fixture-unavailable'), /Đọc trực tiếp lỗi/);
  assert.equal(calls.direct, 2);
  assert.equal(calls.fallback, 2);
});

test('retries one transient fallback failure and parses the recovered real HTML',async t=>{
  const calls=await fixture(t,(_req,res)=>res.end('<!DOCTYPE html><title>Temporary failure</title>'));
  calls.fallbackReplies=[{status:503,body:{error:{code:'chatgpt_share_network_error'}}},{status:200,body:{data:conversationHtml()}}];
  const result=await readSpeakingShare('https://chatgpt.com/share/fixture-fallback-transient');
  assert.equal(result.source,'n8n_fallback');assert.equal(result.messages.length,2);assert.equal(calls.fallback,2);
});

test('keeps fallback transport provenance instead of confusing it with Share permissions',async t=>{
  const calls=await fixture(t,(_req,res)=>res.end('<!DOCTYPE html><title>Unavailable</title>'));
  calls.fallbackReplies=[{status:401,body:{error:{code:'worker_authentication_failed'}}}];
  await assert.rejects(readSpeakingShare('https://chatgpt.com/share/fixture-fallback-auth'),error=>{
    assert.equal(error.code,'SHARE_FALLBACK_HTTP_401');assert.equal(error.stage,'read_share');return true;
  });
  assert.equal(calls.fallback,1);
});

test('rejects redirects outside the allowed Share hosts', async t => {
  await fixture(t, (_req, res) => { res.writeHead(302, { location: 'https://example.com/private' }); res.end(); });
  await assert.rejects(readSpeakingShare('https://chatgpt.com/share/fixture-redirect'), /HTTPS|share|Share/);
});

test('uses the gateway when direct HTML remains unavailable, including gateway-only mode', async t => {
  const calls = await fixture(t, (_req, res) => { res.end('<!DOCTYPE html><title>Temporary failure</title>'); });
  calls.fallbackHtml = conversationHtml();
  assert.equal((await readSpeakingShare('https://chatgpt.com/share/fixture-fallback')).source, 'n8n_fallback');
  assert.equal((await readSpeakingShare('https://chatgpt.com/share/fixture-fallback', true)).source, 'n8n_only');
  assert.equal(calls.direct, 2);
  assert.equal(calls.fallback, 2);
});

test('decodes compressed HTML before parsing the conversation', async t => {
  await fixture(t, (_req, res) => { res.setHeader('content-encoding', 'gzip'); res.end(gzipSync(conversationHtml())); });
  assert.equal((await readSpeakingShare('https://chatgpt.com/share/fixture-compressed')).messages.length, 2);
});

test('stops HTML exceeding the 12 MiB limit', async t => {
  await fixture(t, (_req, res) => { res.end('<!DOCTYPE html>' + 'a'.repeat(12 * 1024 * 1024)); });
  await assert.rejects(readSpeakingShare('https://chatgpt.com/share/fixture-oversize'), /SHARE_HTML_TOO_LARGE/);
});

test('reads the alternate Octane Share JSON without mixing rendered HTML or templates into messages', async t => {
  const transcript = { rows: [
    { key: 'a', origin: 'source', frame: { id: 'a', role: 'user', text: 'Practice answer' } },
    { key: 'b', origin: 'source', frame: { id: 'b', role: 'assistant', markdownHtml: '<b>Untrusted rendered alternative</b>' }, source: { messageId: 'b', markdown: 'Feedback' } },
  ], templates: { user: { text: 'This template is not a message' } } };
  const html = `<!DOCTYPE html><title>Fixture conversation</title><script id="octane-conversation-transcript" type="application/json">${JSON.stringify(transcript)}</script>`;
  const calls = await fixture(t, (_req, res) => res.end(html));
  const actual = await readSpeakingShare('https://chatgpt.com/share/fixture-octane');
  assert.deepEqual(actual.messages.map(m => [m.id, m.role, m.text]), [['a', 'user', 'Practice answer'], ['b', 'assistant', 'Feedback']]);
  assert.equal(calls.direct, 1);
  assert.equal(calls.fallback, 0);
});

test('rejects incomplete Octane messages instead of dropping a missing assistant reply', async t => {
  const html = '<!DOCTYPE html><script id="octane-conversation-transcript" type="application/json">{"rows":[{"frame":{"role":"assistant"}}]}</script>';
  await fixture(t, (_req, res) => res.end(html));
  await assert.rejects(readSpeakingShare('https://chatgpt.com/share/fixture-octane-incomplete'), /OCTANE_MESSAGE_INVALID/);
});

test('keeps the complete supplied text alternative for an Octane DIL reply without executing UI code', async t => {
  const transcript = { rows: [
    { key: 'a', frame: { id: 'a', role: 'user', text: 'My answer' } },
    { key: 'b', frame: { id: 'b', role: 'assistant' }, source: { markdown: '', dil: {
      code: 'throw new Error("MUST_NOT_EXECUTE")', constants: { 0: 'Do not use UI constants as conversation text' },
      fallbackMarkdown: 'Full feedback. You completed this exercise. Optional extra practice follows.',
    } } },
  ] };
  await fixture(t, (_req, res) => res.end(`<!DOCTYPE html><script id="octane-conversation-transcript" type="application/json">${JSON.stringify(transcript)}</script>`));
  const actual = await readSpeakingShare('https://chatgpt.com/share/fixture-octane-dil');
  assert.equal(actual.messages[1].text, transcript.rows[1].source.dil.fallbackMarkdown);
});

function octaneFixture(frame, source) {
  const rows = [
    { key:'intro', frame:{id:'intro',role:'assistant'}, source:{markdown:'Practice in English.'} },
    { key:'middle', origin:'server', frame, ...(source ? {source} : {}) },
    { key:'answer', frame:{id:'answer',role:'user',text:'This is my answer.'} },
    { key:'feedback', frame:{id:'feedback',role:'assistant'}, source:{markdown:'Here is feedback.'} },
  ];
  return '<!DOCTYPE html><script id="octane-conversation-transcript" type="application/json">'
    + JSON.stringify({rows}) + '</script>';
}

const emptyUserFrame = {
  id:'middle', role:'user', text:' ', isStreaming:false,
  attachments:[], fileAttachments:[], authenticatedImagePreviews:false,
};

test('skips only a proved empty Octane user turn and preserves remaining roles and IDs', async t => {
  const html = octaneFixture(emptyUserFrame);
  const calls = await fixture(t, (_req, res) => res.end(html));
  calls.fallbackHtml = html;
  const direct = await readSpeakingShare('https://chatgpt.com/share/fixture-octane-empty');
  const fallback = await readSpeakingShare('https://chatgpt.com/share/fixture-octane-empty', true);
  for (const result of [direct, fallback]) {
    assert.deepEqual(result.messages.map(({id,role})=>[id,role]),
      [['intro','assistant'],['answer','user'],['feedback','assistant']]);
  }
  assert.equal(calls.direct,1);
  assert.equal(calls.fallback,1);
});

test('preserves technical review for the image-only Share turn even when fallback cannot read it', async t => {
  const html = octaneFixture({...emptyUserFrame,text:'',fileAttachments:[{kind:'image',name:'fixture-image',key:'fixture-key'}]});
  const calls = await fixture(t, (_req, res) => res.end(html));
  await assert.rejects(readSpeakingShare('https://chatgpt.com/share/fixture-octane-image'), error => {
    assert.equal(error.code,'SHARE_NON_TEXT_TURN');
    assert.equal(error.stage,'read_share');
    assert.equal(error.details.rowNumber,2);
    assert.equal(error.details.attachmentKind,'image');
    assert.doesNotMatch(JSON.stringify(error.details),/fixture-key|fixture-image/);
    return true;
  });
  assert.equal(calls.direct,1);
});

test('fails closed for unknown audio fields, source payload, streaming and duplicate IDs', async t => {
  let html;
  const calls=await fixture(t, (_req,res)=>res.end(html));
  for (const item of [
    [{...emptyUserFrame,audio:{kind:'voice'}},null,'SHARE_NON_TEXT_TURN'],
    [emptyUserFrame,{messageId:'middle',markdown:'text not in the learner frame'},'SHARE_NON_TEXT_TURN'],
    [{...emptyUserFrame,isStreaming:true},null,'SHARE_NON_TEXT_TURN'],
    [{...emptyUserFrame,id:'answer'},null,'OCTANE_TRANSCRIPT_INVALID'],
  ]) {
    html=octaneFixture(item[0],item[1]);
    calls.fallbackHtml=html;
    await assert.rejects(readSpeakingShare('https://chatgpt.com/share/fixture-octane-unproved',true),
      err=>err.code===item[2] || err.message===item[2]);
  }
});

test('empty, completed assistant frame is not evidence and creates no feedback',async t=>{
  const html=octaneFixture({id:'middle',role:'assistant',isStreaming:false},
    {status:'complete',markdown:'',dil:null,references:[]});
  await fixture(t,(_req,res)=>res.end(html));
  const {messages}=await readSpeakingShare('https://chatgpt.com/share/fixture-gap');
  assert.deepEqual(messages.map(m=>m.id),['intro','answer','feedback']);
});

test('image breaks are explicit and two partial segments cannot be merged',async t=>{
  const {checkSpeakingSegments}=await import('../src/speaking-share-reader.js');
  const html=octaneFixture({...emptyUserFrame,text:'',fileAttachments:[{kind:'image'}]});
  await fixture(t,(_req,res)=>res.end(html));
  const share=await readSpeakingShare('https://chatgpt.com/share/fixture-break',false,true);
  assert.equal(share.messages,undefined);
  assert.deepEqual(share.segments.map(s=>s.messages.map(m=>m.id)),[['intro'],['answer','feedback']]);
  const both={segments:[{messages:[{role:'assistant',text:'Q'},{role:'user',text:'A'}]},share.segments[1]]};
  const check=s=>({ok:s.messages.length>=4});
  await assert.rejects(checkSpeakingSegments(both,check,r=>r.ok),{code:'SHARE_NON_TEXT_TURN'});
  const accepted=await checkSpeakingSegments(both,s=>({ok:s.messages[0].id==='answer',messages:s.messages}),r=>r.ok);
  assert.equal(accepted.verifiedSegment,2);
  assert.equal(accepted.messages.length,2);
});

test('two direct 404s plus a failing gateway require a working link',async t=>{
  const calls=await fixture(t,(_req,res)=>{res.writeHead(404);res.end();});
  await assert.rejects(readSpeakingShare('https://chatgpt.com/share/fixture-missing'),{code:'SHARE_UNAVAILABLE'});
  assert.equal(calls.direct,2);
  assert.ok(calls.fallback);
});

test('a practice segment can supply a missing step but never override a later complete segment',async()=>{
  const {runPracticeCheckJob}=await import('../src/speaking-practice-worker.js');
  const segment=text=>({source:'direct',messages:[{role:'assistant',text:'What do you like?'},{role:'user',text},
    {role:'assistant',text:'Add more details.'}]});
  const before=segment('I like summer.'),after=segment('I like snow.');
  const service={completePracticeCheck:async r=>r};
  const run=()=>runPracticeCheckJob(service,{part:'practice_1'},{
    readShare:async()=>({segments:[before,after]}),
    analyze:async messages=>messages.length===4?{completed:true,matched:true,completedTurns:[[1,2,3,4]]}
      :{completed:false,matched:true,missingStep:'repeat'},
    analyzeCompletion:async()=>({completed:false,confidence:.99})});
  const partial=await run();
  assert.equal(partial.qualityPassed,false);
  assert.equal(partial.evidence.partialSegment,1);
  after.messages.push({role:'user',text:'I like snow in January.'});
  const passed=await run();
  assert.equal(passed.qualityPassed,true);
  assert.equal(passed.evidence.verifiedSegment,2);
  assert.deepEqual(passed.snapshot.messages,after.messages);
});
