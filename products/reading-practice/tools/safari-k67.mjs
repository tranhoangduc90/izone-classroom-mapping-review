import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const pages = resolve(process.argv[2]);
const directory = await mkdtemp(join(tmpdir(), 'izone-k67-native-safari-'));
const fixturePath = join(directory, 'content.json');
const origin = 'http://127.0.0.1:8996';
const driverOrigin = 'http://127.0.0.1:4444';
const expected = 3600000;
const ranges = [[1, 13], [14, 26], [27, 40]];
const paragraph = text => ({runs: [{text}]});
const passages = ranges.map(([start,end], index) => {
  const id = `p${index + 1}`;
  return {id, label:`Passage ${index + 1}`, title:`Synthetic passage ${index + 1}`, start,end,paragraphs:[`${id}_A`]};
});
const sentence = 'The river flows beside a wide field with tall grasses and smooth stones. ';
const groups = ranges.map(([start,end], index) => ({id:`g${index + 1}`,kind:'completion',label:'Completion',start,end,instruction:'ONE WORD ONLY',
  questions:Array.from({length:end-start+1},(_,i)=>({n:start+i,text:'The place is a ___.',maxWords:1}))}));
const questions = Array.from({length:40},(_,index)=>index+1);
const code = 'full-reading-native-safari-fixture';
const content = {code, version:'full-fixture-v1', totalMs:expected,
  definition:{authored:true, lesson:{code,lesson:914,title:'Synthetic K67 full Reading',totalMs:expected,passages,
      paragraphs:passages.flatMap(p=>p.paragraphs),groups:groups.map(({questions,instruction,...group})=>group)},
    passage:Object.fromEntries(passages.map(p=>[p.paragraphs[0],sentence.repeat(35).trim()])),groups,mcq:[]},
  key:Object.fromEntries(questions.map(n=>[n,['river']])),
  explanations:{entries:Object.fromEntries(questions.map(n=>{
    const part=passages.find(p=>n>=p.start&&n<=p.end);
    return [n,{number:n,kind:'completion',answer:['river'],prompt:paragraph('The place is a ___.'),reason:[paragraph('The source identifies a river.')],
      evidenceGroups:[{paragraph:part.paragraphs[0],speaker:'',paragraphs:[paragraph(sentence.trim())],marks:[{start:4,end:9,background:'#fff2cc'}]}]}];
  }))}};
await writeFile(fixturePath, JSON.stringify(content));
const service = spawn(process.execPath,[fileURLToPath(new URL('./preview.mjs',import.meta.url)),fixturePath,pages,directory,'8996','shared'],{stdio:['ignore','inherit','inherit']});
const driver = spawn('/usr/bin/safaridriver',['-p','4444'],{stdio:['ignore','inherit','inherit']});
const elementKey = 'element-6066-11e4-a52e-4f735466cecf';
let sessionId;
const checks = [];

async function webdriver(path, body) {
  const options = body === undefined ? {} : {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)};
  const response = await fetch(`${driverOrigin}${path}`,options);
  const {value} = await response.json();
  if (!response.ok || value?.error) throw new Error(`${path}: ${value?.error} ${value?.message}`);
  return value;
}

