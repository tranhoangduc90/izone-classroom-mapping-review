// Candidate evidence for review, never a replacement score or an automatic critique.
// String ranges are UTF-16 offsets into the submitted essay, not generated feedback.
export function reviewEvidence(task,prompt,essay,result) {
  if (![1,2].includes(task) || typeof prompt!=='string' || typeof essay!=='string' ||
      !essay.trim() || !prompt.trim() || !Array.isArray(result?.criteria)) return null;
  const code=task===1?'TA':'TR';
  const criterion=result.criteria.find(c=>c.code===code);
  if (!criterion) return null;
  const notes=[['feedback',criterion.feedback],['report',result.report]];
  for(const [i,c] of (criterion.components??[]).entries()){
    notes.push(['components.'+i+'.feedback',c.feedback],['components.'+i+'.summary',c.summary]);
  }
  const parts=[], checks=[];
  function locate(kind,pattern,source=essay) {
    const m=pattern.exec(source);
    const item={kind,mention:m?'located':'unverified',development:'unverified',
      range:m?[m.index,m.index+m[0].length]:null};
    parts.push(item);
    return item;
  }
  function check(kind,pattern,part,message){
    if(!part.range)return;
    const paths=notes.filter(([,s])=>typeof s==='string' && pattern.test(s.normalize('NFC').replace(/không\s+(?:hề\s+)?(?:thiếu|bỏ sót|bỏ qua)/giu,''))).map(([p])=>p);
    if(paths.length)checks.push({kind,part:part.kind,paths,message});
  }
  if(task===1){
    const years=new Map();
    for (const [path,s] of notes) if(typeof s==='string'){
      for(const m of s.normalize("NFC").matchAll(/(?:bỏ sót|bỏ qua|thiếu|không (?:có|nêu|đề cập))[^.!?\n]{0,54}?\b((?:19|20)\d\d)\b/giu)){
        const before=m.input.slice(0,m.index);
        if(/(?:không(?:\s+hề)?|chưa|chỉ|một phần|một số|một vài|riêng)\s*$/iu.test(before))continue;
        if(/(?:con số tuyệt đối|một số|một phần|một vài|[1-9]\/[1-9]|riêng )/iu.test(m[0]))continue;
        const tail=m.input.slice(m.index+m[0].length);
        const group=/^(?:(?:\s*(?:,|và|&)\s*)(?:năm\s+)?(?:19|20)\d\d\b)*/iu.exec(tail)[0];
        for(const year of [m[1],...(group.match(/\d{4}/gu)??[])]){
          if(!years.has(year))years.set(year,new Set());
          years.get(year).add(path);
        }
      }
    }
    for(const [year,paths] of years){
      const part=locate('year-'+year,new RegExp('\\b\\d+(?:[.,]\\d+)?(?:\\s*(?:%|million|billion|thousand|tonnes?))?\\s+(?:in|by|for|during)\\s+'+year+'\\b','i'));
      if(part.range)checks.push({kind:'year-scope',part:part.kind,paths:[...paths],
        message:'Bài có số liệu gắn với năm '+year+'. Hãy đối chiếu từng đối tượng trước khi kết luận thiếu cả mốc.'});
    }
  }else{
    if(/\b(?:why|reasons?|causes?)\b/i.test(prompt))locate('causes',/\b(?:reasons?|causes?|because|due to)\b/i);
    if(/\b(?:solutions?|what can be done|how can)\b/i.test(prompt)){
      const answer=locate('solutions',/\b(?:solutions?|to cope with|should(?!\s+(?:not\s+)?(?:surprise|astonish|shock|come as))|can address|could reduce)\b/i);
      if(parts.some(p=>p.kind==='causes' && p.range))
        check('scope-of-conclusion',/(?:kết luận|kết bài)[^.!?\n]{0,70}(?:bỏ sót|thiếu|không nhắc|không nêu)[^.!?\n]{0,32}(?:nguyên nhân|lập trường)|(?:thiếu|không nêu|bỏ sót)[^.!?\n]{0,26}(?:nguyên nhân|lập trường)[^.!?\n]{0,45}(?:kết luận|kết bài)/iu,
          answer,'Đối chiếu nguyên nhân và giải pháp trong toàn bài. Phân biệt thiếu ý với việc không nhắc lại ở kết luận.');
    }
    if(/\b(?:negative or positive|positive or negative)\b/i.test(prompt)){
      const view=locate('evaluation',/\b(?:this|it|trend|change|development)\s+(?:is|seems|can be)\s+(?:a\s+)?(?:positive|negative)\b(?!\s+(?:integer|number|test|charge|sign)\b)/i);
      check('mention-vs-development',/(?:bỏ (?:sót|qua)|thiếu)\s+hoàn toàn\s+(?:vế|phần|câu hỏi)|hoàn toàn (?:bỏ qua|không (?:nêu|đề cập))/iu,
        view,'Có dấu hiệu nêu hướng đánh giá. Hãy kiểm tra mức độ giải thích riêng với việc nêu ý.');
    }
    if(/\bagree or disagree\b/i.test(prompt)){
      const own=essay.replace(/“[^”]*”|"[^"]*"|‘[^’]*’/gu,q=>' '.repeat(q.length));
      locate('position',/\bi\s+(?:(?:strongly|completely|partly|partially|fully|totally)\s+)?(?:agree|disagree)\b/i,own);
      locate('extent',/\bi\s+(?:strongly|completely|partly|partially|fully|totally)\s+(?:agree|disagree)\b/i,own);
    }
    if(!/[.!?…]["')’”]*\s*$/u.test(essay)){
      const last=locate('ending',/\S+(?=\s*$)/u);
      const allowsReview=/(?:\b(?:to)\s+(?:ach|impr|solv|addr)|\b(?:the|a|an|because|of|to|and|but|with|for|or|is|can|be|will))\s*$/iu.test(essay);
      if(allowsReview && !/\bwill be\s*$/iu.test(essay))
      check('ending-unverified',/(?:nhất quán|rõ ràng|đầy đủ|hoàn chỉnh)[^.!?\n]{0,56}(?:đến|tới|ở|trong) (?:phần )?(?:kết bài|kết luận)/iu,last,
        'Kiểm tra câu cuối trước khi nhận xét kết bài. Thiếu dấu câu chưa đủ để kết luận bài bị cắt.');
    }
  }
  return {code,parts,checks};
}
