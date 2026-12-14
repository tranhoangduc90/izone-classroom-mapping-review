// Run against the deployed Google Docs adapter in the integration copy. No network or document credentials.
import assert from 'node:assert/strict';
import {previewGoogleDocsImport,normalizeGoogleDocument,previewDocsQuestion,groupDocsQuestions} from '../src/learning-docs-import.js';
import {validateAuthoringPayload,copyAuthoringPayload} from '../src/learning-form-authoring.js';
const rows=[
 'Phần 1. Reading',
 'Câu 1. Em gặp khó khăn nào khi đọc? Chọn tối đa 2 phương án.',
 'A. Từ vựng','B. Ý chính','C. Chưa gặp khó khăn', 'Nếu chọn C, chỉ chọn phương án đó.',
 'Câu 2. Em muốn luyện kỹ năng nào? Chọn tất cả mục phù hợp.',
 'A. Nghe','B. Đọc','C. Em chưa gặp vấn đề lớn',
 'Câu 3. Em thích mục nào? Chọn đúng 2.',
 'A. Một','B. Hai','C. Ba',
 'Câu 4. Em gặp khó khăn gì? Chọn tất cả mục phù hợp. Nếu em không gặp khó khăn, chỉ chọn phương án cuối.',
 'A. Học nhóm','B. Khác','C. Không có',
];
const doc={documentId:'mockDocument123456',revisionId:'example-revision',title:'Phiếu phản hồi',
  body:{content:rows.map(content=>({paragraph:{elements:[{textRun:{content}}]}}))}};
const snapshot=normalizeGoogleDocument(doc),groups=groupDocsQuestions(snapshot);
assert.equal(groups.questions.length,4);
const full=previewGoogleDocsImport(doc);
assert.deepEqual(full.errors,[]);
const [first,free,warn,last,detail]=full.payload.definition.blocks.flatMap(b=>b.items);
assert.equal(first.kind,'survey');assert.equal(first.maxScore,0);
assert.deepEqual(first.interactionConfig,{maxSelections:2,exclusiveOptionId:'C'});
assert.match(first.prompt,/Nếu chọn C/u);
assert.deepEqual(free.interactionConfig,{});
assert.deepEqual(last.interactionConfig,{exclusiveOptionId:'C'});
assert.equal(detail.interactionConfig.visibleWhenItemVersionId,last.itemVersionId);
assert.equal(detail.interactionConfig.visibleWhenValue,'B');
assert.equal(detail.layoutType,'inline_option_text');
const key=full.payload.gradingKey;
assert.equal(key.importReviews[warn.itemVersionId].selectionReview,true);
assert.equal(key.selectionSources[warn.itemVersionId].reviewRequired,true);
assert.throws(()=>validateAuthoringPayload({...full.payload,requireAnswers:true}),e=>e.code==='DRAFT_IMPORT_REVIEW_REQUIRED');
const copy=copyAuthoringPayload(full.payload);
assert.throws(()=>validateAuthoringPayload({...copy,requireAnswers:true}),e=>e.code==='DRAFT_IMPORT_REVIEW_REQUIRED');
for(const [i,q] of groups.questions.entries()){
  const p=previewDocsQuestion(snapshot,q.sourceId);
  assert.deepEqual(p.errors,[]);
  assert.deepEqual(p.payload.definition.blocks[0].items[0].interactionConfig,[first,free,warn,last][i].interactionConfig);
  if(i===2)assert.equal(p.rows[0].selectionReview,true);
  else validateAuthoringPayload({...p.payload,requireAnswers:true});
}
console.log('PASS Docs isolated document, grouped questions, exclusive, caps, free survey, pending review, copy and dependent field');
