import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CODE, timingFor} from '../src/domain.js';
import {lessonFor} from '../src/lessons.js';
import {lessonForAttempt, resultFields} from '../src/listening-routes.js';

test('Public lesson identity is stable across entry, restore and review for every published lesson',()=>{
 const catalog=JSON.parse(readFileSync(new URL('../src/authored-lessons.json',import.meta.url),'utf8'));
 assert.deepEqual(lessonFor('8'),lessonFor(CODE));
 assert.throws(()=>lessonFor('unknown'),e=>e.code==='LESSON_NOT_FOUND');
 for(const code of [CODE,...catalog.map(row=>row.code)]){
  const lesson=lessonFor(code);
  assert.equal(lesson.code,code);
  assert.deepEqual(lesson.questionIds,timingFor(code).questionIds);
  assert.equal(lesson.totalMs,timingFor(code).totalMs);
  const binding={code},attempt=lesson.authored?{code}:{};
  assert.deepEqual(lessonForAttempt(binding),lesson);
  assert.deepEqual(lessonForAttempt(binding,attempt),lesson);
  assert.deepEqual(resultFields(binding,attempt).lesson,lesson);
  assert.equal(lesson.key,undefined);
  assert.equal(lesson.explanations,undefined);
 }
});
