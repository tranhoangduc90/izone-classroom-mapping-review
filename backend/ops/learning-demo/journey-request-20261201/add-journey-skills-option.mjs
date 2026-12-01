import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const [routerPath] = process.argv.slice(2);
const expectedRouterSha = '391af1be8608cb4f58a631296274e6f023dd06ddc0650529cb94be22456cc854';
const original = readFileSync(routerPath);
assert.equal(createHash('sha256').update(original).digest('hex'), expectedRouterSha,
  'Expected the pinned Progress Log demo router');

const schema = /const studentJourneySchema = z\.union\(\[[\s\S]+?\r?\n\]\);/;
const source = original.toString('utf8');
const [current] = source.match(schema) ?? [];
assert.ok(current, 'Expected a strict student journey schema');
const newline = source.includes('\r\n') ? '\r\n' : '\n';
const declaration = [
  'const demoCourseJourneySchema = z.union(studentJourneySchema.options.map(identity =>',
  '  identity.extend({ includeSkills: z.boolean().optional() })',
  '));'
].join(newline);
const handler = [
  "  router.post('/student/course-journey', journeyLimiter, asyncRoute(async (req, res) => {",
  "    const input = parseOrReply(studentJourneySchema, req.body, res, 'INVALID_PROGRESS_LINK');"
].join(newline);
assert.equal(source.split(handler).length, 2, 'Expected one course journey handler');
const response = "    return res.json({ ok: true, journey });";
const currentHandler = handler + newline + [
  "    if (!input) return;",
  "    const journey = await service.getStudentCourseJourney(input);",
  "    res.set('Cache-Control', 'no-store');",
  response,
].join(newline);
assert.equal(source.split(currentHandler).length, 2, 'Expected one legacy Journey response');
const normalized = [
  "    const sessions = journey.sessions.map(session => ({",
  "      ...session, portalSessionNumber: session.portalSessionNumber ?? null",
  "    }));",
  "    return res.json({ ok: true, journey: { ...journey, sessions } });",
].join(newline);
const updated = source.replace(schema, () => current + newline + declaration)
  .replace(currentHandler, currentHandler
    .replace('parseOrReply(studentJourneySchema', 'parseOrReply(demoCourseJourneySchema')
    .replace(response, () => normalized));
writeFileSync(routerPath, updated);
