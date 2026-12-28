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
  const flag=new Set(length.possibleCaps.map(path=>grading.criteria[Number(path.split('.')[1])].code));
  function visible(text) {
    if (!crossing) return text;
    return text.split('\n').map(line=>{
      const s=line.normalize('NFC').toLowerCase();
      const affected=/giao (?:điểm|cắt)|điểm giao|intersection|crossing/u.test(s) ||
        (/(?:pass(?:ed|ing)|overt(?:ook|ake|aking)|surpass(?:ed|ing)?|crossed|vượt)/u.test(s) &&
          /2014/u.test(s));
      return affected ? '[Đoạn nhận xét về giao điểm đang chờ đối chiếu.]' : line;
    }).join('\n');
  }
  return {length,flag,visible};
}
