import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lessonStep as step,heard,matches,supportKey} from './support67.js';
const item={prompt:'Letter?',answer:'A',hints:['first','detail'],why:'because'};
const p={id:'R16',code:'abc',version:'v1',items:[item,item,item],split:1};
test('grades and listening coverage',()=>{
 for(const v of ['b+a','A, B','a b'])assert(matches(v,'A + B'));
 for(const v of ['A','A+A','B C','A B C'])assert(!matches(v,'A + B'));
 assert(matches('Not given','NG'));
 assert(heard([[0,2],[2.014,3]],3.024));assert(!heard([[0,2],[2.016,3]],3));assert(!heard([[2,3]],3));assert(!heard([[0,2.974]],3));assert(heard([[0,2.975]],3));assert(!heard([[0,3]],NaN));
});
test('closed and empty scopes do not collide',()=>{
 assert.throws(()=>supportKey([null],p));assert.notEqual(supportKey(['a','bc'],p),supportKey(['ab','c'],p));
});
test('intro no clock, deadline, revision',()=>{
 const first=step(p,null,{action:'inspect'},0);
 assert.equal(first.state.started,null);
 let {state}=step(p,first.state,{action:'start',rev:0},100);
 assert.throws(()=>step(p,state,{action:'check',rev:0,value:'A'},200));
 for(const delay of [899999,900000,900001])assert.equal(step(p,state,{action:'inspect'},100+delay).state.stage,delay<900000?'task':'expired');
});
test('first round needs correct. second needs all, 3 hints then confirm',()=>{
 let s;function run(action,value,values){let r=step(p,s,{action,value,values,rev:s?.rev||0},100);s=r.state;return r.result}
 run('start');for(let i=0;i<4;i++)assert(!run('check','x').feedback);
 assert(run('check','A').feedback.ok);run('next');
 assert.throws(()=>run('check',null,['A']));assert.throws(()=>run('check',null,['A','']));
 assert(!run('check',null,['X','A']).feedback);assert.equal(run('check','x').hint,'detail');assert.equal(run('check','x').feedback.answer,'A');
 assert(run('next').pending);assert(run('check').feedback.ok);assert.equal(run('next').stage,'done');
});
test('must listen then transcribe',()=>{
 const t={...p,id:'L8'};
 let s=step(t,null,{action:'start',rev:0},10).state;
 assert.throws(()=>step(t,s,{action:'check',value:'A',rev:s.rev},10));
 s=step(t,s,{action:'listen',ranges:[[0,1]],rev:s.rev},20,{0:{seconds:1}}).state;
 assert.throws(()=>step(t,s,{action:'check',value:'A',rev:s.rev},20));
 s=step(t,s,{action:'reveal',typed:'',rev:s.rev},20).state;
 assert(step(t,s,{action:'check',value:'a',rev:s.rev},20).result.feedback.ok);
});

test('map draft, one result per answer, timed transition',()=>{
 const map={...p,id:'L19',map:'<svg/>',items:Array(8).fill(item),split:6};
 let a=step(map,null,{action:'start',rev:0},0).state;
 let b=step(map,a,{action:'draft',rev:1,fields:['A','','','','','E']},9);
 assert.equal(b.result.fields[5],'E');
 assert.throws(()=>step(map,b.state,{action:'draft',rev:2,fields:['A']},10));
 for(const now of [239999,240000,240001]){
  const {result}=step(map,b.state,{action:'inspect'},now);
  assert.equal(result.index,now<240000?0:6);
  assert.equal(result.first,0);
  if(now>=240000){assert.equal(result.clip,'passage');assert.equal(result.heard,false);assert.equal(result.fields,undefined)}
 }
});
test('invalid listen and malformed pairs',()=>{
 for(const r of [null,[],[[0]],[[0,0]],[[0,-1]],[[0,NaN]],[[NaN,3]],[[0,3.026]],[[0,1],[1.016,3]],[[-1,3]],Array(201).fill([0,3])])assert.equal(heard(r,3),false);
 for(const d of [0,-1,Infinity])assert.equal(heard([[0,1]],d),false);
 assert(heard([[0,3.025]],3));assert(heard([[0,1],[1.015,3]],3));
 assert(!matches(null,'A'));assert(!matches('A'+' '.repeat(150),'A'));
 assert(matches('A'+' '.repeat(149),'A'));assert(!matches('A','B'));assert(!matches('b+c','B + D'));
});
