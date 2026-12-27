import {reviewLength} from './writing-length.js';
import {reviewEvidence} from './writing-evidence.js';

// Called only after the class and the selected final grading run are authorized.
export function teacherWritingReview(detail) {
  if (!Object.hasOwn(detail,'reviewSourceMatches')) return detail;
  const {reviewSourceMatches, ...writing}=detail;
  if (reviewSourceMatches!==true || typeof writing.essay!=='string' || !writing.essay.trim()) {
    return {...writing,reviewUnavailable:'source'};
  }
  return {...writing,
    lengthReview:reviewLength(writing.taskNumber,writing.wordCount,writing),
    evidenceReview:reviewEvidence(writing.taskNumber,writing.prompt,writing.essay,writing)};
}
