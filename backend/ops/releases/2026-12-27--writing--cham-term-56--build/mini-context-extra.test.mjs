import assert from 'node:assert/strict';
import {readMiniReview} from './mini-guidance.js';
const url='https://ducizone.ddns.net/writing/shared/writing-essays/'+'a'.repeat(48)+'/view?v=1';
const read=s=>readMiniReview(s,{examId:'1',version:'mini-guided-v1'},url).notes;
function check(s,part,...expected){
  const from=s.indexOf(part);
  assert.ok(from>=0);
  assert.deepEqual(read(s).map(n=>{
    assert.ok(n.explanation.trim());
    return [n.kind,n.value,n.from,n.to,n.original];
  }),expected.map(([k,v])=>[k,v,from,from+part.length,part]),s);
}
for(const [s,part,value] of [
  ['My classmaste  was here.','classmaste','classmate'],
  ['My classmaste  were here.','classmaste','classmates'],
  ['We need a equality  officer.','a equality','an equality'],
  ['We want a equality  between teams.','a equality','equality'],
  ['We want a equality','a equality','equality'],
  ['When everyone wear blue, we match.','everyone wear','everyone wears'],
  ['At home, we feel connect to others.','feel connect to','feel connected to']
]) check(s,part,['correction',value]);
check('My classmaste arrived.','classmaste',['question',null]);
for(const verb of ['build','create','provide']){
  const part=verb+'  an  equal';
  check('We '+part+'. \n',part,['question',null],['example',null]);
  assert.deepEqual(read('We '+verb+' an equal opportunity.'),[]);
}
