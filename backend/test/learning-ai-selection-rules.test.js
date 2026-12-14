// Synthetic teacher sources. Fixtures deliberately include valid output in the pre-rule AI format.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {validateAiImportResult,previewAiImport} from '../src/learning-ai-import.js';
import {parseFormDefinition} from '../src/learning-contracts.js';
import {copyAuthoringPayload,importReviewContent,validateAuthoringPayload} from '../src/learning-form-authoring.js';
import {previewFormImport} from '../src/learning-form-import.js';
import {evaluateCompleteness,gradeLearningSubmission} from '../src/learning-domain.js';
const cases=[
 ["Em gặp khó khăn gì khi luyện Speaking? Chọn tối đa 2 phương án. Nếu chọn G, chỉ chọn phương án đó.\nA. Phát triển ý\nB. Thiếu từ vựng\nC. Nói ngắt quãng\nD. Phát âm\nE. Ngữ pháp\nF. Liên kết câu\nG. Em chưa nhận thấy vấn đề lớn.","survey",2,"G"],
 ["Sau khi đối chiếu đáp án, em thấy khó ở đâu?\nChọn tối đa hai phương án.\nA. Từ vựng\nB. Tìm ý chính\nC. Đọc câu hỏi\nD. Tốc độ\nE. Suy luận\nF. So khớp\nG. Quản lý thời gian\nH. Em không gặp khó khăn\nNếu chọn H, chỉ chọn phương án đó.","survey",2,"H"],
 ["Khi nghe em gặp khó khăn gì? Chọn tất cả lý do phù hợp. Nếu em không gặp khó khăn, chỉ chọn phương án cuối.\nA. Tốc độ nói\nB. Nối âm\nC. Từ vựng\nD. Em không gặp khó khăn","survey",null,"D"],
 ["Em thích hoạt động nào? Chọn tất cả phương án phù hợp.\nA. Thảo luận\nB. Đọc bài\nC. Làm việc nhóm\nD. Trình bày","survey",null,null],
 ["Em muốn luyện kỹ năng nào? Chọn tối đa 2.\nA. Listening\nB. Reading\nC. Speaking\nD. Writing","survey",2,null],
 ["Em gặp khó khăn gì?\nA. Tốc độ\nB. Từ vựng\nC. Không gặp khó khăn\nChọn tối đa 2. Nếu chọn C, không chọn thêm đáp án khác.","survey",2,"C"],
 ["Em cần luyện gì? Chọn nhiều nhất 2 mục. Nếu chọn “Chưa cần luyện thêm” thì chỉ chọn mục đó.\nTừ vựng\nNgữ pháp\nChưa cần luyện thêm","survey",2,"Chưa cần luyện thêm"],
 ["Em muốn luyện gì? Chọn tối đa 2 phương án.\nA. Nghe\nB. Nói\nC. Đọc\nD. Viết\nLưu ý: Chọn tối đa 3 phương án.","review",null,null],
 ["Em gặp khó khăn gì? Nếu chọn G thì chỉ chọn G.\nA. Tốc độ\nB. Từ vựng\nC. Ngữ pháp","review",null,null],
 ["Em thích hoạt động nào? Chọn tất cả mục phù hợp.\nA. Đọc\nB. Viết\nC. Thảo luận\nĐáp án tham khảo: A, B","survey",null,null],
 ["Which two are verbs? Select two.\nA. write\nB. slowly\nC. read\nD. blue\nAnswer: A, C","exercise",2,null],
 ["Which two are verbs? Select two.\nA. write\nB. slowly\nC. read\nD. blue","exercise_review",null,null],
 ["1. Em thích hoạt động gì? Chọn tối đa 2 phương án. Nếu chọn C chỉ chọn C.\nA. Đọc\nB. Viết\nC. Không mục nào\n\n2. Em muốn học chủ đề nào? Chọn tất cả mục phù hợp.\nA. Thể thao\nB. Môi trường\nC. Giáo dục","batch",null,null],
 ["Trong 2 tuần qua em đã làm hoạt động nào? Chọn tất cả mục phù hợp.\nA. Đọc 2 bài\nB. Học nhóm\nC. Luyện nói","survey",null,null],
 ["Em muốn ôn kỹ năng nào? Chọn đúng 2 phương án.\nA. Nghe\nB. Nói\nC. Đọc","review",null,null],
 ["Which issues apply to you? Choose up to two. If you choose B, select it alone.\nA. Fluency\nB. None of these\nC. Vocabulary\nD. Pronunciation","survey",2,"B"]
];
const hash=text=>createHash('sha256').update(text).digest('hex');
function question(quote,n){
 const lines=quote.split('\n');
 const opts=n===7?lines.slice(1):lines.filter(l=>/^[A-H]\. /u.test(l));
 const answerQuote=lines.find(l=>/^(Answer|Đáp án tham khảo):/u.test(l))||'';
 return {sourceQuote:quote,kind:[11,12].includes(n)?'exercise':'survey',type:'multi',
   prompt:lines[0],options:opts.map((l,i)=>({id:n===16?randomUUID():String.fromCharCode(65+i),label:l.replace(/^[A-H]\. /u,'')})),
   answerQuote,answer:answerQuote.split(': ')[1]||''};
}
function run(n,change=qs=>qs,base={}){
 const text=cases[n-1][0],context={text,sourceHash:hash(text),requestId:randomUUID(),...base};
 const questions=change(text.split('\n\n').map(q=>question(q,n)));
 return validateAiImportResult({requestId:context.requestId,sourceHash:context.sourceHash,questions},context);
}
const all=p=>p.definition.blocks.flatMap(b=>b.items);
const strict=payload=>validateAuthoringPayload({...payload,requireAnswers:true});
for(const [i,[text,mode,cap,symbol]] of cases.entries())test('AI-'+String(i+1).padStart(2,'0')+' · '+mode,()=>{
 const result=run(i+1),{payload}=result,items=all(payload),item=items[0],id=item.itemVersionId,key=payload.gradingKey;
 assert.equal(result.unmappedText,'');assert.equal(items.length,mode==='batch'?2:1);
 assert.ok(!JSON.stringify(payload.definition).includes('sourceHash'));
 assert.ok(!JSON.stringify(payload.definition).includes('expectedOptionId'));
 assert.ok(!JSON.stringify(payload.definition).includes('importReviews'));
 if(mode.includes('review')){
  assert.ok(result.warnings.length);
  assert.throws(()=>strict(payload),/đối chiếu|đáp án/u);
  const copied=copyAuthoringPayload(payload);
  assert.throws(()=>strict(copied),/đối chiếu|đáp án/u);
  if(mode==='exercise_review'){
   assert.equal(item.kind,'exercise');assert.equal(item.graderType,'exact_option_set');
   assert.equal(key.items[id],undefined);assert.equal(result.missingAnswers.length,1);
  }else{
   assert.equal(key.importReviews[id].sourceQuote,text);
   assert.equal(key.importReviews[id].selectionReview,true);
   key.importReviews[id].reviewedContent=importReviewContent(item,key);strict(payload);
   item.options[0].label+=' (sửa)';assert.throws(()=>strict(payload),/đối chiếu/u);
   delete key.importReviews[id];assert.throws(()=>strict(payload),/đối chiếu/u);
  }
  return;
 }
 assert.deepEqual(result.warnings,[]);
 strict(payload);
 if(mode==='exercise'){
  assert.equal(item.kind,mode);assert.equal(item.graderType,'exact_option_set');assert.equal(item.interactionConfig.maxSelections,2);
  assert.deepEqual(key.items[id].expectedOptionIds,['A','C']);
  assert.ok(!JSON.stringify(payload.definition).includes('Answer: A, C'));
  return;
 }
 assert.equal(item.kind,'survey');assert.equal(item.maxScore,0);assert.equal(item.graderType,'none');assert.equal(key.items[id],undefined);
 assert.equal(key.selectionSources[id].sourceHash,hash(text));
 const expected=mode==='batch'?'C':symbol;
 const option=expected&&(expected.length===1?item.options[expected.charCodeAt(0)-65]:item.options.find(o=>o.label===expected));
 assert.equal(item.interactionConfig.maxSelections,mode==='batch'?2:cap??undefined);
 assert.equal(item.interactionConfig.exclusiveOptionId,option?.id);
 if(mode==='batch')assert.deepEqual(items[1].interactionConfig,{});
 if(i===9)assert.deepEqual(key.referenceAnswers[id],['A','B']);
 const copy=copyAuthoringPayload(payload),copyItem=all(copy)[0];
 assert.notEqual(copyItem.itemVersionId,id);assert.equal(copy.gradingKey.selectionSources[copyItem.itemVersionId].sourceHash,hash(text));
 assert.equal(copyItem.interactionConfig.maxSelections,item.interactionConfig.maxSelections);
 assert.ok(copyItem.options.every((o,n)=>o.id!==item.options[n].id&&o.label===item.options[n].label));
 if(i===9)assert.deepEqual(copy.gradingKey.referenceAnswers[copyItem.itemVersionId],copyItem.options.slice(0,2).map(o=>o.id));
 if(option){
   copyItem.options.reverse();strict(copy);
   assert.equal(copyItem.options.find(o=>o.id===copyItem.interactionConfig.exclusiveOptionId).label,option.label);
   copyItem.options=copyItem.options.filter(o=>o.id!==copyItem.interactionConfig.exclusiveOptionId);
   assert.throws(()=>strict(copy));
 }
 if(!cap&&mode==='survey'){
  const values=item.options.filter(o=>o.id!==option?.id).map(o=>o.id);
  assert.doesNotThrow(()=>evaluateCompleteness(payload.definition,{[id]:values}));
 }
});
test('Quy tắc riêng của câu và nguồn cũ vẫn đúng khi trả kết quả đảo thứ tự',()=>{
 const p=run(13,qs=>qs.reverse()).payload;assert.equal(all(p)[0].interactionConfig.exclusiveOptionId,'C');
 assert.deepEqual(all(p)[1].interactionConfig,{});
 const item=all(p)[0];const values=['A','B','C'];
 for(const row of [values,['C','B'],['B','B'],['Z']]){
   assert.throws(()=>gradeLearningSubmission({...p,responses:{[item.itemVersionId]:row}}),
     e=>e.code==='CHECKLIST_SELECTION_INVALID'&&e.itemVersionId===item.itemVersionId);
 }
 for(const row of [[],['A'],['A','B'],['C']]){
   const result=gradeLearningSubmission({...p,responses:row.length?{[item.itemVersionId]:row}:{}});
   assert.ok(result);
 }
});
test('Trần và loại trừ cần chứng cứ cùng câu. Không tin thứ tự, trích dẫn và mã do mô hình đưa',()=>{
 const first=fn=>qs=>{fn(qs[0]);return qs;};
 for(const fn of [q=>q.options.pop(),q=>q.options.reverse(),q=>q.options[0].label='bịa',
    q=>q.selection={maxSelections:2,limitQuote:'không có trong nguồn'}])
   assert.throws(()=>run(1,first(fn)));
 for(const fn of [q=>q.type='mcq',q=>q.selection={maxSelections:3,limitQuote:'Chọn tối đa 2'},
    q=>q.selection={exclusiveLabel:'A',exclusiveQuote:'Nếu chọn G, chỉ chọn phương án đó.'}]){
   const preview=run(1,first(fn));assert.ok(preview.warnings.length);assert.throws(()=>strict(preview.payload));
 }
 assert.throws(()=>run(11,first(q=>q.kind='survey')));
 assert.throws(()=>run(1,qs=>[qs[0],qs[0]]));
 const forged=run(11,first(q=>q.answer='A, D'));assert.throws(()=>strict(forged.payload));
 const missing=run(6);assert.match(all(missing.payload)[0].helpText,/tối đa 2/u);
});
test('Không ghi đè khóa, giải thích hoặc câu đã có khi nhập nhiều đợt',()=>{
 const a=run(11).payload,original=structuredClone(a);const [first]=all(a);
 a.gradingKey.explanations={[first.itemVersionId]:'Giải thích riêng'};
 const second=run(1,undefined,a).payload,third=run(13,undefined,second).payload;
 assert.deepEqual(all(third).slice(0,1),all(original));assert.deepEqual(third.gradingKey.items,a.gradingKey.items);
 assert.deepEqual(third.gradingKey.explanations,a.gradingKey.explanations);
 assert.equal(all(a).length,1);assert.equal(all(third).length,4);strict(third);
});
test('Nhập CSV phân biệt khảo sát, bài có chấm và checklist cũ',()=>{
 const quote=s=>'"'+String(s).replaceAll('"','""')+'"';
 const opts=JSON.stringify(question(cases[0][0],1).options);
 const rows=[['multi','Chọn tối đa 2. Nếu chọn G, chỉ chọn G.',opts,'{"maxSelections":2,"exclusiveOptionId":"G"}','','false'],
 ['multi','Tùy ý',opts,'{}','','false'],['multi','Chọn hai từ',opts,'{}','A,C','true'],
 ['speaking_checklist','Ghi nhận',opts,'{}','','']];
 const p=previewFormImport('type,prompt,options,config,answer,graded,skill\n'+rows.map(r=>[...r,'general'].map(quote).join(',')).join('\n'));
 assert.deepEqual(p.errors,[]);const [survey,free,exercise,legacy]=all(p.payload);
 assert.deepEqual(survey.interactionConfig,{maxSelections:2,exclusiveOptionId:'G'});assert.deepEqual(free.interactionConfig,{});
 assert.equal(exercise.interactionConfig.maxSelections,2);assert.equal(legacy.interactionConfig.maxSelections,2);
 assert.equal(legacy.layoutType,'speaking_issue_checklist');strict(p.payload);
});

