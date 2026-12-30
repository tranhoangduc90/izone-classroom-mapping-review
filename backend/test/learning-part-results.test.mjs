import test from 'node:test';
import assert from 'node:assert/strict';
import {studentPartResults} from '../src/learning-part-results.js';
const question=(id,maxScore)=>({itemVersionId:id,maxScore,graderType:maxScore?'accepted_text_sequence':'none'});
const definition={formVersionId:'v1',answerReleasePolicy:'hidden',blocks:[
  {blockId:'listen',items:[question('a',1),question('b',5),question('c',4),question('reflection',0),question('note',0)]},
  {blockId:'read',items:[question('d',3)]},{blockId:'speak',items:[question('e',0)]}]};
const graded={formVersionId:'v1',items:definition.blocks.flatMap(b=>b.items).map((q,i)=>({
  ...q,scoreEarned:[1,4,3,0,0,0,0][i],verdict:i===0?'correct':i<3?'partial':'incorrect',
  expectedAnswer:'private',slotResults:[{verdict:'correct'}],explanation:'private'}))};
const parts=(overrides={},opened=[])=>studentPartResults(definition,{...graded,...overrides},opened);
test('hidden checkpoints return only the server score, including zero',()=>{
  assert.deepEqual(parts(),[
    {blockId:'listen',status:'scored',answerRelease:'hidden',items:[],summary:{scoreEarned:8,maxScore:10}},
    {blockId:'read',status:'scored',answerRelease:'hidden',items:[],summary:{scoreEarned:0,maxScore:3}},
    {blockId:'speak',status:'unscored',answerRelease:'hidden',items:[]}]);
});
test('only the opened part reveals answers and the survey exception is ungraded',()=>{
  const [l,r]=parts({},['read']);
  assert.deepEqual(l.items,[]); assert.equal(r.answerRelease,'released');assert.deepEqual(r.items,[graded.items[5]]);
  const now=studentPartResults({...definition,answerReleasePolicy:'immediate'},graded);
  assert.deepEqual(now[0].items,graded.items.slice(0,5));
  const [survey]=studentPartResults(definition,graded,[],new Set(['a','note']));
  assert.deepEqual(survey.items,[graded.items[4]]);
  assert.equal(survey.answerRelease,'hidden','survey reference never opens the scored exercises');
});
test('bad or unsettled results never fabricate a zero',()=>{
  const rows=graded.items;
  for(const bad of [{formVersionId:'v2'},{items:rows.slice(1)},{items:[...rows,rows[0]]},
    {items:[...rows,question('other',1)]},...[
      {scoreEarned:-1},{scoreEarned:2},{scoreEarned:null},{maxScore:2},{verdict:'ungraded'}
    ].map(changes=>({items:[{...rows[0],...changes},...rows.slice(1)]}))]){
    const [l]=parts(bad);assert.equal(l.status,'unavailable');assert.equal(l.summary,undefined);
  }
  const [l]=parts({items:[{...rows[0],verdict:'pending'},...rows.slice(1)]});
  assert.equal(l.status,'pending');assert.equal(l.summary,undefined);
});
test('missing grades, duplicate definition IDs, no pending disclosure, no stray placeholders',()=>{
  const read=d=>studentPartResults(d,graded);
  const missing=studentPartResults(definition,null);
  assert.deepEqual(missing.map(p=>p.status),['unavailable','unavailable','unscored']);
  assert.deepEqual(missing[0].items,[]);
  const duplicate=structuredClone(definition);
  duplicate.blocks[0].items.push(question('a',1));
  assert.equal(read(duplicate)[0].status,'unavailable');
  assert.equal(read(duplicate)[2].status,'unscored');
  assert.equal(studentPartResults(definition, null, [], new Set(['e']))[2].status,'unscored');
  const pending=parts({items:[{...graded.items[0],verdict:'pending'},...graded.items.slice(1)]},['listen']);
  assert.deepEqual(pending[0].items,[]);
  const partial=parts({items:graded.items.filter(r=>r.itemVersionId!=='note')},['listen']);
  assert.deepEqual(partial[0].items,graded.items.slice(0,4));
});
test('only positive automatically graded items contribute',()=>{
  const variant=structuredClone(definition);
  variant.blocks[0].items[3].graderType='accepted_text';
  variant.blocks[0].items[4].maxScore=7;
  const items=structuredClone(graded.items);
  items[3].verdict='ungraded';
  items[4].maxScore=7;
  assert.deepEqual(studentPartResults(variant,{...graded,items})[0].summary,{scoreEarned:8,maxScore:10});
});

test('item-specific release settings are separate from score publication',()=>{
  const form=structuredClone(definition);
  const [a,b,c,s]=form.blocks[0].items;
  a.releasePolicy='hidden';
  b.releasePolicy='immediate';
  c.releasePolicy='teacher_release';
  s.releasePolicy='hidden';
  const check=opened=>studentPartResults(form,graded,opened,new Set(['reflection']))[0];
  assert.deepEqual(check().items,[graded.items[1]]);
  assert.equal(check().answerRelease,'released');
  assert.equal(check().summary.scoreEarned,8);
  form.answerReleasePolicy='immediate';
  assert.deepEqual(check().items,[graded.items[1],graded.items[4]]);
  assert.deepEqual(check(['listen']).items,[graded.items[1],graded.items[2],graded.items[4]]);
  for (const item of form.blocks[0].items) item.releasePolicy='hidden';
  assert.deepEqual(check(['listen']).items,[]);
  assert.equal(check(['listen']).answerRelease,'hidden');
  assert.equal(check(['listen']).summary.maxScore,10);
});
