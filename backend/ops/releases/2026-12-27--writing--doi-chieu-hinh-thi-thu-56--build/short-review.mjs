import {reviewLength} from './short-length.mjs';
// Lab trial only. Match observable support, never infer a replacement band.
function normalize(text) {
  return text.normalize('NFC').replace(/[\u200b-\u200d\u2060\ufeff]/gu,'').toLowerCase().trim().replace(/\s+/gu,' ');
}
function bounded(essay,words) {
  for(let i=essay.indexOf(words);i>=0;i=essay.indexOf(words,i+1)) {
    if (!/[\p{L}\p{N}]/u.test((essay[i-1]??'')+(essay[i+words.length]??''))) return true;
  }
  return false;
}
export function publication(allocation, input, status, result) {
  if (status!=='ready' || allocation?.policy!=='figure-1') return {status,result};
  function hold(reason,criteria=[]) {
    return {status:'review_required',result:{candidate:result,reason,criteria}};
  }
  if (input.figurePolicy?.examId!==allocation.examId || input.figurePolicy.version!=='figure-1' ||
      input.writingVersion!==allocation.writingVersion || typeof input.essay!=='string') return hold('source');
  const essay=normalize(input.essay);
  if (!essay) return input.essay==='' && result?.blank===true && result.band===0 &&
    Array.isArray(result.criteria) && result.criteria.length===0 ?
    {status,result} : hold('source');
  if (result?.blank || !Array.isArray(result?.criteria)) return hold('source');
  const words=essay.split(' ').length;
  if (words<75) {
    const high=result.criteria.filter(row=>row.band>=6).map(row=>row.code);
    if (result.band>=6 || high.length>0) return hold('short_high',high);
  }
  if (words>=150) return {status,result};
  const {reason,criteria}=evidence(essay,words,result);
  return reason ? hold(reason,criteria) : {status,result};
}

// Lab-only internal view. Recompute the mandatory hold before inspecting evidence.
export function inspectShortHold(allocation,input,held) {
  const candidate=held?.candidate;
  if (held?.reason!=='short_high' || !Array.isArray(held.criteria) ||
      !input?.figurePolicy || !Array.isArray(candidate?.criteria)) return null;
  const band=x=>typeof x==='number' && x>=0 && x<=9 && Number.isInteger(x*2);
  if (!band(candidate.band) || candidate.criteria.length!==4) return null;
  for (const [i,row] of candidate.criteria.entries()) {
    if (row?.code!==['TA','CC','LR','GRA'][i] || !band(row.band) ||
        (row.components!=null && (!Array.isArray(row.components) ||
          row.components.some(c=>c==null)))) return null;
  }
  const check=publication(allocation,input,'ready',candidate);
  if (check.status!=='review_required' || check.result.reason!==held.reason ||
      check.result.criteria.length!==held.criteria.length ||
      !check.result.criteria.every((code,i)=>code===held.criteria[i])) return null;
  const essay=normalize(input.essay);
  return evidence(essay,essay.split(' ').length,candidate);
}

function evidence(essay,words,result) {
  const hold=(reason,criteria=[])=>({reason,criteria});
  const caps=reviewLength(1,words,result).possibleCaps;
  if (caps.length) return hold('rationale',[...new Set(caps.filter(path=>path!=='report').map(path=>result.criteria[Number(path.split('.')[1])].code))]);
  const missing=[], reasons=new Set(), anchors=new Set();
  for (const code of ['TA','CC','LR','GRA']) {
    const row=result.criteria.find(c=>c.code===code);
    const lines=[row?.feedback,...(row?.components??[]).map(c=>c.feedback)];
    let supported=false;
    for (const line of lines) {
      if (typeof line!=='string') continue;
      for (const fragment of line.split('\n')) {
        // Normalize paired delimiters only, never apostrophes inside words.
        const note=normalize(fragment).replace(
          /(?<![\p{L}\p{N}])(?:‘([^‘’]+)’|'([^']+)'|«([^«»]+)»)(?![\p{L}\p{N}])/gu,
          (_,curly,plain,angle)=>'"'+(curly??plain??angle)+'"');
        const reason=note.replace(/["“][^"”]*["”]/gu,' ')
          .replace(/\b(?:ta|cc|lr|gra|task achievement|coherence and cohesion|lexical resource|grammatical range and accuracy)\b/gu,' ')
          .replace(/[^\p{L}]+/gu,' ').trim();
        if (!/\p{L}/u.test(reason)) continue;
        for (const [,quote] of note.matchAll(/["“]([^"”]+)["”]/gu)) {
          const words=quote.trim();
          if (!/\p{L}/u.test(words) || !bounded(essay,words)) continue;
          supported=true;
          anchors.add(words);
          reasons.add(reason);
        }
      }
    }
    if (!supported) missing.push(code);
  }
  if (missing.length) return hold('support',missing);
  if (anchors.size===1 || reasons.size<4) return hold('repeated');
  // A single sentence (even when quoted four times) cannot demonstrate
  // progression across the response. Escalate for review, never set a band.
  const parts=new Set(essay.split(/[.!?]+\s+/u).map(x=>x.trim()));
  const located=new Set();
  for(const quote of anchors) {
    if (!quote.includes(' ')) continue;
    const matches=[...parts].filter(part=>bounded(part,quote));
    if (matches.length===1) located.add(matches[0]);
  }
  if (located.size<2) return hold('scope');
  return hold(null);
}

export function publicWriting(status,result) {
  return status==='ready' ? {status,grading:result} : {status};
}
