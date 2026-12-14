// Rules come from the individual question. Never infer a limit from a reference answer,
// or infer an exclusive option just because it is the last one in a survey.
const amounts = {một:1, hai:2, ba:3, bốn:4, năm:5, sáu:6, bảy:7, tám:8, chín:9, mười:10,
  one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10};
const amount = text => amounts[text.toLowerCase()] ?? Number(text);
const numberWord = '(\\d{1,5}|'+Object.keys(amounts).join('|')+')(?![\\p{L}\\d])';
const capPattern = new RegExp('(?:(?:chọn|được phép chọn|tích|khoanh)\\s+(?:tối đa|nhiều nhất|không quá)|(?:choose|select|pick|tick)\\s+(?:up to|at most|no more than)|tối đa|at most)\\s+'+numberWord,'giu');
const exactPattern = new RegExp('(?:chọn|tích|khoanh|select|choose|pick|tick)\\s+(?:(?:đúng|đủ|ít nhất|tối thiểu|exactly|at least)\\s+)?'+numberWord,'giu');
const marker = /tối đa|nhiều nhất|không quá|ít nhất|tối thiểu|chỉ (?:được )?chọn|chọn (?:đúng|đủ) \d|không (?:được )?chọn (?:thêm|cùng)|đứng riêng|up to (?:\d|one|two|three)|at (?:most|least)|no more than|select (?:it )?alone|only (?:choose|select)|mutually exclusive/iu;
const many = /chọn (?:nhiều|tất cả|các phương án)|(?:choose|select|tick|pick) (?:all|multiple|any|more than one)/iu;
const ruleLine = /(?:nếu|khi|if)\s+[^\n.!?;]{1,440}?(?:chỉ (?:được )?chọn|không (?:được )?chọn (?:thêm|cùng)|đứng riêng|select (?:it )?alone|select only|choose only|do not (?:choose|select)|on its own)[^.!?;\n]*/giu;
const clean = s => String(s).normalize('NFC').trim().replace(/[.。;]+$/gu,'').replace(/\s+/gu,' ').toLowerCase();
const optionLine = /^\s*([A-Z])\s*[.):\-]\s+(.+?)\s*$/u;
const keyLine = /^\s*(?:đáp án(?: tham khảo)?|answer|key|giải thích|explanation)\s*[:：]/iu;
export const hasSelectionHint = text => marker.test(text) || many.test(text) || new RegExp(exactPattern.source,'iu').test(text);

