// Offline, one assignment code only. Emit no document, class or query parameters.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {speakingCopyUrl} from '../src/speaking-classroom-copies.js';

const [, , assignment_code] = process.argv;
if (process.argv.length !== 3 || !/^67-speaking-[a-z0-9_-]+$/.test(assignment_code)) {
  throw Error('Expected one Speaking assignment code');
}
const source = readFileSync(new URL('../src/speaking-classroom-copies.js', import.meta.url));
const source_sha256 = createHash('sha256').update(source).digest('hex');
const url = speakingCopyUrl({assignmentCode: assignment_code});
const page = new URL(url).pathname.split('/').at(-1) || 'index.html';
// Unknown codes also go to the Lesson 3 default. Do not attest those routes.
const page_path = page === 'lesson-3.html' && assignment_code !== '67-speaking-lam_ro' ? null : page;
console.log(JSON.stringify({assignment_code, page_path, source_sha256}));
