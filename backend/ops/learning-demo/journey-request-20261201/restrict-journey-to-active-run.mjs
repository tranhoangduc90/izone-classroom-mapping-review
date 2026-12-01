import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const [path] = process.argv.slice(2);
const bytes = readFileSync(path);
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  '0de736658e469f11784649c9e96e0a70f9d9c9f735fdcc4282980bde0f8be45e',
  'Expected the pinned Progress Log demo adapter');
const before = "    if (!/^[A-Za-z0-9_-]{32,200}$/.test(accessToken)) return next();\n    try {\n      const active = await pool.query(`SELECT 1 FROM learning.student_progress_access AS access\n        JOIN learning_demo.run AS run ON run.class_id = access.erp_course_class_id\n        WHERE access.token_hash = $1 AND run.reset_at IS NULL AND run.expires_at > now()`,\n      [sha256(accessToken)]);";
const after = "    const publicToken = String(req.body?.publicToken || '');\n    const hasAccessToken = /^[A-Za-z0-9_-]{32,200}$/.test(accessToken);\n    const hasPublicToken = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(publicToken);\n    if (hasAccessToken === hasPublicToken) return next();\n    try {\n      const active = hasAccessToken\n        ? await pool.query(`SELECT 1 FROM learning.student_progress_access AS access\n            JOIN learning_demo.run AS run ON run.class_id = access.erp_course_class_id\n            WHERE access.token_hash = $1 AND run.reset_at IS NULL AND run.expires_at > now()`,\n          [sha256(accessToken)])\n        : await pool.query(`SELECT 1 FROM learning.form_assignment AS assignment\n            JOIN learning_demo.run AS run ON run.assignment_id = assignment.id\n            WHERE assignment.public_token = $1::uuid AND run.reset_at IS NULL AND run.expires_at > now()`,\n          [publicToken]);";
const source = bytes.toString('utf8');
const newline = source.includes('\r\n') ? '\r\n' : '\n';
const from = before.replaceAll('\n', newline);
assert.equal(source.split(from).length, 2, 'Expected one legacy Journey guard');
writeFileSync(path, source.replace(from, () => after.replaceAll('\n', newline)));