function findExclusive(line, options, symbols, allowLast) {
  const quoted = /["“‘«]([^"”’»\n]{1,300})["”’»]/u.exec(line);
  if (quoted) {
    const matches=options.filter(o=>clean(o.label)===clean(quoted[1]));
    return matches.length===1 ? matches[0].id : null;
  }
  const token = /(?:chọn|choose|select|tick|pick)\s+(?:(?:phương án|đáp án|mục|option)\s+)?["“']?([A-Z])(?=[\s,.:;"”']|$)/iu.exec(line);
  if (token) {
    const symbol=token[1].toUpperCase();
    const second=/chỉ (?:được )?chọn (?:phương án |đáp án )?([A-Z])(?=[\s,.:;]|$)/iu.exec(line);
    if (second&&second[1].toUpperCase()!==symbol) return null;
    return symbols.get(symbol)??null;
  }
  if (allowLast&&/(?:phương án|đáp án|mục) (?:cuối|sau cùng)|last option/iu.test(line)) return options.at(-1)?.id??null;
  return null;
}

export function readSelectionRules(source, options, {fromModel=false, proposal, prompt='', helpText=''}={}) {
  const lines=source.split(/\r?\n/u).filter(l=>!keyLine.test(l));
  const marked=lines.map(l=>optionLine.exec(l)).filter(Boolean);
  const issues=new Set();
  const warn=message=>issues.add(message);
  const symbols=new Map();
  if(fromModel){
    // A contiguous, complete list is necessary to map a letter to an opaque option id.
    if(marked.length&&(marked.length!==options.length||marked.some((m,i)=>m[1]!==String.fromCharCode(65+i)||clean(m[2])!==clean(options[i].label)))){
      return {invalid:'Danh sách, thứ tự hoặc nhãn phương án không khớp nguyên văn nguồn.'};
    }
    if(!marked.length&&options.length){
      // For unlettered lists, keep any line the model may have left out visible for review.
      const labels=new Set(options.map(o=>clean(o.label)));
      const rows=lines.map(clean).filter(Boolean);
      const known=new Set([clean(prompt),clean(helpText)]);
      const matches=rows.filter(l=>labels.has(l));
      if(matches.length!==options.length||matches.some((l,i)=>l!==clean(options[i].label))||
         rows.some(l=>!labels.has(l)&&!known.has(l)&&!hasSelectionHint(l)))
        warn('Đề không đánh chữ cái. Cần kiểm đủ thứ tự và nội dung từng phương án với đề gốc.');
    }
    let start=0;
    for(const option of options){
      const at=source.indexOf(option.label,start);
      if(at<0)return {invalid:'Thứ tự phương án chưa khớp đề gốc.'};
      start=at+option.label.length;
    }
  }
  options.forEach((o,i)=>{if(!fromModel||marked.length)symbols.set(String.fromCharCode(65+i),o.id);});
  if(new Set(options.map(o=>clean(o.label))).size!==options.length)warn('Có phương án trùng nội dung. Hãy đối chiếu đúng lựa chọn.');
  const wording=lines.filter(l=>!optionLine.test(l)&&!options.some(o=>clean(l)===clean(o.label))).join('\n');
  const exclusive=[...wording.matchAll(ruleLine)];
  if(exclusive.some(m=>new RegExp(capPattern.source,'iu').test(m[0])))
    warn('Có giới hạn số lượng nằm trong cùng lời dặn với điều kiện đứng riêng. Hãy đối chiếu cả hai quy tắc.');
  const rest=wording.replace(ruleLine,' ');
  const limits=[...rest.matchAll(capPattern)];
  const demands=[...rest.matchAll(exactPattern)];
  const values=new Set(limits.map(m=>amount(m[1])));
  const selected=new Set(exclusive.map(m=>findExclusive(m[0],options,symbols,!fromModel||marked.length>0)));
  const onlyOne=/(?:chỉ (?:được )?chọn (?:một|1)|only (?:choose|select) (?:one|1))(?![\p{L}\d])/iu.test(rest);
  if(onlyOne)values.add(1);
  if(demands.some(m=>amount(m[1])!==1||!onlyOne)||/(?:ít nhất|tối thiểu|đúng|at least|exactly)\s*(?:\d|hai|ba|two|three)/iu.test(rest))
    warn('Yêu cầu chọn đúng hoặc ít nhất một số lượng chưa được hỗ trợ. Hãy sửa lời dẫn và kiểm quy tắc.');
  if(values.size>1||values.has(1)&&many.test(rest))warn('Có nhiều chỉ dẫn số lượng mâu thuẫn.');
  const cap=values.size===1?[...values][0]:null;
  const alone=selected.size===1?[...selected][0]:null;
  if(cap!==null&&(!Number.isInteger(cap)||cap<1||cap>options.length))warn('Giới hạn không phù hợp với số phương án.');
  if(selected.size>1||selected.has(null))warn('Không xác định được một phương án đứng riêng trong danh sách.');
  if(marker.test(rest.replace(capPattern,' ').replace(/chỉ (?:được )?chọn (?:một|1)/giu,' ')))
    warn('Còn chỉ dẫn lựa chọn chưa đối chiếu được.');
  const capQuote=limits[0]?.[0]||rest.match(/chỉ (?:được )?chọn (?:một|1)/iu)?.[0]||'';
  const exclusiveQuote=exclusive[0]?.[0]||'';
  if(proposal){
    const {maxSelections,limitQuote,exclusiveLabel,exclusiveQuote:quoted}=proposal;
    if((limitQuote&&!source.includes(limitQuote))||(quoted&&!source.includes(quoted)))
      return {invalid:'Trích dẫn quy tắc của AI không thuộc câu nguồn.'};
    if(maxSelections!=null&&(maxSelections!==cap||!limitQuote||!limitQuote.includes(capQuote)))warn('Trần do AI đề xuất chưa khớp lời dẫn.');
    if(exclusiveLabel){
      const matches=options.filter(o=>clean(o.label)===clean(exclusiveLabel));
      const resolved=symbols.get(exclusiveLabel.trim().toUpperCase())??(matches.length===1?matches[0].id:undefined);
      if(!resolved||resolved!==alone||!quoted||!exclusiveQuote||!exclusiveQuote.includes(quoted)&&!quoted.includes(exclusiveQuote))
        warn('Phương án đứng riêng do AI đề xuất chưa khớp lời dẫn.');
    }
  }
  const config={};
  if(cap>0&&cap<=options.length)config.maxSelections=cap;
  if(alone)config.exclusiveOptionId=alone;
  return {config,capQuote,exclusiveQuote,issues:[...issues],multi:many.test(rest)||Boolean(exclusive.length||limits.length||demands.some(m=>amount(m[1])>1))};
}

export function tagSelectionSource(item, key, rules, {requestId,sourceHash,sourceQuote,index,origin='AI'}) {
  const id=item.itemVersionId;
  key.selectionSources??={};
  key.selectionSources[id]={version:1,sourceHash,requestId,capQuote:rules.capQuote,exclusiveQuote:rules.exclusiveQuote,
    ...rules.config,reviewRequired:rules.issues.length>0};
  if(!rules.issues.length)return;
  key.importReviews??={};
  const review=key.importReviews[id]??={sourceLabel:origin+' · câu nguồn '+(index+1),sourceQuote,sourceHash,sourceKey:'',
    keyStatus:'selection',candidates:[],messages:[]};
  review.selectionReview=true;
  review.messages.push(...rules.issues);
  delete review.reviewedContent;
}

// Chỉ đếm câu của chính lần nhập này. Không ghi lời dẫn, đáp án, nội dung hoặc mã người dùng.
export function selectionCounts(payload, requestId) {
  const stats={ruleCount:0,limited:0,exclusive:0,pending:0,configMismatch:0};
  if(!requestId||!payload?.definition?.blocks||!payload?.gradingKey)return stats;
  const items=new Map(payload.definition.blocks.flatMap(b=>b.items).map(q=>[q.itemVersionId,q]));
  for(const [id,source] of Object.entries(payload.gradingKey.selectionSources||{})){
    if(source.requestId!==requestId)continue;
    const item=items.get(id), actual=item?.interactionConfig||{};
    stats.ruleCount++;
    if(source.reviewRequired)stats.pending++;
    if(actual.maxSelections!=null)stats.limited++;
    if(actual.exclusiveOptionId)stats.exclusive++;
    if(!item||(source.maxSelections??null)!==(actual.maxSelections??null)||
       (source.exclusiveOptionId??null)!==(actual.exclusiveOptionId??null))stats.configMismatch++;
  }
  return stats;
}
