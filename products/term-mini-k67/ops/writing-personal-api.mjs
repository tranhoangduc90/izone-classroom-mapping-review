import { createHash, randomUUID } from 'node:crypto';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const valid = value => typeof value === 'string' && uuid.test(value);

// Mount only on the teacher app with its existing cookie / origin checks.
// The approval connection is dedicated to a single family and has no table grants.
export function mountPersonalWriting(app, { authenticate, approvalPool, family }) {
  const schema = family === 'k56' ? 'assessment_k56' : family === 'k67' ? 'assessment' : null;
  if (!schema || !approvalPool) throw new Error('WRITING_REVIEW_CONFIG');
  const base = '/teacher/writing/first-review';
  for (const action of ['preview', 'confirm', 'receipt']) {
    app.post(base + '/' + action, (req, res, next) => {
      res.set('Cache-Control', 'private, no-store');
      next();
    }, authenticate, async (req, res) => {
      const fail = (status, error) => res.status(status).json({ ok: false, error });
      if (req.authSource !== 'session' || !req.teacherSessionToken) return fail(403, 'PERSONAL_SESSION_REQUIRED');
      const { attempt, receipt, snapshot } = req.body ?? {};
      if (!valid(attempt) || (action !== 'preview' && !valid(receipt))) return fail(400, 'INVALID_REFERENCE');
      const digest = createHash('sha256').update(req.teacherSessionToken).digest();
      const read = async (fn, args) => {
        const params = args.map((_, i) => '$' + (i + 1)).join(',');
        const result = await approvalPool.query('SELECT ' + schema + '.writing_personal_' + fn + '(' + params + ') AS value', args);
        return result.rows[0].value;
      };
      try {
        if (action === 'preview') {
          const doc = await read('preview', [attempt, digest]);
          if (doc?.snapshot?.attempt !== attempt) return fail(409, 'REOPEN_REVIEW');
          return res.json({ ok: true, receipt: randomUUID(), snapshot: doc.snapshot, items: doc.items });
        }
        if (action === 'receipt') {
          const found = await read('receipt', [attempt, receipt, digest]);
          return res.json({ ok: true, receipt, state: found === true ? 'confirmed' : 'unverified' });
        }
        if (snapshot?.attempt !== attempt) return fail(409, 'REOPEN_REVIEW');
        const saved = await read('confirm', [attempt, JSON.stringify(snapshot), receipt, digest]);
        if (saved !== receipt) return fail(503, 'CHECK_RECEIPT');
        return res.json({ ok: true, receipt, state: 'confirmed' });
      } catch (err) {
        if (err.code === '42501') return fail(403, 'PERSONAL_SESSION_REQUIRED');
        if (err.message === 'FIRST_REVIEW_CHANGED' || err.message === 'FIRST_REVIEW_CONFLICT')
          return fail(409, 'REOPEN_REVIEW');
        return fail(503, action === 'preview' ? 'REVIEW_UNAVAILABLE' : 'CHECK_RECEIPT');
      }
    });
  }
}