async function until(probe, description, seconds=20) {
  const end=Date.now()+seconds*1000;
  while(Date.now()<end){
    const result=await probe();
    if(result)return result;
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

const session = (path,body) => webdriver(`/session/${sessionId}${path}`,body);
const evalInSafari = (script,args=[]) => session('/execute/sync',{script,args});
const current = () => evalInSafari('return structuredClone(window.ReadingInteractionBridge.current())');
const ready = () => until(()=>evalInSafari('return !!window.ReadingInteractionBridge?.writable()'),'writable Reading worksheet');

async function click(selector) {
  await until(()=>evalInSafari('return [...document.querySelectorAll(arguments[0])].some(e=>e.getClientRects().length&&!e.disabled)',[selector]),selector);
  const element=await session('/element',{using:'css selector',value:selector});
  await session(`/element/${element[elementKey]}/click`,{});
}

async function choose(selector,value) {
  await until(()=>evalInSafari('return [...(document.querySelector(arguments[0])?.options||[])].some(o=>o.value===arguments[1])',[selector,value]),selector);
  await evalInSafari('const el=document.querySelector(arguments[0]);el.value=arguments[1];el.dispatchEvent(new Event("change",{bubbles:true}));',[selector,value]);
}

async function selectPassage(start,end) {
  await evalInSafari(`
    const p=[...document.querySelectorAll('#passage-scroll .cbt-passage-paragraph p')].find(node=>node.getClientRects().length);
    p.scrollIntoView({block:'start'});
    const walk=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    let traversed=0, hasStart=false, hasEnd=false;
    for(let node;(node=walk.nextNode());){
      const next=traversed+node.length;
      if(!hasStart&&arguments[0]<next){range.setStart(node,arguments[0]-traversed);hasStart=true;}
      if(hasStart&&arguments[1]<=next){range.setEnd(node,arguments[1]-traversed);hasEnd=true;break;}
      traversed=next;
    }
    if(!hasEnd)throw new Error('Cannot select fixture passage text');
    const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  `,[start,end]);
}

try {
  await Promise.all([
    until(async()=>{if(service.exitCode!==null)throw new Error('Reading preview exited');try{return (await fetch(`${origin}/api/health`)).ok}catch{return false}},'Reading preview',40),
    until(async()=>{if(driver.exitCode!==null)throw new Error('SafariDriver exited');try{return (await webdriver('/status')).ready}catch{return false}},'SafariDriver',40)
  ]);
  const fixture=JSON.parse(await readFile(join(directory,'open.json'),'utf8'));
  assert.equal(new URL(fixture.entryUrl).origin,origin);
  const opened=await webdriver('/session',{capabilities:{alwaysMatch:{browserName:'safari'}}});
  sessionId=opened.sessionId;
  const {browserName,browserVersion,platformName}=opened.capabilities;
  assert.equal(browserName.toLowerCase(),'safari');
  assert.match(platformName,/mac/i);
  assert.ok(browserVersion);
  console.log(`Safari WebDriver is ready: ${browserName} ${browserVersion} on ${platformName}`);
  await session('/window/rect',{width:1250,height:840});
  await session('/url',{url:fixture.entryUrl});
  await choose('#class-select',fixture.classes[0].id);
  await choose('#student-select',fixture.studentRef);
  await click('#login-submit');
  await click('[data-action="begin"]');
  await ready();
  const initial=await current();
  assert.ok(initial.remainingMs<=expected&&initial.remainingMs>=expected-6500);
  assert.deepEqual((await evalInSafari('return window.ReadingInteractionBridge.questionIds().map(Number)')),questions);
  checks.push('native Safari opened a 40-question Reading attempt with a 60-minute timer');
  const input='#readingView input.cbt-answer-input[data-answer="1"]';
  const flag='button[data-action="flag"][data-question="1"]';
  await evalInSafari(`const field=document.querySelector(arguments[0]);field.focus();field.value='river';field.dispatchEvent(new Event('input',{bubbles:true}));`,[input]);
  await click(flag);
  assert.ok((await current()).flags.includes(1));
  await selectPassage(4,22);
  const byButtonLabel=async label=>{
    const selector=await until(()=>evalInSafari(`const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===arguments[0]&&e.getClientRects().length); if(!b)return null; document.querySelectorAll('[data-fixture-safari-button]').forEach(e=>e.removeAttribute('data-fixture-safari-button')); b.setAttribute('data-fixture-safari-button','true');return '[data-fixture-safari-button="true"]';`,[label]),label);
    await click(selector);
  };
  await byButtonLabel('Note');
  await until(()=>evalInSafari('return !!document.querySelector(".cbt-note-editor")'),'Note editor');
  const note='Synthetic Safari note';
  await evalInSafari(`const editor=document.querySelector('.cbt-note-editor');editor.value=arguments[0];editor.dispatchEvent(new Event('input',{bubbles:true}));`,[note]);
  await click('.cbt-note-close');
  assert.ok((await current()).annotations.some(a=>a.note===note));
  await selectPassage(32,55);
  await byButtonLabel('Highlight');
  assert.ok((await current()).annotations.some(a=>a.kind==='highlight'));
  checks.push('created a Note and Highlight and flagged question 1');
  await evalInSafari(`const pane=document.querySelector('#passage-scroll'),field=document.querySelector(arguments[0]);field.focus();field.setSelectionRange(0,2);pane.scrollTop=151;window.fixtureReading={pane,field,scroll:pane.scrollTop};`,[input]);
  await delay(16000);
  assert.equal(await evalInSafari(`const {pane,field,scroll}=window.fixtureReading;return scroll>0&&document.activeElement===field&&field.selectionStart===0&&field.selectionEnd===2&&document.querySelector('#passage-scroll')===pane&&Math.abs(pane.scrollTop-scroll)<=1;`),true);
  checks.push('kept answer focus, selected text and passage scroll through autosave');
  const saved=await current();
  assert.equal(saved.answers['1'],'river');
  await session('/refresh',{});
  await click('[data-action="resume"]');
  await ready();
  const restored=await current();
  assert.equal(restored.id,saved.id);
  assert.deepEqual(restored.answers,saved.answers);
  assert.deepEqual(restored.annotations,saved.annotations);
  assert.deepEqual(restored.flags,saved.flags);
  assert.ok(restored.remainingMs<=saved.remainingMs+1000);
  checks.push('resumed the same attempt after reload with the answer, Note, Highlight and flag');
  console.log(`SAFARI_K67_RESULT ${JSON.stringify({ok:true,fixtureOnly:true,browserName,browserVersion,platformName,checks,pagesCommit:process.env.READING_PAGES_COMMIT,backendCommit:process.env.GITHUB_SHA})}`);
} finally {
  if(sessionId)await fetch(`${driverOrigin}/session/${sessionId}`,{method:'DELETE'}).catch(()=>{});
  if(service.exitCode===null)service.kill('SIGTERM');
  if(driver.exitCode===null)driver.kill('SIGTERM');
  await Promise.all([service,driver].map(process=>process.exitCode!==null?null:new Promise(resolve=>process.once('close',resolve))));
  await rm(directory,{recursive:true,force:true});
}
