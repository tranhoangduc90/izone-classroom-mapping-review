import {createHash, createHmac, timingSafeEqual} from 'node:crypto';
import {z} from 'zod';

const PROOF_TTL_MS = 5 * 60 * 1000;
const PROTECTED_SLUGS = new Set(['term-test-1', 'term-test-2', 'mini-test-lesson-5', 'pretest-lesson-16']);
const scopeSchema = z.object({
  examSessionToken: z.uuid(),
  generation: z.number().int().min(0).max(2147483647),
});
const proofPattern = /^(\d{13})\.([a-f0-9]{64})\.([a-f0-9]{64})$/;

const findImageSession = `
SELECT s.generation, s.listening_submitted_at,
       COALESCE(a.exam_mode, 'lis_first') AS exam_mode,
       a.reading_submitted_at
FROM assessment.term_test_exam_session s
LEFT JOIN assessment.term_test_attempt a
  ON a.id = s.attempt_id AND a.exam_session_id = s.id
  AND a.generation = s.generation AND a.superseded_at IS NULL
WHERE s.id = $1::uuid AND s.test_slug = $2
  AND s.generation = $3::integer
  AND s.superseded_at IS NULL AND s.attempt_mode <> 'answer_sheet'
  AND (s.attempt_id IS NULL OR a.id IS NOT NULL)
  AND (
    s.prepared_at >= now() - interval '8 hours' OR
    (a.exam_mode = 'read_first' AND a.reading_submitted_at IS NOT NULL AND a.completed_at IS NULL)
  );`;

export function requiredListeningImages(content) {
  if (!Array.isArray(content?.listening?.sections)) throw new Error('LISTENING_PACKAGE_UNAVAILABLE');
  const sources = new Set();
  const tag = /<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  const attribute = /\s+([^\s="'<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g;
  for (const section of content.listening.sections) {
    if (typeof section.html !== 'string') throw new Error('LISTENING_PACKAGE_UNAVAILABLE');
    const html = section.html.replace(/<!--[\s\S]*?-->/g, '');
    for (const image of html.matchAll(tag)) {
      const match = [...image[0].matchAll(attribute)].find(part => part[1].toLowerCase() === 'src');
      const src = match && (match[2] ?? match[3] ?? match[4]).replaceAll('&amp;', '&').trim();
      const inlinePng = src?.length <= 2 * 1024 * 1024 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(src);
      if (!src || (!inlinePng && (!/^(?:https?:\/\/|\/(?!\/)|\.{1,2}\/|[A-Za-z0-9_-])/.test(src)
        || /^[a-z][a-z\d+.-]*:(?!\/\/)/i.test(src) || /[\s<>"'\\]/.test(src)))) {
        throw new Error('LISTENING_PACKAGE_IMAGE_INVALID');
      }
      sources.add(src);
    }
  }
  return [...sources];
}

const imageDigest = images => createHash('sha256').update(JSON.stringify(images)).digest('hex');

function signedProof(assets, slug, scope, expiry, digest) {
  return createHmac('sha256', assets.getSessionAudioKey(slug, scope.examSessionToken))
    .update(JSON.stringify(['listening-images-v1', slug, scope.examSessionToken, scope.generation, expiry, digest]))
    .digest('hex');
}

export function mountListeningImagePreparation(app, {pool, assets, limiter, wrap, supports, now = Date.now}) {
  function reject(res, status, error, message) {
    return res.status(status).json({ok: false, error, message});
  }

  app.post('/api/term-tests/:testSlug/session/listening-images', limiter, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store, private');
    const slug = req.params.testSlug;
    const input = scopeSchema.safeParse(req.body);
    if (!input.success || !PROTECTED_SLUGS.has(slug) || !supports(slug)) {
      return reject(res, 400, 'INVALID_EXAM_SESSION', 'Phiên tải ảnh Listening không hợp lệ.');
    }
    const scope = input.data;
    const result = await pool.query(findImageSession, [scope.examSessionToken, slug, scope.generation]);
    const row = result.rows[0];
    if (!row) return reject(res, 404, 'EXAM_SESSION_NOT_FOUND', 'Phiên tải ảnh đã hết hạn hoặc không còn hiệu lực.');
    if (row.exam_mode === 'read_first' && !row.reading_submitted_at) {
      return reject(res, 409, 'SECTION_NOT_OPEN', 'Ảnh đề Listening chỉ mở khi bài Reading đã được ghi nhận.');
    }
    if (row.listening_submitted_at) return reject(res, 409, 'LISTENING_LOCKED', 'Listening của lượt này đã nộp.');
    const images = requiredListeningImages(await assets.getContent(slug));
    const digest = imageDigest(images);
    const expiry = now() + PROOF_TTL_MS;
    const proof = `${expiry}.${digest}.${signedProof(assets, slug, scope, expiry, digest)}`;
    return res.json({ok: true, images, proof});
  }));

  app.post('/api/term-tests/:testSlug/session/start', wrap(async (req, res, next) => {
    if (req.body?.listeningImageProtocolVersion === undefined) return next();
    const slug = req.params.testSlug;
    const input = scopeSchema.safeParse(req.body);
    const match = typeof req.body?.listeningImageProof === 'string' && req.body.listeningImageProof.match(proofPattern);
    if (req.body.listeningImageProtocolVersion === 1 && input.success && match &&
        PROTECTED_SLUGS.has(slug) && supports(slug)) {
      const expiry = Number(match[1]);
      const current = now();
      if (expiry > current && expiry <= current + PROOF_TTL_MS &&
          timingSafeEqual(Buffer.from(match[3], 'hex'), Buffer.from(signedProof(assets, slug, input.data, expiry, match[2]), 'hex')) &&
          match[2] === imageDigest(requiredListeningImages(await assets.getContent(slug)))) {
        return next();
      }
    }
    return reject(res, 409, 'LISTENING_IMAGES_NOT_PREPARED', 'Hãy tải và kiểm tra ảnh Listening trước khi bắt đầu.');
  }));
}
