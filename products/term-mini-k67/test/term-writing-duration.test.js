import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import request from 'supertest';
import { createTermTestAssetService } from '../src/term-test-assets.js';
import { createMiniFixture } from './helpers/mini-answer-sheet-fixture.js';

test('Writing uses one duration for the exam clock and instructions, only for Term 1 and 2', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'term-writing-duration-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = createTermTestAssetService({ assetDir: root, sessionSecret: 'fixture-only-secret-for-writing-duration' });
  for (const [baseTestSlug, timing, minutes] of [
    ['term-test-1', { readingMinutes: 60, writingMinutes: 40 }, 45],
    ['term-test-2', undefined, 75],
    ['pretest-lesson-16', { readingMinutes: 20 }, 0],
    ['mini-test-lesson-5', undefined, 0]
  ]) {
    const dir = path.join(root, baseTestSlug);
    await fs.mkdir(dir);
    const input = { baseTestSlug, ...(timing && { timing }) };
    await fs.writeFile(path.join(dir, 'content.json'), JSON.stringify(input));
    const content = await service.getContent(baseTestSlug);
    assert.equal(service.getTiming(baseTestSlug).writingDurationMinutes, minutes, baseTestSlug);
    assert.deepEqual(content, minutes ? { baseTestSlug, timing: { ...timing, writingMinutes: minutes } } : input);
    assert.equal(await service.getContent(baseTestSlug), content);
  }
});

test('Only unstarted pre-cutover Term packages are blocked and the Listening report permit is unchanged', async t => {
  const service = createTermTestAssetService({ assetDir: '.', sessionSecret: 'synthetic-only-writing-time-fixture-secret' });
  const assets = {
    supports: service.supports, getTiming: service.getTiming, getSessionAudioKey: service.getSessionAudioKey,
    getContent: baseTestSlug => ({ baseTestSlug, writing: { tasks: [] } })
  };
  const fixture = await createMiniFixture({
    completeSchema: true, examOrder: true, assets, term1CbtJourneyMode: 'on', term2CbtJourneyMode: 'on'
  });
  t.after(() => fixture.db.close());
  const api = request(fixture.app);
  const identity = { classCode: 'IC2304', studentRef: '11111111-1111-4111-8111-111111111111' };
  for (const slug of ['term-test-1', 'term-test-2']) {
    await fixture.db.query(`INSERT INTO assessment.test_definition
      (slug,title,version,listening_definition,reading_definition,is_active)
      SELECT $1,$1,1,listening_definition,reading_definition,true
      FROM assessment.test_definition WHERE slug='mini-test-lesson-5'`, [slug]);
    const url = '/api/term-tests/' + slug;
    const prepared = await api.post(url + '/session/prepare').send({
      ...identity, examMode: 'lis_first', examDelivery: 'cbt', orderClientVersion: 1
    }).expect(201);
    const scope = { examSessionToken: prepared.body.examSessionToken, generation: 0, deviceProof: 'a'.repeat(64) };
    const prefix = url + '/cbt-journey/';
    const offer = await api.post(prefix + 'prepare').send({ ...identity, ...scope }).expect(200);
    const getJourney = async () => (await fixture.db.query(
      'SELECT * FROM assessment.term_k67_cbt_journey WHERE session_id=$1', [scope.examSessionToken]
    )).rows[0];
    const row = await getJourney();
    // Listening incident reports and old receipts both use the original signature.
    const permit = createHmac('sha256', 'synthetic-mini-offline-secret-at-least-32-bytes')
      .update([offer.body.version, row.session_id, row.generation, row.student_ref, row.device_hash, row.audio_hash].join(':'))
      .digest('hex');
    assert.equal(offer.body.permit, permit);
    assert.equal(offer.body.timing.writingDurationMinutes, slug === 'term-test-1' ? 45 : 75);
    const post = (action, token, body = {}) => api.post(prefix + action)
      .set('x-term2-permit', token).send({ ...scope, ...body });
    const preparedAt = value => fixture.db.query(
      'UPDATE assessment.term_test_exam_session SET prepared_at=$1 WHERE id=$2', [value, scope.examSessionToken]
    );
    await preparedAt('2026-12-13T23:59:59Z');
    await post('begin', permit, { deviceProof: 'b'.repeat(64) }).expect(403);
    const stale = await post('begin', permit).expect(409);
    assert.match(stale.body.message, /Writing.*tab mới/);
    assert.deepEqual(await getJourney(), row);
    await preparedAt('2026-12-14T00:00:00Z');
    const started = await post('begin', permit).expect(200);
    await preparedAt('2026-12-13T23:59:59Z');
    assert.equal((await post('begin', permit).expect(200)).body.activatedAt, started.body.activatedAt);

    const receipt = { operationId: randomUUID(), section: 'writing' };
    await fixture.db.query('UPDATE assessment.term_k67_cbt_journey SET sections=$1 WHERE session_id=$2',
      [JSON.stringify({ writing: receipt }), scope.examSessionToken]);
    const read = await post('status', permit, receipt).expect(200);
    assert.deepEqual(read.body.receipt, receipt);
    await post('status', '0'.repeat(64), receipt).expect(403);
  }
});