function batch(count, base={}, size=0) {
  const questions=Array.from({length:count},(_,i)=>{
    const prompt='Câu '+String(i+1).padStart(3,'0')+'. Em thích mục nào? Chọn tất cả mục phù hợp. '+('ế'.repeat(size))+' “Đọc, viết”';
    return question(prompt+'\nA. Thứ nhất\nB. Thứ hai',1);
  });
  const text=questions.map(q=>q.sourceQuote).join('\n\n');
  const identity={requestId:randomUUID(),sourceHash:hash(text)};
  return validateAiImportResult({...identity,questions},{...identity,text,...base});
}
test('Giới hạn từng phần, nhóm tạm 40, tổng phiếu 100 và 101. Không cắt câu hoặc thay câu có sẵn',()=>{
  const p=batch(39).payload,targetBlockId=p.definition.blocks[0].blockId,base={...p,targetBlockId};
  const more=batch(1,base).payload;
  assert.equal(more.definition.blocks[0].items.length,40);
  assert.throws(()=>batch(2,base),e=>e.code==='AI_IMPORT_LIMIT'&&/1 câu/u.test(e.message));
  assert.equal(all(p).length,39);
  assert.deepEqual(batch(41).payload.definition.blocks.map(b=>b.items.length),[40,1]);
  assert.deepEqual(batch(100).payload.definition.blocks.map(b=>b.items.length),[40,40,20]);
  assert.equal(all(batch(60,more).payload).length,100);
  assert.throws(()=>batch(61,more),e=>e.code==='AI_IMPORT_FORM_FULL');
  assert.throws(()=>batch(101),e=>e.code==='AI_IMPORT_INVALID'||e.code==='AI_IMPORT_FORM_FULL');
  assert.throws(()=>batch(40,{...p,targetBlockId:randomUUID()}),e=>e.code==='AI_IMPORT_TARGET');
  assert.match(previewFormImport('ế'.repeat(80001)).errors[0].message,/240 KB/u);
  assert.doesNotMatch(previewFormImport('ế'.repeat(80000)).errors[0].message,/240 KB/u);
});
test('Ba lời gọi cùng lúc, trả ngược, sai phiên bản, quá tải, biên độ dài và 429',async()=>{
  let resolve, active=0;
  const gate=new Promise(r=>{resolve=r;});
  const simulate=async text=>{
    const requestId=randomUUID();const q=question(cases[0][0],1);
    return previewAiImport({requestId,text,fetchImpl:async()=>{
      active++;await gate;
      return Response.json({modelVersion:'gemini-3.8-flash',text:JSON.stringify({requestId,sourceHash:hash(text),questions:[q]})});
    }});
  };
  const work=[6000,6001,60000].map(n=>simulate(cases[0][0].padEnd(n,' ')));
  assert.equal(active,3);
  try{await assert.rejects(simulate(cases[0][0]),e=>e.code==='AI_IMPORT_BUSY');}finally{resolve();}
  for(const r of await Promise.all(work))assert.equal(all(r.payload)[0].interactionConfig.exclusiveOptionId,'G');
  let calls=0;
  await assert.rejects(simulate('x'.repeat(60001)),e=>e.code==='AI_IMPORT_TOO_LARGE');assert.equal(active,3);
  await assert.rejects(previewAiImport({text:'Câu mẫu',fetchImpl:async()=>{calls++;return Response.json({modelVersion:'other'});}}),
    e=>e.code==='AI_IMPORT_MODEL_MISMATCH');assert.equal(calls,2);
  calls=0;
  await assert.rejects(previewAiImport({text:'Câu mẫu',fetchImpl:async()=>{calls++;return new Response(null,{status:429});}}),
    e=>e.code==='AI_IMPORT_UPSTREAM');assert.equal(calls,2);
});
test('Nội dung riêng và ô giải thích đi cùng mã mới, xác nhận từng câu không phụ thuộc số thứ tự',()=>{
  const p=run(8).payload,[item]=all(p),review=p.gradingKey.importReviews[item.itemVersionId];
  review.reviewedContent=importReviewContent(item,p.gradingKey);item.position=3;strict(p);
  item.interactionConfig.maxSelections=1;assert.throws(()=>strict(p),/đối chiếu/u);
  const q=run(1).payload,[control]=all(q),id=control.itemVersionId;
  q.definition.blocks[0].items.push({...structuredClone(control),itemFamilyId:randomUUID(),itemVersionId:randomUUID(),position:2,
    interactionType:'long_text',layoutType:'inline_option_text',pedagogicalTypeCode:'reflection',kind:undefined,
    prompt:'Giải thích thêm',options:[],required:false,interactionConfig:{visibleWhenItemVersionId:id,visibleWhenValue:'B',requiredWhenVisible:true}});
  const clone=copyAuthoringPayload(q),[newParent,child]=all(clone);
  assert.equal(child.interactionConfig.visibleWhenItemVersionId,newParent.itemVersionId);
  assert.equal(child.interactionConfig.visibleWhenValue,newParent.options[1].id);
  assert.notEqual(child.interactionConfig.visibleWhenValue,'B');
  strict(clone);
});

