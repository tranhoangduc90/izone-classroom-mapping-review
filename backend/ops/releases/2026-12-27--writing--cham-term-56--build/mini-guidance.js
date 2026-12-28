// Only server-side, versioned submissions are eligible. Suggestions never become essay text.
const spelling=new Map(Object.entries({
  moring:'morning',uniformm:'uniform',conlusion:'conclusion',enviroment:'environment',
  gett:'get',oufit:'outfit',waering:'wearing',presure:'pressure',reognize:'recognize',
  beautifull:'beautiful',expecially:'especially',apperance:'appearance',inaddition:'in addition'
}));

export function readMiniReview(essay,binding,link) {
  let url;
  try {url=new URL(link);}catch{return null;}
  const version=url.searchParams.get('v');
  if(typeof binding?.examId!=='string'||url.origin!=='https://ducizone.ddns.net'||url.username||url.password||url.hash||
    !/^\/writing\/shared\/writing-essays\/[a-f0-9]{48}\/view$/u.test(url.pathname) ||
    !/^[1-9]\d{0,5}$/u.test(version??'')||url.search!=='?v='+version||
    !/^[1-9]\d*$/u.test(binding?.examId??'')||binding?.version!=='mini-guided-v1'||
    typeof essay!=='string'||!essay.trim())return null;
  const notes=[];
  function put(kind,m,explanation,value=null){
    notes.push({kind,from:m.index,to:m.index+m[0].length,original:m[0],explanation,value});
  }
  for(const m of essay.matchAll(/\b[A-Za-z]+\b/gu)){
    const word=m[0],fix=spelling.get(word.toLowerCase());
    if(!fix || (word!==word.toLowerCase() && word.slice(1)!==word.slice(1).toLowerCase()))continue;
    put('correction',m,'Sửa chính tả, giữ nguyên ý của em.',
      word[0]===word[0].toUpperCase()?fix[0].toUpperCase()+fix.slice(1):fix);
  }
  for(const m of essay.matchAll(/(?<=\p{L})[ \t]+(?=[,.](?:\s|$))/gu))
    put('correction',m,'Viết dấu câu sát chữ đứng trước.','');
  const rules=[
    [/\bclassmaste(?=\s+(?:is|was|has)\b)/giu,'correction','Động từ số ít cho thấy em đang nói đến một bạn cùng lớp.','classmate'],
    [/\bclassmaste(?=\s+(?:are|were|have)\b)/giu,'correction','Động từ số nhiều cho thấy em đang nói đến nhiều bạn cùng lớp.','classmates'],
    [/\bclassmaste\b(?!\s+(?:is|was|has|are|were|have)\b)/giu,'question','Em muốn nói một bạn cùng lớp (classmate) hay nhiều bạn cùng lớp (classmates)?'],
    [/\ba equality(?=\s+officer\b)/giu,'correction','Trước cụm “equality officer”, dùng “an” vì “equality” bắt đầu bằng âm nguyên âm.','an equality'],
    [/\bdo not buy\b/giu,'question','Em muốn nói không mua hay không cần mua? Nếu ý em liên quan đến số lượng, hãy nói rõ số lượng nào.'],
    [/\bdo have to\b/giu,'question','Em muốn nhấn mạnh là phải làm việc này hay muốn nói không cần làm? Hai ý trái ngược nhau.'],
    [/\bspend time to deciding\b/giu,'correction','Sau “spend time”, dùng động từ đuôi -ing, không thêm “to”.','spend time deciding'],
    [/\b(?:wide variety of|many)\s+(?:costly\s+)?outfit\b/giu,'option','Nếu nói về nhiều bộ trang phục, em có thể dùng “outfits”.'],
    [/\b(?:builds?|creates?|provides?)\s+an\s+equal(?=[.!?]?\s*$)/giu,'question','“Equal” bổ nghĩa cho danh từ nào? Em hãy tự hoàn thành ý.'],
    [/\b(?:builds?|creates?|provides?)\s+an\s+equal(?=[.!?]?\s*$)/giu,'example','“Environment” là một ví dụ về danh từ. Chỉ dùng khi đúng ý em.'],
    [/\b(?:can|could|may|might)\s+feel(?=[.!?]?\s*$)/giu,'question','Em muốn diễn tả cảm xúc nào? Vì sao người trong câu cảm thấy như vậy?'],
    [/\bbuilds?\s+(?:a\s+)?more comfortable (?:environment|enviroment)\b/giu,'option','Trong ngữ cảnh này, em có thể dùng “create a more comfortable environment”. “Build” vẫn dùng được ở ngữ cảnh khác.'],
    [/\bwill exciting\b/giu,'question','Em muốn nói ai thấy hào hứng hay điều gì gây hứng thú? Người cảm thấy hào hứng có thể dùng “will feel excited”. Điều gây hứng thú có thể là “exciting”. “Sad” cũng tả cảm xúc nhưng không có đuôi -ed.'],
    [/\bwearing uniform\b/giu,'option','Nếu nói chung về đồng phục, em có thể dùng “wearing uniforms”. Hãy chọn theo ngữ cảnh.'],
    [/\blook seat\b/giu,'question','Em muốn nói trông gọn gàng phải không? Nếu đúng, hãy cân nhắc “look neat”.'],
    [/\b(?:In )?(?:conclusion|conlusion)(?:\s*,)?(?=\s*$)/giu,'question','Kết luận của em là gì? Hãy tự viết tiếp ý chính sau cụm “In conclusion,”.'],
    [/\bwearing uniforms are\b/giu,'option','Khi cả cụm “wearing uniforms” làm chủ ngữ, dùng “is”. Em hãy hoàn thành vị ngữ.'],
    [/\ba equality(?=\s+(?:among|between|all of)\b|[.!?]|$)/gu,'correction','“Equality” ở đây chỉ một khái niệm chung, không dùng mạo từ “a”.','equality'],
    [/\bIn my personality\b/gu,'option','Nếu muốn nêu quan điểm, em có thể viết “In my opinion”.'],
    [/\bIn the every morning\b/gu,'correction','Cụm chỉ thời gian “every morning” không cần “in the”.','Every morning'],
    [/\b(?<=^|[.!?,] |because |when )everyone wear\b/giu,'correction','“Everyone” là chủ ngữ số ít, dùng “wears”.','everyone wears'],
    [/\b(?<=(?:may|can|might|could) |^(?:i|they|we) |[.!?,] (?:i|they|we) )feel connect to\b/giu,'correction','Dùng tính từ “connected” sau “feel” để tả trạng thái.','feel connected to'],
    [/\bdo not need to expensive\b/giu,'question','Sau “need to” còn thiếu một hành động. Em muốn nói không cần làm gì?'],
    [/\btime to choose\b/giu,'option','Nếu động từ chính là “spend”, hãy dùng “spend time choosing”.'],
    [/\buniform help\b/giu,'option','Kiểm tra chủ ngữ. Có thể dùng “uniforms help” khi nói chung hoặc “a uniform helps” khi nói về một bộ.'],
    [/\bthe secondly\b/giu,'option','Để chuyển sang ý thứ hai, em có thể bắt đầu bằng “Secondly,”.']
  ];
  const mandative=/\b(?:(?:insist|suggest|recommend|request|demand|ask)(?:s|ed)?|(?:require|propose)(?:s|d)?|it\s+(?:is|was)\s+essential)\s+that\b/iu;
  function keepSubjunctive(before){
    if(!before.endsWith(', '))return false;
    const clause=before.slice(0,-2).split(/[.!?;:]|,\s+but\b/iu).at(-1).trim();
    const marker=mandative.exec(clause);
    if(!marker)return false;
    const tail=clause.slice(marker.index+marker[0].length).trim();
    if(!/^(?:if|when)\b/iu.test(clause)||/\bthat\b/iu.test(tail))return true;
    // Allow one leading parenthetical before a clear subject and predicate.
    const body=tail.replace(/^,[^,]+,\s*/u,'');
    if(body.includes(','))return true;
    return !/^(?:(?:i|we|you|they|he|she|it)\s+\p{L}|\p{L}+\s+wear\b)/iu.test(body);
  }
  const singleOne=/(?<!\b(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\s+)(?<![\w-])one\s+$/iu;
  for(const [re,kind,why,fix] of rules)for(const m of essay.matchAll(re)){
    let explanation=why,value=fix;
    if(fix==='everyone wears'&&keepSubjunctive(essay.slice(0,m.index)))continue;
    if(fix==='classmates'&&singleOne.test(essay.slice(0,m.index))){
      explanation='Sau “one”, dùng danh từ số ít.';
      value='classmate';
    }
    put(kind,m,explanation,kind==='correction'&&/^[A-Z]/u.test(m[0])?value[0].toUpperCase()+value.slice(1):value);
  }
  notes.sort((a,b)=>a.from-b.from||a.to-b.to);
  return {version:binding.version,examId:binding.examId,revision:Number(version),notes};
}
