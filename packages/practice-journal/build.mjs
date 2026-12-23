import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const mode=process.argv[2]??'--check';
if(!['--check','--write'].includes(mode))throw Error('Expected --check or --write');
const here=path=>new URL(path,import.meta.url);
const text=url=>readFileSync(url,'utf8').replaceAll('\r\n','\n');
for(const name of ['docs-journal-observer.js','learning-journal-runtime.js']){
 const source=text(here(name+'.in'));
 const hash=createHash('sha256').update(source).digest('hex');
 for(const product of ['reading-practice','listening-practice']){
  const file=here('../../products/'+product+'/src/'+name);
  if(mode==='--write'&&text(file)!==source)writeFileSync(file,source);
  if(text(file)!==source)throw Error('Stale '+product+'/'+name+'; rebuild from packages/practice-journal');
  console.log(product,name,hash);
 }
}