test('Không đưa key vào nội dung công khai, không đổi khảo sát cá nhân thành câu chấm',()=>{
 assert.throws(()=>run(11,qs=>qs.map(q=>({...q,prompt:q.sourceQuote}))),e=>e.code==='AI_IMPORT_ANSWER_IN_STEM');
 assert.throws(()=>run(1,qs=>qs.map(q=>({...q,kind:'exercise'}))),e=>e.code==='AI_IMPORT_KIND_MISMATCH');
});

test('Mở theo giai đoạn, dừng riêng AI và khóa phát vẫn cho học viên đọc, làm và nộp',async()=>{
 const {mkdtempSync,writeFileSync,unlinkSync,rmdirSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {aiImportPaused,selectionWritesPaused}=await import('../src/learning-authoring-policy.js');
 const folder=mkdtempSync(join(tmpdir(),'pl-policy-')),file=join(folder,'stage');
 const keys=['LEARNING_SELECTION_POLICY_FILE','LEARNING_SELECTION_WRITES_DISABLED','LEARNING_AI_IMPORT_PAUSED'];
 const save=keys.map(k=>process.env[k]);
 const apply=(stage,ai,selection)=>{
  if(stage!==null)writeFileSync(file,stage);
  assert.equal(aiImportPaused(),ai);
  assert.equal(selectionWritesPaused(),selection);
 };
 try{
  for(const k of keys)delete process.env[k];
  apply(null,false,false);
  const {payload}=run(1),item=all(payload)[0];
  process.env.LEARNING_SELECTION_POLICY_FILE=file;
  apply(null,true,true);apply('',true,true);apply('unknown',true,true);apply('hold',true,true);
  let sent=0;
  await assert.rejects(previewAiImport({text:cases[0][0],fetchImpl:async()=>{sent++}}),e=>e.code==='AI_IMPORT_PAUSED'&&e.httpStatus===503);
  assert.equal(sent,0);
  assert.throws(()=>strict(payload),e=>e.code==='DRAFT_SELECTION_PAUSED');
  assert.doesNotThrow(()=>validateAuthoringPayload({...payload,allowIncomplete:true}));
  assert.doesNotThrow(()=>evaluateCompleteness(payload.definition,{}));
  assert.doesNotThrow(()=>gradeLearningSubmission({...payload,responses:{}}));
  assert.throws(()=>evaluateCompleteness(payload.definition,{[item.itemVersionId]:item.options.slice(0,3).map(x=>x.id)}),
     e=>e.code==='CHECKLIST_SELECTION_INVALID'&&e.itemVersionId===item.itemVersionId);
  apply('manual',true,false);strict(payload);
  apply('open',false,false);strict(payload);
  process.env.LEARNING_AI_IMPORT_PAUSED='1';apply('open',true,false);
  process.env.LEARNING_SELECTION_WRITES_DISABLED='1';apply('open',true,true);
  unlinkSync(file);apply(null,true,true);
 }finally{
  for(const [i,k] of keys.entries()){if(save[i]===undefined)delete process.env[k];else process.env[k]=save[i]}
  try{unlinkSync(file)}catch(e){if(e.code!=='ENOENT')throw e}
  rmdirSync(folder);
 }
});

test('Nhật ký chỉ đếm câu của lần nhập đang xét, phát hiện cấu hình lệch và không chứa nội dung',async()=>{
 const {selectionCounts}=await import('../src/learning-selection-rules.js');
 const item=(id,cfg)=>({itemVersionId:id,prompt:'lời dẫn riêng',interactionConfig:cfg});
 const config={maxSelections:2,exclusiveOptionId:'survey-only'};
 const payload={definition:{blocks:[{items:[item('q1',config),item('q2',{}),item('q3',{})]}]},
   gradingKey:{selectionSources:{q1:{requestId:'new',...config},q2:{requestId:'old',...config},
     q3:{requestId:'new',reviewRequired:true,sourceQuote:'đề riêng'}}}};
 const expected={ruleCount:2,limited:1,exclusive:1,pending:1,configMismatch:0};
 assert.deepEqual(selectionCounts(payload,'new'),expected);
 payload.definition.blocks[0].items[0].interactionConfig={};
 assert.deepEqual(selectionCounts(payload,'new'),{...expected,limited:0,exclusive:0,configMismatch:1});
 assert.equal(selectionCounts(payload,null).ruleCount,0);
 assert.equal(selectionCounts(payload,'old').ruleCount,1);
});
test('Không dùng tiền tố dòng đáp án như đáp án trọn vẹn, kể cả khi trích câu bị cắt',()=>{
 for(const cut of [false,true]){
  const result=run(11,([q])=>{
   q.answer='A';q.answerQuote='Answer: A';
   if(cut)q.sourceQuote=q.sourceQuote.replace(/, C$/u,'');
   return [q];
  });
  const [item]=all(result.payload);
  assert.equal(result.payload.gradingKey.items[item.itemVersionId],undefined);
  assert.ok(result.warnings.length);
  assert.throws(()=>strict(result.payload),/đáp án|đối chiếu/u);
 }
});
test('Đáp án dùng chữ cái nguồn không được trỏ sang phương án khác do mã AI gán ngược',()=>{
 const result=run(11,([q])=>{
  [q.options[0].id,q.options[1].id]=[q.options[1].id,q.options[0].id];
  return [q];
 });
 const [item]=all(result.payload);
 assert.equal(result.payload.gradingKey.items[item.itemVersionId],undefined);
 assert.ok(result.warnings.length);
 assert.throws(()=>strict(result.payload),/đáp án|đối chiếu/u);
});
test('Đề không đánh chữ cái bị bỏ một dòng vẫn cần đối chiếu, không tự phát',()=>{
 const result=run(7,([q])=>{q.options.splice(1,1);return [q];});
 const [item]=all(result.payload);
 const review=result.payload.gradingKey.importReviews?.[item.itemVersionId];
 assert.equal(review?.selectionReview,true);
 assert.match(review.sourceQuote,/Ngữ pháp/u);
 assert.throws(()=>strict(result.payload),/đối chiếu/u);
});
test('Không đoán lựa chọn đứng riêng từ chữ “cuối” nếu đề không đánh chữ và không dẫn nhãn',()=>{
 const text='Em muốn ôn gì? Chọn nhiều mục. Nếu em không muốn ôn, chỉ chọn phương án cuối.\nNghe\nNói\nKhông muốn ôn';
 const context={text,sourceHash:hash(text),requestId:randomUUID()};
 const result=validateAiImportResult({requestId:context.requestId,sourceHash:context.sourceHash,questions:[question(text,7)]},context);
 const [item]=all(result.payload);
 assert.equal(item.interactionConfig.exclusiveOptionId,undefined);
 assert.equal(result.payload.gradingKey.importReviews?.[item.itemVersionId]?.selectionReview,true);
 assert.throws(()=>strict(result.payload),/đối chiếu/u);
});
test('Một điều kiện loại trừ không được nuốt trần số lượng khác trên cùng dòng',()=>{
 const text='Em muốn ôn gì? Nếu chọn C thì chỉ chọn C, còn lại chọn tối đa 2 phương án.\nA. Nghe\nB. Nói\nC. Chưa muốn ôn\nD. Đọc';
 const context={text,sourceHash:hash(text),requestId:randomUUID()};
 const result=validateAiImportResult({requestId:context.requestId,sourceHash:context.sourceHash,questions:[question(text,1)]},context);
 const [item]=all(result.payload);
 const config=item.interactionConfig;
 if(config.maxSelections===2&&config.exclusiveOptionId==='C')return;
 assert.ok(result.warnings.length);
 assert.throws(()=>strict(result.payload),/đối chiếu/u);
});

test('Nếu trích câu dừng trước phương án cuối thì không lấy phương án kế làm mục đứng riêng',()=>{
 assert.throws(()=>run(3,([q])=>{
  q.options.pop();q.sourceQuote=q.sourceQuote.split('\nD.')[0];
  return [q];
 }),e=>e.code==='AI_IMPORT_UNGROUNDED');
});
test('Chấp nhận nguyên dòng key kể cả CRLF và khoảng trắng cuối, không đổi nội dung chấm',()=>{
 const text=cases[10][0].replaceAll('\n','\r\n')+'  \r\n';
 const context={text,sourceHash:hash(text),requestId:randomUUID()};
 const q=question(cases[10][0],11);q.sourceQuote=text.trim();
 const {payload}=validateAiImportResult({requestId:context.requestId,sourceHash:context.sourceHash,questions:[q]},context);
 const [item]=all(payload);assert.deepEqual(payload.gradingKey.items[item.itemVersionId].expectedOptionIds,['A','C']);
 strict(payload);
});
