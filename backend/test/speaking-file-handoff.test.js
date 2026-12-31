import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {Readable} from 'node:stream';
import {readSpeakingShare} from '../src/speaking-share-reader.js';

const url=n=>'https://chatgpt.com/share/'+String(n).padStart(32,'0');
const pair=url(1)+' '+url(2);
const user=(text,extra={})=>({frame:{role:'user',text,isStreaming:false,attachments:[],...extra}});
const bot=markdown=>({frame:{role:'assistant',isStreaming:false},source:{markdown}});
const file={kind:'file'};
const opener=user('',{fileAttachments:[file]});
const anchor='Please tell me where the missing bicycle was found and how the neighbours helped the children return it safely before the rain began that afternoon';
const context='Lina Green repaired the old yellow bicycle';
const first=[user('Start'),bot('Who helped?'),user('I worked with Lina Green yesterday.'),
  bot(context+'. '+anchor+'\n\n---\n\nIf you want, I can:\n\n- A\n- B\n- C')];
const echo='Next step: '+context+'! '+anchor+'. Go on.';
const practice=[user('Lina Green and I followed muddy tracks behind a shed and found it under the stairs.'),bot('Good use of detail.')];
const next=[opener,bot(echo),...practice];
function html(rows){
  const data=rows.map(({frame,source},i)=>({frame:{id:String(i+1),...frame},source}));
  return '<!DOCTYPE html><script id="octane-conversation-transcript">'+JSON.stringify({rows:data})+'</script>';
}
function setup(t){
  const data=new Map([[url(1),first],[url(2),next]]);
  const page=u=>html(data.get(u));
  t.mock.method(globalThis,'fetch',async (_,opt)=>Response.json({data:page(JSON.parse(opt.body).result)}));
  t.mock.method(https,'get',(u,opts,cb)=>{
    const response=Object.assign(Readable.from([Buffer.from(page(u))]),{statusCode:200,headers:{}});
    cb(response);
    return response;
  });
  return data;
}
test('file handoff: require the previous prompt and learner context, retain only text evidence',async t=>{
  const data=setup(t);
  for(const gateway of [false,true]){
    const result=await readSpeakingShare(pair,gateway);
    assert.deepEqual(result.messages.map(m=>m.text),[...first,...practice].map(x=>x.source?.markdown??x.frame.text));
    assert.deepEqual(result.continuation.map(c=>[c.begin,c.end]),[[1,4],[5,6]]);
    assert.equal(result.continuation[1].openingFile,true);
  }
  data.set(url(2),[user('Full context: '+anchor),bot('Continue.'),...practice]);
  assert.equal((await readSpeakingShare(pair)).messages.length,7);
});
test('file handoff: refuse missing, unrelated, reordered, copied and incomplete practice',async t=>{
  const data=setup(t);
  await assert.rejects(readSpeakingShare(url(2)),{code:'SHARE_OPENING_ATTACHMENT_ONLY'});
  await assert.rejects(readSpeakingShare(url(2)+' '+url(1)),{code:'SHARE_OPENING_ATTACHMENT_ONLY'});
  for(const rows of [
    [opener,bot(echo),user("It was difficult."),bot("Good")],
    [opener], [opener,bot(echo)], [opener,bot(echo),practice[0]],
    [opener,bot('Try again'),...practice,bot(echo)], [opener,bot(anchor),...practice],
    [opener,bot(echo.replace('bicycle was','bicycle is')),...practice],
    [opener,bot(echo.replace('Lina Green','Leia Blue')),...practice],
    [opener,user(echo),...practice], [opener,bot(echo),user(context+'. '+anchor),bot('Yes')],
    [user('',{fileAttachments:[file,file]}),...next.slice(1)],
    [user('',{fileAttachments:[file,{kind:'image'}]}),...next.slice(1)],
    [user('',{fileAttachments:[file],isStreaming:true}),...next.slice(1)],
    [user('',{fileAttachments:[file],audio:{}}),...next.slice(1)],
    [opener,bot(echo),user('',{fileAttachments:[{kind:'image'}]}),...practice],
    [opener,bot(echo),user('Answer',{id:'1'}),bot('Yes')],
  ]){
    data.set(url(2),rows);
    await assert.rejects(readSpeakingShare(pair,true));
  }
  data.set(url(2),next);
  data.set(url(1),[user('I worked alone'),first.at(-1)]);
  await assert.rejects(readSpeakingShare(pair),{code:'SHARE_OPENING_ATTACHMENT_ONLY'});
});

