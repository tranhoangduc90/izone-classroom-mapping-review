import test from 'node:test';
import assert from 'node:assert/strict';
import {componentKey,hasPreface,samePrefix,transferMarker} from '../src/speaking-handoff.js';
import {joinSpeakingShares} from '../src/speaking-share-reader.js';
import {conversationSnapshot} from '../src/speaking-conversation-snapshot.js';
const user=text=>({role:'user',text}),bot=text=>({role:'assistant',text});
const question='Tell me about your journey and explain why the boat was late arriving in the harbour.';
const menu='\n\n---\n\nNếu bạn muốn, tôi có thể:\n\n- Một\n- Hai\n- Ba';
const base=[user('Yesterday I travelled by sea.'),bot(question)];
const next=[user('noi tiep'),bot('What part?'),user(transferMarker+'\n'+question),bot('Go on.'),user('There was a storm.'),bot('Right.')];
const join=(a,b)=>joinSpeakingShares([{messages:a},{messages:b}]);
test('discard only one request and handoff; require practice and matching anchor',()=>{
  const clean=join(base,next);
  assert.deepEqual(clean.messages,[...base,...next.slice(3)]);
  assert.deepEqual(clean.continuation.map(p=>[p.begin,p.end]),[[1,2],[3,5]]);
  for(const text of ['Nối tiếp!', 'Tiếp tục','continue?','noi tiep'])assert.equal(hasPreface([user(text),...next.slice(1)]),true);
  for(const bad of [[bot('noi tiep'),...next.slice(1)],[user('A story'),...next.slice(1)],
    [next[0],user('h'),...next.slice(2)],[...next.slice(0,2),bot(transferMarker+question),...next.slice(3)],
    [...next.slice(0,2),user(question),...next.slice(3)],next.slice(0,4),
    [...next.slice(0,2),user(transferMarker+' other'),...next.slice(3)],
    [...next.slice(0,2),...next],[...next.slice(0,3),bot(question),user(question),bot('OK')]])
    assert.throws(()=>join(base,bad),{code:'SHARE_CONTINUATION_INVALID'});
  assert.throws(()=>join(next,next.slice(2)),{code:'SHARE_CONTINUATION_INVALID'});
});
test('only trailing assistant menu is cosmetic, transcript remains exact',async()=>{
  const withMenu=[base[0],bot(question+menu)];
  const chain=join(withMenu,next).continuation;
  const key=conversationSnapshot({messages:base}).fingerprint;
  assert.equal(chain[0].componentKey,key);
  assert.notEqual(chain[0].fingerprint,key);
  assert.equal(join(withMenu,next).messages[1].text,question+menu);
  for(const changed of [[user('changed'),base[1]],[base[0],bot(question+'!')],[base[0],bot(question+menu+'\n- Four')],[bot(question+menu),user('yes')],[base[0],user(question+menu)]]){
    assert.notEqual(componentKey(changed),key);
    assert.equal(componentKey(changed),conversationSnapshot({messages:changed}).fingerprint);
  }
  assert.equal(await samePrefix(null,chain),true);
  assert.equal(await samePrefix({fingerprint:key},chain),true);
  assert.equal(await samePrefix({fingerprint:chain[0].fingerprint},chain),true);
  const prior={id:'old',fingerprint:chain[0].fingerprint};
  const plain=join(base,next).continuation;
  assert.equal(await samePrefix(prior,plain,async(id,hash)=>{
    assert.equal(id,'old'); assert.equal(hash,prior.fingerprint); return {messages:withMenu};
  }),true);
  assert.equal(await samePrefix(prior,plain,async()=>null),false);
  assert.equal(await samePrefix(prior,plain,async()=>({messages:[user('changed'),base[1]]})),false);
  const prefix=continuation=>({evidence:{continuation}});
  assert.equal(await samePrefix(prefix([]),plain),false);
  assert.equal(await samePrefix(prefix(chain),plain),false);
  assert.equal(await samePrefix(prefix(chain),[...plain,{}]),true);
  assert.equal(await samePrefix(prefix(chain),[plain[0],{fingerprint:'different'},{}]),false);
  assert.equal(await samePrefix(prefix([{fingerprint:'x',componentKey:'bad'}]),plain),false);
});
test('menu at the very end only and strict handoff boundaries',async()=>{
  const long=[user('A'),bot('B'),user('C'),bot(question)];
  assert.equal(componentKey([...long.slice(0,-1),bot(question+menu+'\n')]),conversationSnapshot({messages:long}).fingerprint);
  assert.notEqual(componentKey([user('A'),bot('B'),user('C'),bot('changed')]),componentKey(long));
  for(const t of ['please continue','continue the story'])
    assert.equal(hasPreface([user(t),...next.slice(1)]),false);
  assert.equal(hasPreface([user('  continue! '),next[1],user('  '+transferMarker)]),true);
  for(const rows of [next.slice(0,1),next.slice(0,2),[...next.slice(0,2),bot(transferMarker)]])
    assert.equal(hasPreface(rows),false);
  const prior={evidence:{continuation:[{fingerprint:'old'},{fingerprint:'b'}]}};
  assert.equal(await samePrefix(prior,[{fingerprint:'a'},{fingerprint:'b'},{fingerprint:'c'}]),false);
});
