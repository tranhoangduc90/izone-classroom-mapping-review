import {inspectShortHold} from './short-review.mjs';

const text=x=>typeof x==='string' && x.trim().length>0;
const band=x=>typeof x==='number' && x>=0 && x<=9 && Number.isInteger(x*2);

// Mock 56 Lab only. This checks snapshot consistency, never release authority.
export function reviewCandidate(a,j,s) {
  const w=s?.sections?.writing, i=j?.input, c=j?.result?.candidate;
  if (!text(a?.examId) || !/^mock-test-k56-[a-z0-9]{1,32}$/.test(a.examId) ||
      a.policy!=='figure-1' || !Number.isSafeInteger(a.enabledMs) || a.enabledMs<=0 ||
      !Number.isSafeInteger(a.createdMs) || a.createdMs<=a.enabledMs) return null;
  if (!text(s?.id) || !text(s.classId) || !text(s.studentId) ||
      s.examId!==a.examId || s.phase!=='complete' ||
      j?.attempt_id!==s.id || j.student_id!==s.studentId || j.claim_id!==null ||
      j.status!=='review_required' || w?.result?.status!==j.status ||
      Reflect.ownKeys(w.result).length!==1 || !Object.hasOwn(w.result,'status')) return null;
  if (!text(a.writingVersion) || s.writingVersion!==a.writingVersion ||
      i?.writingVersion!==a.writingVersion || i.figurePolicy?.version!==a.policy ||
      i.figurePolicy.examId!==a.examId || !text(i.rubricVersion) ||
      c?.rubricVersion!==i.rubricVersion || !text(a.imageSha) ||
      !/^[a-f0-9]{64}$/.test(a.imageSha) || i.imageSha256!==a.imageSha ||
      c.figureReview?.status!=='reference' || c.figureReview.imageSha256!==a.imageSha)
    return null;
  if (!text(w.answers?.essay) || i.essay!==w.answers.essay.trim() ||
      i.wordCount!==i.essay.split(/\s+/u).length) return null;
  const codes=['TA','CC','LR','GRA'];
  if (!band(c.band) || !Array.isArray(c.criteria) || c.criteria.length!==4) return null;
  let sum=0;
  for (const [k,row] of c.criteria.entries()) {
    if (row?.code!==codes[k] || !band(row.band)) return null;
    sum+=row.band;
  }
  if (c.band!==Math.floor(sum/2)/2) return null;
  return inspectShortHold(a,i,j.result);
}
