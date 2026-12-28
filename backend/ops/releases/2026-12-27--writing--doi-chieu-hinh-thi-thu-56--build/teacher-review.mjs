import {reviewCandidate} from './review-candidate.mjs';

// Caller checks the teacher session, class scope and roster before this projection.
export function teacherReview(a,j,state,selected) {
  if (!selected || selected.classId!==state?.classId ||
      selected.studentId!==state?.studentId || selected.attemptId!==state?.id) return null;
  const info=reviewCandidate(a,j,state);
  if (!info) return null;
  return {reason:'short_high',additional:info.reason,criteria:info.criteria};
}
