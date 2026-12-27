import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createMiniFixture } from './helpers/mini-answer-sheet-fixture.js';
import { resolveClassExam } from '../src/writing-class-policy.js';
import { examPolicy } from '../src/writing-policy.js';

test('Term policy follows first class grant across refresh, late joins, disable and re-open',async t=>{
  const {db,pool}=await createMiniFixture({completeSchema:true,examOrder:true});
  t.after(()=>db.close());
  for(const slug of ['term-test-1','term-test-2']) await db.query(`INSERT INTO assessment.test_definition
    (slug,title,version,listening_definition,reading_definition,is_active)
    SELECT $1,$1,1,listening_definition,reading_definition,true FROM assessment.test_definition WHERE slug='mini-test-lesson-5'`,[slug]);
  const ddl=await readFile(new URL('../db/writing-class-policy.sql',import.meta.url),'utf8');
  const apply=()=>db.exec('BEGIN;'+ddl+'COMMIT;');
  await apply();
  const policy=async (id,slug='term-test-2',student=900001)=>{
    const attempt={test_slug:slug,erp_course_class_id:id,definition_version:1,erp_student_contact_id:student};
    return examPolicy(await resolveClassExam(pool,attempt),attempt);
  };
  const add=id=>db.query('INSERT INTO mapping.classroom_course_mapping(erp_course_class_id,erp_class_name_snapshot) VALUES ($1,$2)',[id,'Demo'+id]);
  await add(8011);
  await db.exec("UPDATE assessment.writing_activation SET activated_at=clock_timestamp() WHERE slug='term-test-2'");
  await add(8012);
  assert.equal(await policy(1293),null);
  assert.equal(await policy(8011),null);
  const pinned=await policy(8012);
  assert.equal(pinned.version,'term-final-half-v2');
  assert.equal(await policy(8012,'term-test-1'),null);
  assert.equal(await policy(8012,'mini-test-lesson-5'),null);
  await assert.rejects(policy(8013),/WRITING_CLASS_UNVERIFIED/);
  await db.exec("UPDATE assessment.writing_activation SET activated_at=NULL; DELETE FROM mapping.classroom_course_mapping WHERE erp_course_class_id IN (8011,8012)");
  await add(8011); await add(8012); await add(8013);
  await apply();
  assert.equal(await policy(8011),null);
  assert.equal(await policy(8013),null);
  assert.deepEqual(await policy(8012,'term-test-2',900002),pinned);
  await db.exec("UPDATE assessment.test_definition SET is_active=false WHERE slug='term-test-2'; UPDATE assessment.test_definition SET is_active=true WHERE slug='term-test-2'");
  assert.deepEqual(await policy(8012),pinned);
});
