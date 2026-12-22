// Source offsets are JS string indices (UTF-16) throughout the preview.
const number=/^[ \t]*(?:(?:câu|question|q)\s*)?(\d{1,3})[.):\-]\s+/gimu;
const heading=/^[ \t]*(?:đáp án|answer(?:s| key)?|keys?)\s*[:：]?[ \t]*\r?$/imu;
const explicit=/^(?:đáp án(?: tham khảo)?|answer|key)\s*[:：]\s*(.+)$/imu;
const open=/\b(?:paraphrase|rewrite|rephrase|essay|your opinion)\b|viết lại|viết đoạn|chấp nhận (?:cấu trúc|cách)|không (?:tự )?chấm|đáp án tham khảo/iu;
export function unsafeExact(item,key){
 return item.graderType==='accepted_text'&&open.test([item.prompt,item.helpText,...(key?.items?.[item.itemVersionId]?.accepted||[])].join('\n'));
}
export function sourcePlan(text,questions,warnings){
 const table=heading.exec(text),cut=table?.index??text.length;
 const stems=[...text.slice(0,cut).matchAll(number)];
 const entries=new Map(),seen=new Set(),evidence=[];
 if(table){
  const tail=text.slice(cut+table[0].length);
  for(const line of tail.split(/\r?\n/u)){
   for(const part of line.split(/(?:\t+|[;,]\s*|\s{2,})(?=\d{1,3}[.):\-]\s*)/u)){
    const m=part.trim().match(/^(\d{1,3})(?:[.):\-]\s*|\s+)(.+)$/u);
    if(m)entries.set(m[1],entries.has(m[1])?null:m[2].trim());
   }
  }
 }
 const title=text.slice(0,stems[0]?.index??0);
 for(const [i,q] of questions.entries()){
  const start=text.indexOf(q.sourceQuote),end=start+q.sourceQuote.length;
  if(start<0||end>cut)throw Error('source range');
  const stem=stems.findLast(s=>s.index<=start+q.sourceQuote.indexOf(q.prompt));
  const id=stem?.[1],unique=id&&stems.filter(s=>s[1]===id).length===1;
  if(stem)seen.add(stem.index);
  const inline=q.sourceQuote.match(explicit)?.[1]?.trim();
  const complete=!inline||!text.slice(end).split(/\r?\n/u)[0].trim();
  const external=unique?entries.get(id):undefined;
  const conflict=!complete&&Boolean(inline)||entries.has(id)&&(!external||inline&&inline!==external);
  const key=conflict?'':inline||external||'';
  const skill=[q.prompt,text.slice(0,start).split(/\r?\n/u).reverse().find(l=>/^\s*(?:part \d+\W+)?(?:reading|listening|writing|speaking)\b/iu.test(l)),title]
    .map(v=>[...new Set(v?.toLowerCase().match(/\b(?:reading|listening|writing|speaking)\b/gu))]).find(a=>a.length===1);
  if(skill)q.skill=skill[0];
  const parts=q.prompt.split(/(?:\(\d+\)\s*)?_{2,}/gu);
  const gap=parts.length>2&&!q.options.length;
  const reference=q.kind==='exercise'&&!q.options.length&&['reflection','short_answer','gapfill'].includes(q.type)&&open.test(q.sourceQuote);
  if(reference){
   q.kind='survey';
   if(!gap&&q.type!=='gapfill'){q.type='reflection';q.acceptedAnswers=[];q.answer=key.split(/\s*(?:chấp nhận cấu trúc|ghi chú|lưu ý cho giảng viên)/iu)[0].trim();q.explanation='';}
   warnings.push('Câu '+(id||i+1)+' · Tham khảo, không tính điểm.');
  }
  if(gap){
   if(/đáp án tham khảo|không (?:tự )?chấm/iu.test(q.sourceQuote))q.kind='survey';
   q.type='gapfill';q.parts=parts;q.before=parts[0];q.after=parts.at(-1);
   q.answer='';q.acceptedAnswers=[];
   const tokens=[...key.matchAll(/\((\d+)\)\s*([^()]+)/gu)];
   const values=tokens.length?tokens.map((m,n)=>Number(m[1])===n+1?m[2].replace(/[,;]\s*$/u,'').trim():''):key.split(/\s*;\s*/u);
   if(values.length===parts.length-1&&values.every(Boolean))q.slots=values.map(s=>[s]);
  }else if(!inline&&external&&q.kind==='exercise'){
   if(['short_answer','gapfill'].includes(q.type)&&!/\d\/\d/u.test(external)){
    q.acceptedAnswers=external.split(/\s*[|/;]\s*/u).filter(Boolean);q.answer='';q.external=true;
   }else if(['mcq','dropdown','multi'].includes(q.type)){
    const labels=[...q.sourceQuote.matchAll(/^\s*([A-Z])[.)]\s+(.+)$/gmu)];
    const ids=external.split(/\s*[,;+]\s*/u);
    if(labels.length===q.options.length&&labels.every((m,j)=>q.options[j].id===m[1]&&q.options[j].label===m[2].trim())&&
       ids.every(v=>labels.some(m=>m[1]===v))&&new Set(ids).size===ids.length&&(q.type==='multi'||ids.length===1)){
      q.answer=ids.join(',');q.external=true;
    }
   }
  }
  q.conflict=conflict;q.openReference=reference&&q.type==='reflection';
  evidence.push({start,end,label:id||String(i+1),key:external||'',conflict:Boolean(conflict)});
 }
 const missing=stems.filter(s=>!seen.has(s.index)).map(s=>s[1]);
 if(missing.length)warnings.push('Thiếu câu '+missing.join(', ')+'. Hãy đối chiếu đề gốc.');
 return {missing,evidence,total:stems.length};
}
