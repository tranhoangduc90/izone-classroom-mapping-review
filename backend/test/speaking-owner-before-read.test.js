import test from 'node:test';
import assert from 'node:assert/strict';
import {createIndependentDocuments} from '../src/speaking-independent-documents.js';

for (const method of ['open', 'start']) {
  test('Legacy '+method+' checks the current owner before fetching a document', async () => {
    const input = {documentId:'fixture-copy', assignmentCode:'fixture-code'};
    if (method==='start') input.studentRef='new-student';
    const calls=[];
    const pool={query:async(sql,params)=>{
      assert.match(sql,/source_binding/);
      assert.deepEqual(params,[input.documentId,input.assignmentCode]);
      calls.push('owner');
      return {rows:[{student_ref:'previous-student',conflict:method==='open'}]};
    }};
    const docs=createIndependentDocuments({pool,source:{context:async args=>{
        assert.deepEqual(args,{assignmentCode:input.assignmentCode});
        return {template:{}};
      }},
      gateway:{get:async()=>{calls.push('content');throw Error('unexpected read');}},
      multiCourseworkEnabled:false,directDocEntryIds:[]});
    await assert.rejects(docs[method](input),{code:'SPEAKING_SELECTED_IDENTITY_CONFLICT',message:/giảng viên/});
    assert.deepEqual(calls,['owner']);
  });
}

import {requireSpeakingOwner} from '../src/speaking-selected-identity.js';

test('Missing scope never queries and selected owner checks keep the row lock', async () => {
  const calls=[];
  const db={query:async(sql,args)=>{calls.push({sql,args});return {rows:[]};}};
  await requireSpeakingOwner(db,null,'fixture');
  await requireSpeakingOwner(db,'doc',null);
  assert.equal(calls.length,0);
  await requireSpeakingOwner(db,'doc','fixture');
  await requireSpeakingOwner(db,'doc','fixture','student');
  assert.equal(calls.length,2);
  assert.match(calls[0].sql.trim(),/b\.assignment_code=\$2$/);
  assert.match(calls[1].sql.trim(),/b\.assignment_code=\$2 FOR SHARE OF b$/);
  assert.deepEqual(calls[0].args,['doc','fixture']);
  assert.deepEqual(calls[1].args,['doc','fixture']);
});
