import test from 'node:test';
import assert from 'node:assert/strict';
import {missingRooms,practicePeople} from './select.mjs';
test('class source',()=>{
 const a={classId:'1',classCode:'IC10',active:true},b={classId:'2',classCode:'IC11',active:true};
 const c={classId:'3',classCode:'IC12',active:false};
 assert.deepEqual(missingRooms({classes:[a,b,c]},['2']),[a]);
 assert.deepEqual(missingRooms({classes:[a,b]},['1','2']),[]);
 for(const classes of [[],[c],[a,{...b,classCode:a.classCode}]])
   assert.throws(()=>missingRooms({classes},[]),{message:'AMBIGUOUS_CLASSES'});
});
test('memberships do not identify by label',()=>{
 const row=(contactId,registrationStatus)=>({contactId,studentName:'Same',registrationStatus,email:'private'});
 assert.deepEqual(practicePeople({memberships:[row('55','ON_GOING'),row('56','transferred'),row('57','on_going'),row('58','')]}),[{contact:'55',label:'Same'},{contact:'57',label:'Same'}]);
 assert.deepEqual(practicePeople({memberships:[]}),[]);
});
