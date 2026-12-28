// Keep the submitted essay and the stored report intact. Only filter the visible copy.
export function displayEvidence(grading,essay) {
  if (!Object.hasOwn(grading,'figureReview')) return null;
  const words=essay.trim() ? essay.trim().split(/\s+/u).length : 0;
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
    return text.split(/(?<=[.;!?。！？；])(?=\s)|(?<=\n)(?=\n)/u).map(line=>{
      const s=line.normalize('NFC').toLowerCase().replace(/\s+/gu,' ');
      const affected=/giao (?:điểm|cắt)|điểm giao|intersection|crossing/u.test(s) ||
        (/(?:\bpass(?:ed|ing|es)?\b(?! (?:(?:my|the|an|our|his|her|their) )?(?:exam|test)s?\b)|\bovert(?:ook|akes?|aking|aken)\b|\bsurpass(?:ed|ing|es)?\b|\bcross(?:ed|es)?\b|vượt)/u.test(s) &&
          /\b2014\b/u.test(s));
      return affected ? line.replace(/\S[\s\S]*?(?=\s*$)/u,'[Đoạn nhận xét về giao điểm đang chờ đối chiếu.]') : line;
    }).join('');
  }
  return {length,flag,visible};
}
