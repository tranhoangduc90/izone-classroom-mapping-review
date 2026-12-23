import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

function example(audio){
 const code='fixture_shared_lesson',totalMs=60000;
 const passage={A:'Green roof.'},g={id:'first',kind:'completion',label:'Note Completion',start:1,end:1};
 const lesson={code,lesson:1,title:'House',paragraphs:['A'],groups:[g],totalMs};
 if(audio)Object.assign(lesson,{audioMs:50000,reviewMs:10000});
 const paragraph={runs:[{text:passage.A}]};
 const entry={number:1,kind:g.kind,answer:['roof'],prompt:paragraph,reason:[paragraph],
  evidenceGroups:[{paragraph:'A',speaker:'',paragraphs:[paragraph],marks:[{start:6,end:10}]}]};
 return {code,version:'v1',totalMs,key:{1:['roof']},
  explanations:{entries:{1:entry},...(audio?{passage}:{})},
  definition:{authored:true,lesson,mcq:[],groups:[{...g,maxWords:1,instruction:'Write ONE WORD.',questions:[{n:1,text:'Green ___.'}]}],
   ...(audio?{audio:{durationMs:50000,sha256:'a'.repeat(64)}}:{passage})}};
}
for(const skill of ['reading','listening']){
 const listening=skill==='listening';
 const validator=fileURLToPath(new URL('../../products/'+skill+'-practice/tools/validate-authored.mjs',import.meta.url));
 const run=(t,data,error)=>{
  const dir=mkdtempSync(join(tmpdir(),'practice-validate-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'lesson.json');
  writeFileSync(file,JSON.stringify(data));
  const r=spawnSync(process.execPath,[validator,file],{encoding:'utf8',timeout:10000});
  assert.equal(r.status,error?1:0,r.stderr);
  if(error){assert.equal(r.stdout,'');assert.equal(r.stderr.trim(),error);}
  else assert.deepEqual(JSON.parse(r.stdout),{outcome:'passed',code:data.code,questionCount:1});
 };
 test(skill+' accepts its own format regardless of code prefix',t=>run(t,example(listening)));
 test(skill+' rejects other format',t=>run(t,example(!listening),listening?'LISTENING_AUDIO_REQUIRED':'READING_AUDIO_UNEXPECTED'));
 test(skill+' requires boolean true',t=>{const b=example(listening);b.definition.authored='true';run(t,b,'AUTHORED_LESSON_REQUIRED');});
 for(const bad of [null,{}, {definition:{}},{definition:{authored:true}},{definition:{authored:true,lesson:null}}])
  test(skill+' requires lesson metadata '+JSON.stringify(bad),t=>run(t,bad,'AUTHORED_LESSON_REQUIRED'));
 test(skill+' rejects false after full metadata',t=>{
  const b=example(listening);b.definition.authored=false;run(t,b,'AUTHORED_LESSON_REQUIRED');
 });
 for(const field of ['audio','audioMs'])test(skill+' validates '+field+' independently',t=>{
  const b=example(listening),d=b.definition;
  if(field==='audio')d.audio=listening?undefined:{};
  else d.lesson.audioMs=listening?'50000':50000;
  run(t,b,listening?'LISTENING_AUDIO_REQUIRED':'READING_AUDIO_UNEXPECTED');
 });
}
