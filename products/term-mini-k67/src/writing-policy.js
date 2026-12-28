// Only the server's immutable exam record selects a policy. Never use attempt dates.
export function examPolicy(exam, attempt) {
  if (!exam) return null;
  if (!Number.isSafeInteger(exam.createdMs) || !Number.isSafeInteger(exam.activatedMs)
    || exam.createdMs <= 0 || exam.activatedMs <= 0
    || !Number.isSafeInteger(exam.id) || exam.id <= 0
    || exam.slug !== attempt.test_slug || exam.version !== attempt.definition_version
    || exam.classId !== attempt.erp_course_class_id || !['term-test-1','term-test-2'].includes(exam.slug)) {
    throw new Error('WRITING_EXAM_UNVERIFIED');
  }
  if (exam.createdMs <= exam.activatedMs) return null;
  return {version:'term-final-half-v2',examId:exam.id,required:exam.slug==='term-test-2'?[1,2]:[2]};
}

export function sumBands(task, criteria) {
  const codes = new Set([task === 1 ? 'TA' : 'TR','CC','LR','GRA']);
  if (![1,2].includes(task) || !Array.isArray(criteria) || criteria.length !== 4) throw new Error('WRITING_INVALID_TASK');
  let total = 0;
  for (const item of criteria) {
    if (!codes.delete(item?.code?.trim().toUpperCase())) throw new Error('WRITING_INVALID_CODE');
    const band = item.bandScore;
    if (typeof band !== 'number' || band < 0 || band > 9 || !Number.isInteger(band*2)) throw new Error('WRITING_INVALID_BAND');
    total += band*2;
  }
  return total;
}

export function finalHalf(sums) {
  if (![1,2].includes(sums.length)) throw new Error('WRITING_INVALID_COUNT');
  for (const n of sums) if (!Number.isInteger(n) || n < 0 || n > 72) throw new Error('WRITING_INVALID_SUM');
  const weighted = sums.length === 1 ? sums[0] : sums[0]+2*sums[1];
  const divisor = sums.length === 1 ? 4 : 12;
  return Math.floor((weighted+divisor/2)/divisor)/2;
}

// Only pre-publication Term runs. Never alter a stored proposal or a released score.
export function shortHighTerm(run) {
  const result=run.result_json;
  if (result?.policy?.version!=='term-final-half-v2' || run.status!=='complete') return false;
  const limit=Number(run.task_number)===1?75:125;
  return Number(run.word_count)<limit &&
    (Number(run.task_score)>=6 || result.criteria?.some(c=>c.bandScore>=6)===true);
}
