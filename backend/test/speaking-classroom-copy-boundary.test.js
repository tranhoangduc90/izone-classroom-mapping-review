import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { createSpeakingClassroomCopyBoundary } from '../src/speaking-classroom-copy-boundary.js';
import { createIndependentApp } from '../src/speaking-independent-server.js';
import { createIndependentDocuments } from '../src/speaking-independent-documents.js';
import { createIndependentSpeaking } from '../src/speaking-independent.js';

const copy = {
  courseId: '910000000001', courseWorkId: '910000000002', assignmentCode: '67-speaking-ly_do_hanh_vi',
  documentId: 'fixture-copy', tabId: 'qa-tab', submissionId: 'fixture-submission',
  googleUserId: '100000000000000000001', revisionId: 'test-rev',
};
const version = 'a'.repeat(64);
const privateBoundary = { code: 'CLASSROOM_GOOGLE_REQUIRED' };

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('CREATE SCHEMA speaking_independent; CREATE ROLE speaking_independent_api; ' +
    'CREATE TABLE speaking_independent.document_binding(document_id text); ' +
    'CREATE TABLE speaking_independent.source_binding(document_id text); CREATE SCHEMA speaking_homework; ' +
    'CREATE TABLE speaking_homework.assignment_document(document_id text); ' +
    'CREATE TABLE speaking_independent.work_unit(id uuid PRIMARY KEY)');
  for (const suffix of ['0001_speaking_classroom_registry.sql', '0002_speaking_classroom_copy.sql', '0003_speaking_classroom_entry.sql', '0005_speaking_classroom_erp_identity.sql', '0006_speaking_classroom_teacher_read.sql'])
    await db.exec(await readFile(new URL('../ops/migrations/20261205' + suffix, import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../ops/migrations/202612070001_speaking_classroom_multi_card.sql',import.meta.url),'utf8'));
  await db.query('INSERT INTO speaking_independent.classroom_assignment VALUES ' +
    "($1,$2,$3,'DEV','Bài nói','template-qa','2026-12-05T10:00:00Z','{}'::jsonb,$4)",
    [copy.courseId,copy.courseWorkId,copy.assignmentCode,version]);
  const query = db.query.bind(db);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  return { pool, boundary: createSpeakingClassroomCopyBoundary(pool) };
}

test('Classroom copy reservation pins the source, Docs, owner and version per assignment', async t => {
  const { pool, boundary } = await fixture(t);
  await boundary.requireLegacyDocument(copy.documentId);
  await assert.rejects(boundary.reserveVerifiedCopy(copy,'b'.repeat(64)), { code:'CLASSROOM_COPY_SCOPE_CONFLICT' });
  assert.deepEqual(await boundary.reserveVerifiedCopy(copy,version), { created:true });
  assert.deepEqual(await boundary.reserveVerifiedCopy(copy,version), { created:false });
  for (const changed of [
    { documentId:'fixture-other-copy' }, { submissionId:'fixture-other-submission' },
    { tabId:'other-tab' }, { googleUserId:'100000000000000000002' },
  ]) await assert.rejects(boundary.reserveVerifiedCopy({...copy,...changed},version), { code:'CLASSROOM_COPY_SCOPE_CONFLICT' });
  await assert.rejects(boundary.requireLegacyDocument(copy.documentId), privateBoundary);
  await boundary.requireLegacyDocument('fixture-other-copy');
  const { rows:[proof] } = await pool.query('SELECT count(*)::int AS count FROM speaking_independent.classroom_copy');
  assert.equal(proof.count,1);
  for (const [table,id] of [['speaking_independent.document_binding','other-progress'],
    ['speaking_independent.source_binding','other-enrollment'],
    ['speaking_homework.assignment_document','legacy-enrollment']]) {
    await pool.query('INSERT INTO ' + table + ' VALUES ($1)', [id]);
    await assert.rejects(boundary.reserveVerifiedCopy({...copy,documentId:id,submissionId:id},version),
      { code:'CLASSROOM_COPY_LEGACY_REVIEW' });
  }
});

test('Docs, old selected-name routes and legacy CTA writers refuse a reserved Classroom copy', async t => {
  const { pool, boundary } = await fixture(t);
  await boundary.reserveVerifiedCopy(copy,version);
  const unexpected=async()=>assert.fail('must deny before legacy lookup');
  const source={ legacyOpen:unexpected, legacySession:unexpected, context:unexpected };
  const accessSecret='unit-fixture-secret-32-bytes-or-more';
  const documents=createIndependentDocuments({pool,source,accessSecret,classroomCopyBoundary:boundary,gateway:{get:unexpected},selfMatch:{entry:unexpected}});
  const service=createIndependentSpeaking({pool,source,accessSecret,classroomCopyBoundary:boundary,documents});
  const app=createIndependentApp({service});
  const route='/api/speaking-homework-independent';
  const input={documentId:copy.documentId, assignmentCode:copy.assignmentCode};
  await assert.rejects(documents.open(input), privateBoundary);
  await assert.rejects(documents.start(input), privateBoundary);
  const ctaInput={documentId:copy.documentId,document:{}};
  await assert.rejects(documents.plan(ctaInput), privateBoundary);
  await assert.rejects(documents.verify(ctaInput), privateBoundary);
  const denied=await request(app).post(route+'/assignment/open').send(input).expect(403);
  assert.equal(denied.body.error,privateBoundary.code);
  const session=await request(app).post(route+'/session/start-selected').send({
    ...input,classCode:'DOCS',studentRef:'60000000-0000-4000-8000-000000000006',identityConfirmed:true,
  }).expect(403);
  assert.equal(session.body.error,privateBoundary.code);
});
