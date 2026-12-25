import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, linkSync, symlinkSync, rmSync, renameSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const build=resolve('packages/docs-status-format/build.mjs');
const digest=b=>createHash('sha256').update(b).digest('hex');
const before='// synthetic old formatter\n', pin=digest(before);
const check='--check-homework', write='--write-homework';
const cleanup=[];
after(()=>{for(const root of cleanup)rmSync(root,{recursive:true,force:true});});
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'gate-'));
 cleanup.push(root);
 const dir=join(root,'backend/src/reading-listening67');
 mkdirSync(dir,{recursive:true});
 return {root,file:join(dir,'docs-status-format.js')};
}
function run(args, expected, hook){
 const result=spawnSync(process.execPath,[...(hook?['--require',hook]:[]),build,...args],{encoding:'utf8',timeout:4000});
 assert.equal(result.signal,null);
 if(expected){
  assert.equal(result.status,1);
  assert.match(result.stderr.split('\n').find(l=>l.startsWith('Error:'))??'',expected);
 }else assert.equal(result.status,0);
}
test('Practice check stays independent and invalid Homework arguments get usage',()=>{
 run(['--check']);
 const {root,file}=fixture();
 writeFileSync(file,before);
 for(const args of [[check],[check,'   '],[check,root,pin],[write,root],[write,root,'x'+pin],[write,root,pin+'x']])
  run(args,/sha256/i);
 run([write,root,'0'.repeat(64)],/changed/i);
 assert.equal(readFileSync(file,'utf8'),before);
});
test('reject nonregular and aliased targets without touching backing file',()=>{
 for(const kind of ['directory','symlink','hardlink','parentlink']){
  const {root,file}=fixture();
  const backing=join(root,'control.js');
  writeFileSync(backing,before);
  if(kind==='directory')mkdirSync(file);
  if(kind==='hardlink')linkSync(backing,file);
  if(kind==='symlink')symlinkSync(backing,file);
  if(kind==='parentlink'){
   const parent=join(root,'backend/src/reading-listening67');
   const moved=join(root,'control');
   renameSync(parent,moved);
   writeFileSync(join(moved,'docs-status-format.js'),before);
   symlinkSync(moved,parent,'dir');
  }

  run([write,root,pin],/regular/i);
  if(kind==='parentlink')assert.equal(readFileSync(file,'utf8'),before);
  assert.equal(readFileSync(backing,'utf8'),before);
 }
});
test('skip identical output and allow normalized CRLF on check',()=>{
 const {root,file}=fixture();
 const output=readFileSync('products/reading-practice/src/docs-status-format.js','utf8');
 writeFileSync(file,output);
 const hook=join(root,'readonly.cjs');
 writeFileSync(hook,"require('node:fs').writeFileSync=()=>{throw Error('unexpected write')};require('node:module').syncBuiltinESMExports()");
 run([write,root,digest(output)],null,hook);
 writeFileSync(file,output.replaceAll('\n','\r\n'));
 run([check,root]);
});
test('refuse if a concurrent writer changes the target after the first read',()=>{
 const {root,file}=fixture(),hook=join(root,'race.cjs');
 writeFileSync(file,before);
 writeFileSync(hook,`const fs=require('node:fs'),read=fs.readFileSync;
 let changed=false;
 fs.readFileSync=(p,...a)=>{
  const result=read(p,...a);
  if(!changed&&String(p).endsWith('/docs-status-format.js')){changed=true;fs.writeFileSync(p,'concurrent synthetic edit')}
  return result;
 };
 require('node:module').syncBuiltinESMExports();`);
 run([write,root,pin],/changed/i,hook);
 assert.equal(readFileSync(file,'utf8'),'concurrent synthetic edit');
});
