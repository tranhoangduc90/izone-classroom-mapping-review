// Keep the submitted essay and the stored report intact. Only filter the visible copy.
export function displayEvidence(grading,essay) {
  if (!Object.hasOwn(grading,'figureReview')) return null;
  const text=essay.normalize('NFC').replace(/[\u200b-\u200d\u2060\ufeff]/gu,'').trim();
  const words=text ? text.split(/\s+/u).length : 0;
  const length=reviewLength(1,words,grading);
  const review=grading.figureReview;
  const uncertain=review?.status!=='reference' ||
    review.revision!=='figure-1' || review.imageSha256!=='66f945553c514fd40faf5b5009cfcddfecf8effb758338970c7b701f2ce8f598' ||
    review.unit!=='%' || review.precision!=='estimate' ||
    !Array.isArray(review.matches) || typeof review.message!=='string' || !review.message.trim();
  const crossing=uncertain || review.matches.some(m=>m?.kind==='crossing');
  const flag=new Set(length.possibleCaps.map(path=>
    path==='report'?'nhận xét chung':grading.criteria[Number(path.split('.')[1])].code));
  function visible(text) {
    if (!crossing) return text;
    return text.split(/(?<=[;!?。！？；])|(?<=\.)(?!\d)|(?<=,)(?=\s*(?:(?:but|and|while|whereas|however)\s+|(?:nhưng|còn|trong khi|và)\s+|(?:the |hai |giao |[ab]\s)))|(?<=\s)(?=(?:and|but|while|và|nhưng|còn)\s+(?:the (?:two )?lines|hai đường|[ab]\s|giao điểm|the intersection))|(?<=\n)(?=\n)/iu).map(line=>{
      const s=line.normalize('NFC').toLowerCase().replace(/\s+/gu,' ');
      // Only an exact, verified chart can support this earlier crossing.
      const earlier=!uncertain &&
        /(?:(?:below|under|dưới) 40\s*% (?:before|trước(?: năm)?) 2014|(?:before|trước(?: năm)?) 2014 (?:below|under|dưới) 40\s*%)[.!?;,]?\s*$/u.test(s) &&
        !/2014.*2014|50\s*%|(?:not|never|no|n['’]t|không|chưa|chẳng) /u.test(s);
      if(earlier)return line;
      const affected=/giao (?:điểm|cắt|nhau)|cắt nhau|điểm giao|intersect(?:ion|ed|s)?|crossing|\bcross(?:ed|es)?\b(?=.*\b(?:19|20)\d{2}\b)/u.test(s) ||
        (/(?:\bpass(?:ed|ing|es)?\b(?! (?:(?:my|the|an|our|his|her|their) )?(?:final )?(?:exam|test)s?\b)|\bovert(?:ook|akes?|aking|aken)\b|\bsurpass(?:ed|ing|es)?\b|vượt)/u.test(s) &&
          /\b2014\b/u.test(s));
      return affected ? line.replace(/\S[\s\S]*?(?=\s*$)/u,'[Đoạn nhận xét về giao điểm đang chờ đối chiếu.]') : line;
    }).join('');
  }
  return {length,flag,visible};
}
