import test from 'node:test';
import assert from 'node:assert/strict';
import {plan} from './work-runtime-sync.mjs';
import {FULL, SHORT, VERSION, lessonForAttempt, freezeRoute} from '../listening-practice/src/listening-routes.js';
import {createTeacherProgress} from '../listening-practice/src/teacher-progress.js';

// Exercise the actual generated module, not a hand-written copy or a live service.
const source = (await plan()).get('listening-practice/src/test-practice-history.js');
const {projectPracticeHistory} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const lesson = lessonForAttempt({code:FULL});
const definition = {lesson, groups:lesson.groups,
  audio:{sha256:'07ae42b9617bf4e2885f54fddd2b681b890e83db46a909d958b2f349c6069476'}};
const content = {code:FULL, version:VERSION, definition};

for (const first of [FULL, SHORT]) for (const next of [FULL, SHORT]) {
  test('Lesson 15 history and teacher detail: '+first+' then '+next, async () => {
    const attempts = [first, next].map((code,i) => {
      const a = {id:String(i+1), code, no:i+1, status:i?'active':'submitted', draft:{answers:{21:'fixture'}}};
      freezeRoute(a,content);
      return a;
    });
    const state = {attempts, firstCompleted:attempts[0].id};
    const before = structuredClone(state);
    const row = {...content, class_id:'class', question_ids:lesson.questionIds, state};
    const teacher = createTeacherProgress({
      pool:{query:async()=>({rows:[row]})},
      context:{teacher:async id=>id==='class',student:async()=>({name:'demo'})}
    });
    const compact = projectPracticeHistory(state,{enabled:true});
    assert.equal(compact.firstCompleted,'1');
    assert.equal(compact.attempts[0].draft,undefined);
    const opened = projectPracticeHistory(state,{enabled:true,selectedAttemptId:'1'});
    assert.deepEqual(opened.attempts[0].draft,attempts[0].draft);
    for (const [i,a] of attempts.entries()) {
      const view = await teacher.detail({id:'demo',attemptId:a.id},{});
      const short = a.code===SHORT;
      const ids = Array.from({length:short?20:40},(_,j)=>String(j+(short?21:1)));
      assert.deepEqual(view.questionIds,ids);
      assert.equal(view.definition.audio,undefined);
      for (const item of [compact, opened, view]) {
        const {route} = item.attempts[i];
        assert.deepEqual(route,before.attempts[i].route);
        assert.equal(route.questionCount,ids.length);
        assert.equal(route.variant,short?'parts34':'full');
        assert.equal(route.totalMs,short?1000090:1735060);
        assert.equal(route.reviewMs,120000);
        assert.equal(route.readAheadMs,short?30000:0);
      }
    }
    assert.deepEqual(state,before);
    assert.equal(content.code,FULL);
  });
}
