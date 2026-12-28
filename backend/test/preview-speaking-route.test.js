import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const source_sha256 = '077fd4ca1b006d918afb6ae959f44be6e0feaf588f832e880e29d33bac94d23e';
const cli = fileURLToPath(new URL('../scripts/preview-speaking-route.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], {encoding:'utf8'});

test('route evidence binds the exact Mapping source and distinguishes the default', () => {
  for (const [assignment_code,page_path] of [
    ['67-speaking-paraphrase','index.html'], ['67-speaking-lam_ro','lesson-3.html'],
    ['67-speaking-ly_do_hanh_vi-clone','lesson-6.html'], ['67-speaking-new2',null]
  ]) {
    const result = run(assignment_code);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {assignment_code, page_path, source_sha256});
  }
});

test('only one Speaking code is accepted', () => {
  for (const args of [[], ['67-speaking-'], ['67-speaking-a','extra'], ['x67-speaking-a'],
                      ['67-speaking-a/'], ['67-speaking-A'], ['67-speaking-:']]) {
    const result = run(...args);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Error: Expected one Speaking assignment code/);
  }
});
