import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import {PGlite} from '@electric-sql/pglite';
import {mountListeningImagePreparation, requiredListeningImages} from '../src/listening-images.js';

const token = '11111111-1111-4111-8111-111111111111';
const attempt = '22222222-2222-4222-8222-222222222222';
const staleToken = '33333333-3333-4333-8333-333333333333';
const scope = {examSessionToken: token, generation: 1};
const base = '/api/term-tests/term-test-1/session/';
const build = html => ({listening: {sections: [{html}]}, protectedAnswers: ['never expose this']});

test('required image extraction preserves valid relative and embedded URLs', () => {
  const content = build(`<p>Ignore question text</p><!-- <img src="/unused.png"> -->
    <img alt="Map > legend" src="./map.png?a=1&amp;b=2"><IMG SRC='./map.png?a=1&amp;b=2'>
    <img alt="Inline" src="data:image/png;base64,AAAA"><img src=/charts/second.png>`);
  assert.deepEqual(requiredListeningImages(content), ['./map.png?a=1&b=2', 'data:image/png;base64,AAAA', '/charts/second.png']);
  assert.deepEqual(requiredListeningImages(build('<p>No map required</p>')), []);
  assert.throws(() => requiredListeningImages(build('<img src="javascript:bad">')), /IMAGE_INVALID/);
});

test('the current CBT generation can prepare only images before the Listening clock starts', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE SCHEMA assessment;
    CREATE TABLE assessment.term_test_exam_session (
      id uuid PRIMARY KEY, test_slug text, generation integer, listening_submitted_at timestamptz,
      attempt_id uuid, superseded_at timestamptz, attempt_mode text, prepared_at timestamptz, listening_started_at timestamptz
    );
    CREATE TABLE assessment.term_test_attempt (
      id uuid PRIMARY KEY, exam_session_id uuid, generation integer, superseded_at timestamptz,
      exam_mode text, reading_submitted_at timestamptz, completed_at timestamptz
    );
  `);
  await db.query(`INSERT INTO assessment.term_test_exam_session (id,test_slug,generation,attempt_id,attempt_mode,prepared_at)
    VALUES ($1,'term-test-1',1,$2,'cbt',now()), ($3,'term-test-1',0,NULL,'cbt',now()-interval '9 hours')`,
    [token, attempt, staleToken]);
  await db.query("INSERT INTO assessment.term_test_attempt (id,exam_session_id,generation,exam_mode) VALUES ($1,$2,1,'read_first')",
    [attempt, token]);
  let clock = 1796404500000;
  let content = build('<h2>Protected Listening text</h2><img alt="A" src="/map.png">');
  const assets = {getContent: async () => content, getSessionAudioKey: () => Buffer.alloc(32, 7)};
  const app = express();
  app.use(express.json());
  mountListeningImagePreparation(app, {
    pool: db, assets, limiter: (_req, _res, next) => next(), wrap: route => route,
    supports: slug => slug === 'term-test-1', now: () => clock,
  });
  app.post(base + 'start', async (req, res) => {
    await db.query('UPDATE assessment.term_test_exam_session SET listening_started_at=coalesce(listening_started_at,now()) WHERE id=$1',
      [req.body.examSessionToken]);
    res.json({ok:true});
  });
  const client = request(app);
  await db.query("UPDATE assessment.term_test_attempt SET generation=0 WHERE id=$1",[attempt]);
  await client.post(base + 'listening-images').send(scope).expect(404);
  await db.query("UPDATE assessment.term_test_attempt SET generation=1 WHERE id=$1",[attempt]);
  await client.post(base + 'listening-images').send(scope).expect(409, /SECTION_NOT_OPEN/);
  await client.post(base + 'listening-images').send({...scope,generation:0}).expect(404);
  await client.post(base + 'listening-images').send({examSessionToken:staleToken,generation:0}).expect(404);
  await db.query('UPDATE assessment.term_test_attempt SET reading_submitted_at=now() WHERE id=$1',[attempt]);
  const ready = await client.post(base + 'listening-images').send(scope).expect(200);
  assert.deepEqual(ready.body.images, ['/map.png']);
  assert.deepEqual(Object.keys(ready.body).sort(), ['images', 'ok', 'proof']);
  assert.equal(ready.headers['cache-control'], 'no-store, private');
  const start = input => client.post(base+'start').send({...scope,listeningImageProtocolVersion:1,...input});
  const readClock = async () => (await db.query('SELECT listening_started_at FROM assessment.term_test_exam_session WHERE id=$1',[token])).rows[0].listening_started_at;
  assert.equal(await readClock(), null);
  await start({}).expect(409);
  await start({generation:0,listeningImageProof:ready.body.proof}).expect(409);
  await start({examSessionToken:staleToken,listeningImageProof:ready.body.proof}).expect(409);
  assert.equal(await readClock(), null);
  content = build('<img src="/new-map.png">');
  await start({listeningImageProof:ready.body.proof}).expect(409);
  const fresh = await client.post(base + 'listening-images').send(scope).expect(200);
  clock += 300001;
  await start({listeningImageProof:fresh.body.proof}).expect(409);
  assert.equal(await readClock(), null);
  const retry = await client.post(base + 'listening-images').send(scope).expect(200);
  await start({listeningImageProof:retry.body.proof}).expect(200);
  const startedAt = await readClock();
  assert.ok(startedAt);
  await start({listeningImageProof:retry.body.proof}).expect(200);
  assert.deepEqual(await readClock(), startedAt);
  await client.post(base + 'start').send({examSessionToken:token}).expect(200);
  await db.query("UPDATE assessment.term_test_exam_session SET prepared_at=now() WHERE id=$1",[staleToken]);
  const listeningFirst = {examSessionToken:staleToken,generation:0};
  const early = await client.post(base + 'listening-images').send(listeningFirst).expect(200);
  assert.deepEqual(early.body.images, ['/new-map.png']);
  const waiting = await db.query('SELECT listening_started_at FROM assessment.term_test_exam_session WHERE id=$1',[staleToken]);
  assert.equal(waiting.rows[0].listening_started_at,null);
  await client.post(base + 'start').send({...listeningFirst,listeningImageProtocolVersion:1,listeningImageProof:early.body.proof}).expect(200);
});
