import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const mode=process.argv[2]??'--check';
if(!['--check','--write'].includes(mode))throw Error('Expected --check or --write');
const here=path=>new URL(path,import.meta.url);
const read=url=>readFileSync(url,'utf8').replaceAll('\r\n','\n');
const targets=['reading-practice','listening-practice'];
const outputs=[];
for(const name of ['entry-context.js','context-contract.js','practice-context.js','shared-homework.js','validate-authored.mjs']){
 const template=read(here(name+'.in'));
 for(const product of targets){
  const skill=product==='reading-practice'?'Reading':'Listening';
  const body=template.replace('@@SOURCE_NOTE@@',sourceNotes(product))
    .replaceAll('@@SKILL@@',skill)
    .replace(/^@@(Listening|Reading)@@(.*\n)/gm,(_,profile,line)=>profile===skill?line:'');
  const dir=name==='validate-authored.mjs'?'tools':'src';
  const file=here('../../products/'+product+'/'+dir+'/'+name);
  outputs.push({product,name,file,body});
 }
}
for(const {product,name,file,body} of outputs){
 if(mode==='--write')writeFileSync(file,body);
 if(read(file)!==body)throw Error('Out of date '+product+'/'+name);
 console.log(product,name,createHash('sha256').update(body).digest('hex'));
}

// Keep the release comments for exact comparison to deployed images after LF normalization.
function sourceNotes(product){
 const notes={
  "reading-practice": "Nguồn hiện hành xác nhận K67 bằng course 5; snapshot cũ vẫn giữ giới hạn ID cũ.",
  "listening-practice": "Nguồn hiện hành xác minh khóa 67 bằng course 5; snapshot cũ giữ allowlist cũ."
};
 return notes[product];
}
