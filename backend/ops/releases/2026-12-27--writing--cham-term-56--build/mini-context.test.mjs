import {readMiniReview} from './mini-guidance.js';
import assert from 'node:assert/strict';
const read=s=>readMiniReview(s,{version:'mini-guided-v1',examId:'1'},'https://ducizone.ddns.net/writing/shared/writing-essays/'+'a'.repeat(48)+'/view?v=1').notes;
for(const text of ['Does everyone wear blue?','We insist that everyone wear blue.','The emotions I feel connect to my past.','We are equal.','They treat me as an equal.'])assert.deepEqual(read(text),[]);
for(const [text,want] of [['My classmaste are here.','classmates'],['At school, everyone wear blue.','everyone wears'],['I feel connect to my past.','feel connected to'],['My classmaste is here.','classmate'],['They hired a equality officer.','an equality'],['Everyone wear blue.','Everyone wears'],['It helps because everyone wear blue.','everyone wears'],['They may feel connect to others.','feel connected to'],['It promotes a equality among students.','equality']]){
 const notes=read(text);assert.equal(notes.length,1);const [n]=notes;
 assert.equal(n.kind,'correction');assert.equal(n.value,want);assert.equal(text.slice(n.from,n.to),n.original);
}
assert.deepEqual(read('Their classmaste arrived.').map(n=>[n.kind,n.value]),[['question',null]]);
assert.deepEqual(read('It builds an equal').map(n=>[n.kind,n.value]),[['question',null],['example',null]]);
console.log('PASS Mini context');
