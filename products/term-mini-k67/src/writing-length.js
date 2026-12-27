// Read-only presentation metadata. Never compute or replace a score here.
export function reviewLength(task, words, result) {
  if (![1,2].includes(task) || !Number.isSafeInteger(words) || words<0) return null;
  const required=task===1?150:250;
  const flags=[];
  function scan(text,path) {
    if(typeof text!=='string') return;
    const lines=text.split(/[\n!?;。]|\.(?!\d)|(?<!\d)\./u);
    for (let i=0;i<lines.length;i++){
      const next=lines[i+1]?.trimStart()??'';
      // Join only an explicit reason, never an unrelated observation.
      const line=/^(?:lý do (?:chính )?là|vì |do bài |because )/iu.test(next)
        ? lines[i]+' '+next : lines[i];
      const s=line.normalize('NFC').replace(/[\u200b-\u200d\ufeff*_]/gu,'')
        .replace(/\s+/gu,' ').toLowerCase();
      if(!/(?:\d\s*(?:từ|words?)|số từ|thiếu từ|độ dài|quá ngắn|word count|underlength|too short)/u.test(s))continue;
      if(/(?:không|chưa) (?:tự động )?(?:bị )?(?:áp |đặt )?(?:trần|giới hạn|khống chế|trừ điểm)|(?:no|not) (?:score )?cap/u.test(s))continue;
      if(/(?:áp trần|mức trần giới hạn|trần (?:điểm|band|ta|tr|\d)|giới hạn (?:ở|điểm|band|tối đa)|bị giới hạn|khống chế|không (?:thể |được )?vượt|tối đa (?:band )?\d|trừ điểm|capped at|cannot exceed|maximum band)/u.test(s)){
        flags.push(path);
        return;
      }
    }
  }
  scan(result?.report,'report');
  for(const [i,c] of (result?.criteria??[]).entries()){
    const key='criteria.'+i;
    scan(c.feedback,key+'.feedback');
    for(const [j,item] of (c.components??[]).entries()){
      for(const field of ['summary','feedback'])scan(item[field],key+'.components.'+j+'.'+field);
    }
  }
  return {words,required,short:words<required,possibleCaps:flags};
}
