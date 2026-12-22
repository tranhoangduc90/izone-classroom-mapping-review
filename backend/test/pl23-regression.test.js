// PL23: dữ liệu giả, không gọi AI hoặc DB ngoài.
import test from 'node:test';
import assert from 'node:assert/strict';
import {unsafeExact,sourcePlan} from '../src/learning-ai-source.js';
import {gradeLearningSubmission} from '../src/learning-domain.js';
import {fixture} from './fixtures/numbered-grading.js';
import {createLearningFormLibrary} from '../src/learning-form-library.js';

test('PL23 exact chỉ bị chặn khi đúng grader và có dấu hiệu câu mở',()=>{
 const item={itemVersionId:'fake',graderType:'accepted_text',prompt:'Name a city',helpText:''};
 assert.equal(unsafeExact(item),false);
 assert.equal(unsafeExact({...item,prompt:'Rewrite this'}),true);
 assert.equal(unsafeExact({...item,helpText:'Your opinion'}),true);
 assert.equal(unsafeExact(item,{items:{fake:{accepted:['đáp án tham khảo']}}}),true);
 assert.equal(unsafeExact({...item,graderType:'none',prompt:'Rewrite this'}),false);
});

test('PL23 bảng key trùng số câu phải báo xung đột, không chọn key cuối',()=>{
 const prompt='1. Name a city',q={prompt,sourceQuote:prompt,kind:'exercise',type:'short_answer',options:[],acceptedAnswers:[],answer:''};
 const result=sourcePlan(prompt+'\nAnswer key\n1. Hanoi\n1. Hue',[q],[]);
 assert.equal(q.conflict,true);assert.deepEqual(q.acceptedAnswers,[]);
 assert.equal(result.evidence[0].key,'');
});

test('PL23 từng ô: bằng giới hạn được điểm; quá giới hạn vẫn sai dù khớp key',()=>{
 const f=fixture(),item=f.items[2],id=item.itemVersionId,key=f.gradingKey.items[id];
 key.acceptedBySlot=[['one two'],['one two three']];key.normalization.acceptedWordCountMax=2;
 const grade=values=>gradeLearningSubmission({...f,responses:{[id]:values}}).items[2];
 const r=grade(['one two','one two three']);
 assert.equal(r.scoreEarned,1);assert.equal(r.slotResults[0].answerState,'answered');
 assert.equal(r.slotResults[1].answerState,'invalid');assert.equal(r.slotResults[1].scoreEarned,0);
 assert.equal(grade(['','']).slotResults[0].answerState,'blank');
 key.normalization.acceptedWordCountMax=null;
 assert.equal(grade(['one two','one two three']).scoreEarned,2);
 delete key.normalization.acceptedWordCountMax;
 assert.equal(grade(['one two','one two three']).scoreEarned,2);
});

test('PL23 kho chung từ chối từng điều kiện duyệt trước mọi truy vấn ghi',async()=>{
 const base={scope:'personal',revision:1,contentHash:'fake',status:'approved',approvedRevision:1,definition:{courseCode:'34'}};
 const pool={query(){assert.fail('Không được truy vấn DB khi chưa đủ điều kiện duyệt');}};
 for(const change of [{status:'draft'},{approvedRevision:0},{definition:{courseCode:''}}]){
  const library=createLearningFormLibrary({pool,drafts:{get:async()=>({...base,...change})}});
  await assert.rejects(()=>library.store({draftId:'fake',expectedRevision:1,expectedHash:'fake',scope:'izone',reviewer:{email:'fake@example.test'}}),e=>e.code==='LIBRARY_APPROVAL_REQUIRED');
 }
});

import {createLearningFormDraftService} from '../src/learning-form-drafts.js';
test('PL23 nháp cá nhân không thuộc phiên trả 404 trước khi đọc nội dung',async()=>{
 const reviewer={email:'other@example.test'};
 const pool={query:async(sql,args)=>{
  assert.match(sql,/lower\(owner_email\)=lower\(\$2\)/);
  assert.deepEqual(args,['fake-id',reviewer.email]);return {rowCount:0,rows:[]};
 }};
 const drafts=createLearningFormDraftService({pool});
 await assert.rejects(()=>drafts.get({id:'fake-id',reviewer}),e=>e.code==='DRAFT_NOT_FOUND'&&e.httpStatus===404);
});
