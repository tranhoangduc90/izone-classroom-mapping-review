import {test} from 'node:test';
import assert from 'node:assert/strict';
import {attemptCode,lessonOf,subset,take} from './support-scope.js';
import {authoredLesson} from './authored-content.js';
import {materialFor,freezeRoute,lessonForAttempt} from './listening-routes.js';
for(const [code,version,nums,meta] of [["67-practice-listening_c21_t2_full_test","c21-t2-full-listening-20261109-v1",[2,3],{"sha256":"82707edf1c214ad8c7c6cac3af0dca8de1e67f9601d050528b25788a663db6fe","source":"9e0e08bba2be584d6b6b155d2f0ee5fd97781fbcb90612c2f6195438cf6ff296","durationMs":753581}],["67-practice-listening_c21_t3_full_test","c21-t3-full-listening-20261112-v2",[1,3,4],{"sha256":"9636da455145968fd281212fa0ecf2a5300a6cc24df3bd452a7ee035e2d5b5e4","source":"6767e6dbb7887cd9788de72e4c10b43d0ab97a06481b4e09d2bfa82ca720c72b","durationMs":1178159}],["67-practice-listening_c21_t4_full_test","c21-t4-full-listening-20261203-v1",[2,3,4],{"sha256":"4ca891bf6c52177428e2c0d4619784e98e9a91e6a158e019daed0b199620be28","source":"526685be4432072c27b75cda3aeb0d6a2b63e66743d61d712662f6cc2e6faa68","durationMs":1112440}]])test(code,()=>{
 const lesson=authoredLesson(code),keys=Object.fromEntries(lesson.questionIds.map(n=>[n,['A']]));
 const b={code,version,answer_key:keys,definition:{lesson,authored:true,audio:{sha256:meta.source},groups:lesson.groups.map(g=>({...g,questions:lesson.questionIds.filter(n=>n>=g.start&&n<=g.end).map(n=>({n}))}))},explanations:{entries:keys,passage:Object.fromEntries(lesson.paragraphs.map(id=>[id,'text']))}};
 const a={code:attemptCode(b,true)},v=lessonOf(a);
 freezeRoute(a,b);assert.equal(v.audioMs,meta.durationMs);assert.equal(a.route.totalMs,meta.durationMs+120000);
 const expected=lesson.questionIds.filter(n=>nums.includes(Math.ceil(n/10)));
 assert.deepEqual(lessonForAttempt(b,a).questionIds,expected);
 assert.deepEqual(Object.keys(materialFor(b,a).answer_key),expected);assert.equal(subset(b.definition,a).audio.sha256,meta.sha256);
 assert.equal(take(b,{}),b);
 assert.throws(()=>subset({...b.definition,audio:{sha256:'x'}},a));
});
