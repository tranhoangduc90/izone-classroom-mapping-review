import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

test('Homework uses the same output without editing unreviewed bytes',t=>{
  const root=mkdtempSync(join(tmpdir(),'docs-format-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'backend','src','reading-listening67');
  mkdirSync(dir,{recursive:true});
  const file=join(dir,'docs-status-format.js');
  const run=(...args)=>spawnSync(process.execPath,[fileURLToPath(new URL('./build.mjs',import.meta.url)),...args],{encoding:'utf8'});
  const old='// fixture UTF-8 · Đã ghi\r\n';
  const sha=createHash('sha256').update(old).digest('hex');
  assert.notEqual(run('--write-homework',root,sha).status,0);
  writeFileSync(file,old);
  assert.match(run('--check-homework',root).stderr,/Stale Reading/);
  assert.notEqual(run('--write-homework',root).status,0);
  assert.notEqual(run('--write-homework',root,sha,'extra').status,0);
  assert.notEqual(run('--write-homework',root,'0'.repeat(64)).status,0);
  assert.equal(readFileSync(file,'utf8'),old);
  const built=run('--write-homework',root,sha);
  assert.equal(built.status,0,built.stderr);
  assert.equal(run('--check-homework',root).status,0);
  assert.notEqual(run('--write-homework',root,sha).status,0);
  for(const skill of ['reading','listening']){
    const ref=new URL('../../products/'+skill+'-practice/src/docs-status-format.js',import.meta.url);
    assert.equal(readFileSync(file,'utf8'),readFileSync(ref,'utf8').replaceAll('\r\n','\n'));
  }
});
