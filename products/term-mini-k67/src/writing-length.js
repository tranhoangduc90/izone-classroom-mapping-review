// Read-only presentation metadata. Never compute or replace a score here.
export function reviewLength(task, words, result) {
  if (![1,2].includes(task) || !Number.isSafeInteger(words) || words<0) return null;
  const required=task===1?150:250;
  const flags=[];
  function scan(text,path) {
    if(typeof text!=='string') return;
    const lines=text.normalize('NFC').replace(/[\u200b-\u200d\ufeff*_]/gu,'')
      .toLowerCase().split(/[\n!?;。]|\.(?!\d)|(?<!\d)\./u)
      .map(x=>x.replace(/\s+/gu,' ').trim());
    for (let i=0;i<lines.length;i++){
      let reason=lines[i];
      const next=lines[i+1]??'';
      // Accept at most two explicitly connected reasons, never adjacent observations.
      const list=/(?:do|vì) (?:hai|2|nhiều) (?:lý do|nguyên nhân|yếu tố)/u.test(reason);
      if (/^(?:lý do (?:(?:chính|đầu tiên) )?là|vì |do bài |because )/u.test(next) ||
          (list && /^(?:thứ nhất|đầu tiên|1[,):]|bài viết chỉ có \d+\s*từ)/u.test(next))) {
        reason+=' '+next;
        const more=lines[i+2]??'';
        if (/^(?:thứ hai|bên cạnh đó|ngoài ra|2[,):])/u.test(more) &&
            /(?:chỉ có|thiếu từ|quá ngắn|dưới \d)/u.test(more)) reason+=' '+more;
      }
      for(const s of reason.split(/(?:,? (?:nhưng|tuy nhiên|trong khi|whereas|but) )/u)){
        if(!/(?:\d\s*(?:từ|words?)|số từ|thiếu từ|độ dài|quá ngắn|word count|underlength|too short)/u.test(s))continue;
        if(/(?:không|chưa) (?:tự động )?(?:bị )?(?:áp (?:dụng )?|đặt )?(?:trần|giới hạn|khống chế|trừ điểm)|(?:no|not) (?:score )?cap/u.test(s))continue;
        if(/(?:không|chưa) (?:có|gặp|vướng|vấp|mắc|vi phạm|bị áp dụng) (?:phải )?(?:các |bất kỳ )?(?:lỗi |yếu tố (?:nào )?|mức (?:điểm )?)?(?:giới hạn|trần|khống chế)/u.test(s))continue;
        if(/(?:độ dài (?:bài viết )?đạt (?:chuẩn|yêu cầu)|(?:đạt|đáp ứng) (?:tốt )?(?:yêu cầu về độ dài|đủ độ dài|độ dài (?:an toàn|tốt)))/u.test(s))continue;
        if(/(?:áp trần|mức trần giới hạn|trần (?:điểm|band|ta|tr|\d)|giới hạn (?:ở|điểm|band|tối đa)|bị giới hạn|khống chế|không (?:thể |được )?vượt|tối đa (?:band )?\d|trừ điểm|capped at|cannot exceed|maximum band)/u.test(s)){
          flags.push(path);
          return;
        }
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