import {joinSpeakingShares} from '../src/speaking-share-reader.js';
import {speakingCheckView} from '../src/speaking-check-retry.js';
test('match the complete 24-word tail on word boundaries and a separate two-word name',()=>{
  const u=text=>({role:'user',text}), b=text=>({role:'assistant',text});
  const original='Lina Green';
  const a=u('I met Lina Green today'), q=b(context+' '+anchor);
  const x=b(echo), y=u('Lina Green and I went to the river to look for tracks by the shore.'), z=b('Well done');
  const joined=(left,right)=>joinSpeakingShares([{messages:left},{messages:right,openingFile:true}]);
  const refuse=(l,r)=>assert.throws(()=>joined(l,r),{code:'SHARE_OPENING_ATTACHMENT_ONLY'});
  for (const [l,r] of [
    [[a,u(q.text)],[x,y,z]], [[a,q],[u(echo),y,z]], [[a,q],[x,b(y.text),y,z]],
    [[a,q],[x,y,y,z]], [[a,q],[x]], [[a,q],[x,y]], [[q],[x,y,z]],
    [[b(a.text),q],[x,y,z]], [[a,b(anchor)],[x,y,z]],
    [[a,q],[x,u('Lina Greene'),z]], [[a,q],[x,u('Lina Greenfield'),z]],
    [[a,q],[b(echo.replace('Lina Green','Lina Gray')),y,z]],
    [[a,q],[x,u('Lina green'),z]], [[a,q],[x,u('Alina Green'),z]],
    [[a,q],[x,u('Lina Gray'),z]], [[a,q],[b(echo.replace('found','unfound')),y,z]],
    [[a,q],[b(echo.replace('afternoon','afternoons')),y,z]],
    [[a,q],[b(echo.replace('tell me','retell me')),y,z]],
    [[a,q],[b(echo.replace('Please tell','Please retell')),y,z]],
    [[u('hello'),b('question '+anchor)],[b(anchor),u('done'),z]],
  ]) refuse(l,r);
  const tail=n=>Array.from({length:24},(_,i)=>'item'+(i%n)).join(' ');
  for(const words of [tail(6),tail(8).split(' ').slice(1).join(' '),tail(8).split(' ').slice(2).join(' ')+' Lina Green']){
    refuse([a,b(words)],[b(words),y,z]);
  }
  const seven=original+' '+tail(7);
  assert.ok(joined([a,b(seven)],[b(seven),y,z]));
  assert.ok(joined([a,b('Lina Green '+anchor)],[b(echo),u('Here is another story about Lina Green'),z]));
});
test('file-only turn must be a single complete opening row, never a mixed attachment',async t=>{
  const data=setup(t);
  for(const bad of [
    [user('',{fileAttachments:[file],id:' '})],
    [{frame:{role:'system'}},opener],
    [user('',{fileAttachments:[file],attachments:[{}]})],
    [{...opener,source:{audio:{}}}],
  ]){
    data.set(url(2),[...bad,...next.slice(1)]);
    await assert.rejects(readSpeakingShare(pair,true),{code:'SHARE_OPENING_ATTACHMENT_ONLY'});
  }
  data.set(url(2),[user('',{fileAttachments:[file],attachments:undefined}),...next.slice(1)]);
  assert.ok(await readSpeakingShare(pair,true));
  data.set(url(2),[opener,bot(echo),user('',{fileAttachments:[{kind:'image'}]}),...practice]);
  await assert.rejects(readSpeakingShare(pair),{code:'SHARE_OPENING_ATTACHMENT_ONLY'});
});
test('keep every link for unresolved chains and retain single-share recovery',()=>{
  const view=(share_url, status='rejected')=>speakingCheckView({status,share_url,check_code:'SHARE_OPENING_ATTACHMENT_ONLY'});
  assert.match(view(pair).evidence.checkMessage,/Giữ nguyên các link/);
  assert.match(view(url(1)).evidence.checkMessage,/Mở bài đã chọn/);
  assert.equal(view(pair,'accepted').retryable,false);
});
test('file handoff: block an empty continuation and distinguish evidence at token boundaries',async t=>{
  const data=setup(t);
  data.set(url(2),[opener]);
  await assert.rejects(readSpeakingShare(pair,true),{code:'SHARE_OPENING_ATTACHMENT_ONLY', message:'FILE_HANDOFF_UNVERIFIED'});
  const u=text=>({role:'user',text}),b=text=>({role:'assistant',text});
  const name='Lina Green', original=u(name+' helped.'), response=u('I saw Lina Green at the shop when I was there.');
  const check=(left,right,rows=[response,b('Good')])=>joinSpeakingShares([
    {messages:[original,b(left)]},{openingFile:true,messages:[b(right),...rows]}]);
  const bad=(...args)=>assert.throws(()=>check(...args),{code:'SHARE_OPENING_ATTACHMENT_ONLY'});
  const words=Array.from({length:24},(_,i)=>'example'+(i%6)).join(' ');
  bad(name+' '+words,name+' '+words);
  bad(name+' '+anchor,echo,[b(response.text),b('Yes'),response,b('Good')]);
  const tail=anchor.split(' ').slice(1).join(' ');
  assert.ok(check(name+' '+tail,tail+' '+name));
  const firstName=name+' '+tail.split(' ').slice(2).join(' ');
  bad(firstName,firstName);
  for(const suffix of ['s','er']) {
    const longer=name+suffix+' '+tail.split(' ').slice(2).join(' ');
    assert.ok(check(name+' '+longer,name+' '+longer));
  }
  assert.throws(()=>joinSpeakingShares([{openingFile:true,messages:[b(echo),response,b('Yes')]},{messages:[original]}]),
    {code:'SHARE_OPENING_ATTACHMENT_ONLY'});
});
