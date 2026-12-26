import {test} from 'node:test';
import assert from 'node:assert/strict';
for (const skill of ['reading','listening']) {
 const {practiceContext,selectionView}=await import('../../products/'+skill+'-practice/src/practice-context.js');
 test(skill+' · một bản danh sách mỗi thao tác, không dùng lại giữa hai lần',async()=>{
  let calls=0;
  const ref='12345678-abcd-4abc-bbbb-000000000000';
  const ctx=practiceContext({url:'http://fixture',key:'fixture',clock:()=>200000,
   fail:code=>{throw Error(code);},
   fetcher:async()=>{
    const n=++calls;
    const members=[{id:'42',classCode:'IC'+n,ready:n!==3,studentRef:n===1?ref:null,name:n===1?'An':null}];
    return {ok:n!==4,json:async()=>({apiVersion:1,capturedAt:new Date(200000).toISOString(),members})};
   }});
  const first=await selectionView(ctx);
  assert.deepEqual(await first.classes(),[{id:'42',classCode:'IC1'}]);
  const second=await selectionView(ctx);
  assert.equal((await first.student('42',ref)).name,'An');
  assert.deepEqual(await second.classes(),[{id:'42',classCode:'IC2'}]);
  assert.equal(await second.student('42',ref),undefined);
  assert.deepEqual(await first.roster('99'),[]);
  assert.equal(calls,2);
  const late=await selectionView(ctx);
  await assert.rejects(late.roster('42'),/PRACTICE_ROSTER_UNAVAILABLE/);
  await assert.rejects(selectionView(ctx),/PRACTICE_ROSTER_UNAVAILABLE/);
  assert.equal(calls,4);
  const fixed={classes:async()=>[]};
  assert.equal(await selectionView(fixed),fixed);
 });
}
