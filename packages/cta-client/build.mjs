import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';

const [mode='--check',homework,previous,...rest]=process.argv.slice(2);
if(!['--write','--check'].includes(mode)||rest.length||previous&&mode!=='--write')throw Error('Use --check or --write [Homework checkout [previous publisher SHA256 for --write]]');
const read=file=>readFileSync(file,'utf8').replaceAll('\r\n','\n');
const here=path=>new URL(path,import.meta.url);
const practice=read(here('practice-verify.js.in'));
const publisher=read(here('publisher.js.in'));
const marker='export function createPendingPublisher(';
if(!publisher.startsWith(marker))throw Error('Publisher entry changed');
const outputs=['reading-practice','listening-practice'].map(product=>({
 file:here('../../products/'+product+'/src/cta-confirmation-client.js'),product,prefix:practice
}));
if(homework){
 const file=resolve(homework,'backend/src/reading-listening67/cta-confirmation-client.js');
 const text=read(file);
 const i=text.indexOf(marker);
 if(i<=0||i!==text.lastIndexOf(marker)||!text.includes('export function verifyClassroomCopy(')
   ||!text.slice(i).includes('export function publisherFromEnv(')||!text.trimEnd().endsWith('}'))
  throw Error('Unexpected Homework adapter');
 const prefix=text.slice(0,i);
 if(mode==='--write'&&text!==prefix+publisher&&previous!==createHash('sha256').update(text.slice(i)).digest('hex')){
  throw Error('Review Homework diff first. Apply only the versioned publisher change through its own repository.');
 }
 outputs.push({file,product:'homework',prefix});
}
for(const {product,file,prefix} of outputs){
 const expected=prefix+publisher;
 if(mode==='--write'&&read(file)!==expected)writeFileSync(file,expected);
 if(read(file)!==expected)throw Error('Stale confirmation client for '+product);
 console.log(product,createHash('sha256').update(publisher).digest('hex'));
}
