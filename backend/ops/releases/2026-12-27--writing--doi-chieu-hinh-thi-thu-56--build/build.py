from pathlib import Path
import hashlib,sys
source,target,reference=map(Path,sys.argv[1:])
def pinned(p,digest):
 data=p.read_bytes()
 if hashlib.sha256(data).hexdigest()!=digest:raise ValueError(p.name)
 return data.decode()
src=pinned(source,'da73442afb968e9862d30772fa09fa49ca19ed9dd23a8d2e6f4ad7e822db381b')
facts=pinned(reference,'7f285320002a04c40047556414219d20f586239f9d772212997d5645cef064d2')
def replace(a,b):
 global src
 assert src.count(a)==1
 src=src.replace(a,b)
replace("writingInput(bundle, state, rubricVersion)", "writingInput(bundle, state, rubricVersion, allocation)")
replace("  return { essay, wordCount:", """  const input = { essay, wordCount:""")
replace("imageSha256: bundle.writing.figure.sha256 };", """imageSha256: bundle.writing.figure.sha256 };
  // Only the authoritative exam creation record can opt in a future sitting.
  // Current mock-test-k56 has no such record. Never infer this from attempt time.
  if (allocation?.policy === 'figure-1' && allocation.examId !== 'mock-test-k56' &&
      typeof allocation.examId === 'string' && allocation.examId.trim() &&
      allocation.examId === state.examId && allocation.examId === bundle.examId &&
      Number.isSafeInteger(allocation.createdMs) && Number.isSafeInteger(allocation.enabledMs) &&
      allocation.enabledMs > 0 && allocation.createdMs > allocation.enabledMs &&
      state.writingVersion === bundle.writingVersion && state.writingVersion &&
      bundle.writingFigure?.length && createHash('sha256').update(bundle.writingFigure).digest('hex') === input.imageSha256) {
    input.figurePolicy = { version:'figure-1', examId:allocation.examId };
  }
  return input;""")
replace("    const response = await gradeWriting(job.attempt_id, job.input);", """    const {figurePolicy, ...payload} = job.input;
    const response = await gradeWriting(job.attempt_id, payload);""")
replace("    result = checkResponse(response, job);", """    result = checkResponse(response, job);
    if (result && figurePolicy?.version === 'figure-1') {
      const raw = response.criteria.find(c => c.code === 'TA').components;
      const shown = result.criteria.find(c => c.code === 'TA').components;
      // Display strips codes. Verify each original pair before trusting its label.
      const groups = new Map([
        ['ta_overview',1],['ta_key_features_overview',1],['Đặc điểm chính và tổng quan',1],
        ['ta_data',2],['ta_data_support',2],['Dẫn chứng số liệu',2]
      ]);
      const complete = Array.isArray(raw) && raw.length === shown.length &&
        raw.every(item => !Object.hasOwn(item,'code') ||
          (['ta_overview','ta_key_features_overview','ta_data','ta_data_support'].includes(item.code) && groups.get(item.code) === groups.get(item.label)));
      result.figureReview = figureReview({
        scope:job.input.rubricVersion, issued:job.input.imageSha256,
        received:response.imageSha256, readable:response.imageReadable === true,
        essay:job.input.essay, components:complete ? shown : null
      });
    }""")
replace("  if ((await store.read(job.student_id))?.state.id !== job.attempt_id) {", """  const current = (await store.read(job.student_id))?.state;
  if (!current || current.id !== job.attempt_id || (job.input.figurePolicy &&
      (job.input.figurePolicy.version !== 'figure-1' || !current.examId ||
       job.input.figurePolicy.examId !== current.examId || current.examId === 'mock-test-k56' ||
       current.writingVersion !== job.input.writingVersion ||
       current.sections?.writing?.answers?.essay?.trim() !== job.input.essay))) {""")
target.mkdir(exist_ok=False)
(target/'writing-figure.mjs').write_text(facts)
(target/'writing-worker.mjs').write_text("import {createHash} from 'node:crypto';\nimport {figureReview} from './writing-figure.mjs';\n"+src)
