import test from 'node:test';
import assert from 'node:assert/strict';
import {CODE} from '../src/domain.js';
import {findListeningCta} from '../src/cta-registration.js';
import {CTA,planDocWrite} from '../src/docs.js';

const url='https://example.test/exact-entry';
const id='fixture-practice-enter-exact-20261129';
const tabId='fixture-tab';
const binding={document_id:id,tab_id:tabId,code:CODE};
const job={kind:'cta',payload:{url}};
const [first,second]=[CTA.slice(0,'NHẤN VÀO'.length),CTA.slice('NHẤN VÀO '.length)];

function paragraph(start,text,link){
  const content=text+'\n';
  return{paragraph:{elements:[{startIndex:start,endIndex:start+content.length,textRun:{content,textStyle:link?{link:{url:link},bold:true}:{bold:true}}}]}};
}
function example(content){
  return{documentId:id,revisionId:'expected-revision',tabs:[{tabProperties:{tabId},documentTab:{body:{content}}}]};
}

test('Enter trong nhãn CTA giữ đúng mã, hai dải link và chạy lại 0 ghi',()=>{
  const document=example([paragraph(1,'GIỮ DÒNG NÀY'),paragraph(30,first),paragraph(50,second),paragraph(100,CODE)]);
  assert.deepEqual(findListeningCta(document),{tabId});
  const plan=planDocWrite(document,binding,job);
  assert.equal(plan.revisionId,'expected-revision');
  assert.deepEqual(plan.requests.map(r=>r.updateTextStyle.range),[
    {startIndex:30,endIndex:30+first.length,tabId},{startIndex:50,endIndex:50+second.length,tabId}
  ]);
  assert.ok(plan.requests.every(r=>r.updateTextStyle.textStyle.link.url===url&&r.updateTextStyle.fields==='link,underline,foregroundColor'));
  const replay=example([paragraph(30,first,url),paragraph(50,second,url),paragraph(100,CODE)]);
  assert.deepEqual(planDocWrite(replay,binding,job),{revisionId:'expected-revision',requests:[],verified:true});
});

test('Shift+Enter và NBSP gắn đúng phần còn thiếu với cùng nhãn',()=>{
  const document=example([paragraph(30,first.replace(' ','\u00a0')+'\v'+second),paragraph(100,CODE)]);
  assert.deepEqual(findListeningCta(document),{tabId});
  const plan=planDocWrite(document,binding,job);
  assert.deepEqual(plan.requests.map(r=>r.updateTextStyle.range),[
    {startIndex:30,endIndex:30+first.length,tabId},
    {startIndex:31+first.length,endIndex:31+first.length+second.length,tabId}
  ]);
  const oneLinked=example([paragraph(30,first,url),paragraph(50,second),paragraph(100,CODE)]);
  assert.deepEqual(planDocWrite(oneLinked,binding,job).requests.map(r=>r.updateTextStyle.range.startIndex),[50]);
});

test('Không ghép CTA qua hai ô và giữ chốt mã, tab, Doc và URL xung đột',()=>{
  const separate=example([{table:{tableRows:[{tableCells:[{content:[paragraph(1,first)]},{content:[paragraph(30,second),paragraph(100,CODE)]}]}]}}]);
  assert.throws(()=>findListeningCta(separate),{code:'CTA_SCOPE_AMBIGUOUS'});
  assert.throws(()=>planDocWrite(separate,binding,job),{code:'DOC_CTA_AMBIGUOUS'});
  const wrong=example([paragraph(1,first),paragraph(30,second),paragraph(100,'fixture-wrong-code')]);
  assert.throws(()=>findListeningCta(wrong),{code:'CTA_SCOPE_AMBIGUOUS'});
  assert.throws(()=>planDocWrite(wrong,binding,job),{code:'DOC_CODE_MISMATCH'});
  const twice=example([paragraph(1,CTA),paragraph(50,first),paragraph(70,second),paragraph(150,CODE)]);
  assert.throws(()=>findListeningCta(twice),{code:'CTA_SCOPE_AMBIGUOUS'});
  assert.throws(()=>planDocWrite(twice,binding,job),{code:'DOC_CTA_AMBIGUOUS'});
  const closed=example([paragraph(1,first,url),paragraph(30,second,'https://example.test/other'),paragraph(100,CODE)]);
  assert.throws(()=>planDocWrite(closed,binding,job),{code:'DOC_CTA_AMBIGUOUS'});
  assert.throws(()=>planDocWrite(closed,{...binding,document_id:'different-id'},job),{code:'DOC_IDENTITY_MISMATCH'});
  assert.throws(()=>planDocWrite(closed,{...binding,tab_id:'different-tab'},job),{code:'DOC_TAB_NOT_FOUND'});
});

test('CTA Listening Homework tách đoạn giữ kết quả không áp dụng cho thực chiến',()=>{
  const document=example([paragraph(1,first),paragraph(30,second),paragraph(100,'67-listening-horton-castle')]);
  assert.equal(findListeningCta(document),null);
});
