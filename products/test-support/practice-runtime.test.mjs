import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, copyFile, mkdir, access, writeFile, rm, readFile, unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {plan,sync} from './work-runtime-sync.mjs';

const pins = {
  "test-work-runtime.js": "0236bb25d6175bf11251aeac5e62fdb3721ced50e29949bb998bcaebc689b52a",
  "test-state-runtime.js": "d6423bede29f255dce1f82a724998be1cd20f9cd3787fcd7f093ba4e0042bb55",
  "test-practice-observation.js": "06ec775227873831588da8ad8a7bc1862cba84be5ccd346fabdf1e66da6836b5",
  "test-practice-history.js": "85da1a55ef52419b6b001a68e864d54623da3511261c47c9cd651ddc25025516",
  "test-practice-student-progress.js": "daa9db29ba4813209cc4aa425bb671ceedbed2af101656b8666b8373f6ff352e"
};
const history = 'test-practice-history.js';
test('Practice release parity and historical route isolation', async t => {
  const dir = await mkdtemp(join(tmpdir(),'practice-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const out = join(dir,'package');
  await writeFile(join(dir,'package.json'),'{"type":"module"}');
  await assert.rejects(sync('--write',out), /Expected/);
  assert.equal(await sync('--export',out),10);
  const files = await plan();
  for(const product of ['reading-practice','listening-practice']){
    const listening = product==='listening-practice';
    for(const [name,sha] of Object.entries(pins)){
      const key=product+'/src/'+name;
      const expected=listening&&name===history?'adceb96afe24d71019c52683793f82885fd3fba3d35d08c208fd6dfbd73c74ed':sha;
      assert.equal(createHash('sha256').update(files.get(key)).digest('hex'),expected,key);
      assert.equal(await readFile(join(out,key),'utf8'),files.get(key));
    }
    const {projectPracticeHistory} = await import(pathToFileURL(join(out,product,'src',history)));
    const attempts=['full','parts34','full'].map((route,i)=>({route,id:String(i),answers:{21:'yes'},notes:'private',finalScore:0}));
    const value={attempts,firstCompleted:1};
    const before=structuredClone(value);
    assert.equal(projectPracticeHistory(value),value);
    const compact=projectPracticeHistory(value,{enabled:true});
    assert.deepEqual(compact.attempts.map(a=>a.route),listening?['full','parts34','full']:[undefined,undefined,'full']);
    assert.equal(compact.attempts[1].notes,undefined);
    assert.equal(compact.attempts[1].finalScore,0);
    assert.equal(compact.firstCompleted,1);
    const selected=projectPracticeHistory(value,{enabled:true,selectedAttemptId:'1'});
    assert.equal(selected.attempts[1].notes,'private');
    assert.equal(selected.attempts[1].route,'parts34');
    assert.throws(()=>projectPracticeHistory(value,{enabled:true,selectedAttemptId:'absent'}),/HISTORY_ATTEMPT_NOT_FOUND/);
    assert.deepEqual(value,before);
  }
  assert.equal(await sync('--check',out),10);
  const target=join(out,'listening-practice/src',history);
  await writeFile(target,'edited');
  await unlink(join(out,'reading-practice/src/test-state-runtime.js'));
  await assert.rejects(sync('--check',out),/reading-practice.*test-state-runtime.*listening-practice.*test-practice-history/);
  await assert.rejects(sync('--export',out),{code:'EEXIST'});
  assert.equal(await readFile(target,'utf8'),'edited');
});

test('History schema changes cannot produce a silent fallback or a partial export', async t => {
  const root = await mkdtemp(join(tmpdir(),'schema-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const src=join(root,'backend/src');
  const tools=join(root,'products/test-support');
  await mkdir(src,{recursive:true});
  await mkdir(tools,{recursive:true});
  await copyFile(new URL('./work-runtime-sync.mjs',import.meta.url),join(tools,'sync.mjs'));
  const isolated=await import(pathToFileURL(join(tools,'sync.mjs')));
  for(const name of Object.keys(pins))
    await copyFile(new URL('../../backend/src/'+name,import.meta.url),join(src,name));
  const original=await readFile(join(src,history),'utf8');
  const marker="const fields=['id',";
  for(const wrong of [original.replace(marker,"const fields=['no',"),original+marker,
      original.replace(marker, marker+"'route',")]){
    await writeFile(join(src,history),wrong);
    const output=join(root,'release');
    await assert.rejects(isolated.sync('--export',output),/Review the Listening history projection/);
    await assert.rejects(access(output),{code:'ENOENT'});
  }
});
