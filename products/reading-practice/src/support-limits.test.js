import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {lessonStep,supportKey} from './support67.js';
const questions=['A','B','C','D'].map((answer,i)=>({prompt:'q'+i,answer,hints:['near','exact'],why:'explain '+i}));
const source={id:'R16',code:'test',version:'demo',items:questions,split:2,intro:['story'],transcript:[['teacher','a line']]};
const listening={...source,id:'L16'},map={...source,id:'L19',map:'svg'};
const files=Object.fromEntries(['passage','0','1','map'].map(k=>[k,{seconds:1}]));
const initial={stage:'task',started:1000000,rev:3,log:[],tries:0,index:0};
const second={...initial,index:2};
function run(p,s,action='inspect',payload={},elapsed=5000){
 return lessonStep(p,s,{action,rev:s.rev,...payload},initial.started+elapsed,files);
}
function refuse(fn,pattern){assert.throws(fn,e=>e.code==='RELOAD_SUPPORT'&&(!pattern||pattern.test(e.message)))}
test('clocks start on command, stop once, do not steal time from the next exercise',()=>{
 for(const p of [map,listening,source]){
  const start=run(p,{...initial,started:null,stage:'intro'});
  assert.equal(start.state.stage,'intro');assert.equal(start.result.left,900000);
  const end=run(p,initial,'inspect',{},900000);
  assert.equal(end.state.stage,'expired');assert.equal(end.state.rev,4);
  const again=run(p,end.state,'inspect',{},900001);
  assert.deepEqual(again.state,end.state);
  const completed={...second,index:4,stage:'done',finished:1000600};
  assert.deepEqual(run(p,completed,'inspect',{},900000).state,completed);
  refuse(()=>run(p,completed,'draft',{fields:['x']}));
  const early=run(p,second,'inspect',{},899999);
  assert.equal(early.state.rev,3);assert.equal(early.result.left,1);
  assert.equal(early.result.mapLeft,null);
  refuse(()=>run(p,initial,'unknown',{rev:3}));
  refuse(()=>run(p,initial,'unknown',{value:'A',values:['A','B']}));
  refuse(()=>run(p,initial,'draft',{fields:['x'],rev:2}));
 }
 assert.equal(run(source,initial,'inspect',{},720000).state.index,0);
 const before=run(map,initial,'inspect',{},239999);
 assert.equal(before.result.mapLeft,1);assert.equal(before.result.clip,'map');assert.equal(before.result.map,'svg');
 const moved=run(map,{...initial,draft:'x',fields:['x','y'],batch:['A','B'],heard:'map'},'inspect',{},240000);
 assert.deepEqual(moved.state,{...second,rev:4,mapTimedOut:true});
 assert.equal(moved.result.map,null);assert.equal(moved.result.mapLeft,null);
 assert.equal(moved.result.clip,'passage');assert.equal(moved.result.mapTimedOut,true);
});
test('must listen before reveal, a replay alone is insufficient, answer checks remain per question',()=>{
 const listen={ranges:[[0,1]]};
 refuse(()=>run(listening,initial,'listen',{ranges:[[0,.7]]}),/nghe đủ/);
 refuse(()=>run(listening,{...initial,stage:'feedback'},'listen',listen));
 refuse(()=>run(listening,initial,'reveal',{typed:''}));
 refuse(()=>run(listening,{...initial,stage:'feedback',heard:'0'},'reveal',{typed:''}));
 refuse(()=>run(listening,{...second,heard:'passage'},'reveal',{typed:''}));
 const heard=run(listening,initial,'listen',listen);
 assert.equal(heard.state.heard,'0');assert(heard.result.heard);assert.equal(heard.result.warm,true);
 assert.equal(heard.result.reveal,null);assert.equal(heard.result.batch,false);
 refuse(()=>run(listening,heard.state,'check',{value:'A'}));
 const typed=run(listening,heard.state,'reveal',{typed:'x'.repeat(156)});
 assert.equal(typed.result.typed.length,150);assert.equal(typed.result.reveal,'exact');
 assert.equal(run(listening,heard.state,'reveal').result.typed,'');
 const wrong=run(listening,{...typed.state,tries:2},'check',{value:'B'});
 assert.equal(wrong.state.stage,'task');assert.equal(wrong.result.hint,'exact');
 assert(!wrong.result.transcript);assert.equal(wrong.result.feedback,undefined);
 const corrected=run(listening,wrong.state,'check',{value:'A'});
 assert.deepEqual(corrected.state.log,[{index:0,correct:true,first:false,tries:4,typed:'x'.repeat(150)}]);
 assert.equal(corrected.result.hint,null);assert.equal(corrected.state.finished,undefined);
 const secondClip=run(listening,corrected.state,'next');
 assert.equal(secondClip.result.clip,'1');assert.equal(secondClip.result.heard,false);assert.equal(secondClip.result.reveal,null);
 assert.equal(secondClip.result.stage,'task');assert(!secondClip.state.finished);
 refuse(()=>run(listening,secondClip.state,'next'));
});
test('batch must be complete, keeps a copy, shows exactly one result at a time and never leaks a transcript early',()=>{
 for(const p of [listening,source]){
  const entry=p===listening?{...second,heard:'passage'}:second;
  const v=run(p,entry).result;
  assert.equal(v.batch,true);assert.equal(v.pending,false);
  assert.deepEqual(v.prompts,['q2','q3']);assert.deepEqual(v.intro,['story']);
  assert(!v.transcript&&!v.hint&&!v.feedback);
  for(const values of [[],['A'],['A','B','C'],null,['A','   '],['A',3],['A','x'.repeat(151)]])
   refuse(()=>run(p,entry,'check',{values}),/Điền/);
  const values=['x'.repeat(150),'D'];
  const one=run(p,entry,'check',{values});values[1]='changed';
  assert.equal(one.result.hint,'near');assert.equal(one.result.batch,false);
  assert.deepEqual(one.result.prompts,['q2']);assert(!one.result.transcript);
  const two=run(p,one.state,'check',{value:'X'});
  assert.equal(two.result.hint,'exact');
  assert.deepEqual(two.result.transcript,p===source?undefined:p.transcript);
  const three=run(p,two.state,'check',{value:'A'});
  assert.equal(three.state.stage,'feedback');assert.equal(three.result.hint,null);
  assert.deepEqual(three.result.feedback,{ok:false,answer:'C',why:'explain 2'});
  const pending=run(p,three.state,'next');
  assert.equal(pending.result.pending,true);assert(!pending.result.batch);assert.deepEqual(pending.result.prompts,['q3']);
  assert.equal(pending.state.finished,undefined);
  const final=run(p,pending.state,'check');
  assert.equal(final.result.feedback.ok,true);
  assert.equal(final.state.log[1].first,true);
  const done=run(p,final.state,'next',{},7500);
  assert.equal(done.state.finished,1007500);assert.equal(done.result.stage,'done');
 }
 refuse(()=>run(listening,second,'check',{values:['C','D']}));
 const before={...initial,index:1,stage:'feedback',heard:'1',batch:['A','B']};
 const next=run(listening,before,'next');
 assert.equal(next.state.batch,undefined);assert.equal(next.state.heard,undefined);
 assert.equal(next.result.batch,true);
});
test('Reading and Map choices are distinct, unknown or empty values are rejected',()=>{
 const start=run(source,initial).result;
 assert.equal(start.warm,false);assert.deepEqual(start.intro,[]);assert.deepEqual(start.prompts,['q0']);
 assert(!start.batch&&!start.pending&&!start.feedback);assert.equal(start.hint,null);
 for(const value of [[],null,'  ',42,'x'.repeat(151)])refuse(()=>run(source,initial,'check',{value}));
 assert.equal(run(source,initial,'check',{value:'x'.repeat(150)}).state.tries,1);
 assert.equal(run(source,{...initial,tries:2},'check',{value:'x'}).result.feedback.ok,false);
 refuse(()=>run(source,{...initial,stage:'feedback'},'check',{value:'A'}));
 const e={...initial,heard:'map'};
 refuse(()=>run(map,e,'check',{values:['A','J']}),/A đến I/);
 const a=run(map,e,'check',{values:['i','B']});
 assert.deepEqual(a.result.prompts,['q0']);assert.equal(a.result.feedback.ok,false);
 assert.equal(a.state.log[0].first,false);assert.equal(a.state.mapFirst,1);
 const m=run(map,{...second,heard:'passage'},'check',{values:['keyword','longer']});
 assert.equal(m.state.stage,'task');assert.equal(m.state.mapFirst,undefined);
});
test('the scope stays compatible with previous drafts',()=>{
 for(const s of [null,[],['a',true],['',1],[1,'  '],['ok',null],{length:2}])refuse(()=>supportKey(s,source));
 const ref=createHash('sha256').update(JSON.stringify([0,'a','test','demo','k67-dec26-r1'])).digest('hex');
 assert.equal(supportKey([0,'a'],source),ref);
});
