import {createClassroomPracticeEntry} from '../src/classroom-practice-entry.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {CODE} from '../src/domain.js';
import {createCtaRegistrar,findReadingCta} from '../src/cta-registration.js';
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
  assert.deepEqual(findReadingCta(document),{tabId});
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
  assert.deepEqual(findReadingCta(document),{tabId});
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
  assert.throws(()=>findReadingCta(separate),{code:'CTA_SCOPE_AMBIGUOUS'});
  assert.throws(()=>planDocWrite(separate,binding,job),{code:'DOC_CTA_AMBIGUOUS'});
  const wrong=example([paragraph(1,first),paragraph(30,second),paragraph(100,'fixture-wrong-code')]);
  assert.throws(()=>findReadingCta(wrong),{code:'CTA_SCOPE_AMBIGUOUS'});
  assert.throws(()=>planDocWrite(wrong,binding,job),{code:'DOC_CODE_MISMATCH'});
  const twice=example([paragraph(1,CTA),paragraph(45,CODE),paragraph(100,first),paragraph(130,second),paragraph(180,CODE)]);
  assert.throws(()=>findReadingCta(twice),{code:'CTA_SCOPE_AMBIGUOUS'});
  assert.throws(()=>planDocWrite(twice,binding,job),{code:'DOC_CODE_MISMATCH'});
  const closed=example([paragraph(1,first,url),paragraph(30,second,'https://example.test/other'),paragraph(100,CODE)]);
  assert.throws(()=>planDocWrite(closed,binding,job),{code:'DOC_CTA_AMBIGUOUS'});
  assert.throws(()=>planDocWrite(closed,{...binding,document_id:'different-id'},job),{code:'DOC_IDENTITY_MISMATCH'});
  assert.throws(()=>planDocWrite(closed,{...binding,tab_id:'different-tab'},job),{code:'DOC_TAB_NOT_FOUND'});
});

test('Hai nút cùng nhãn nhận link theo mã và giữ link của nút bên cạnh',()=>{
  const otherCode='67-reading-materials-beyond-concrete-matching-information-nen-cap-1';
  const document=example([paragraph(1,CTA,'https://example.test/other'),paragraph(60,otherCode),paragraph(180,CTA),paragraph(240,CODE)]);
  assert.deepEqual(findReadingCta(document),{tabId});
  assert.deepEqual(planDocWrite(document,binding,job).requests.map(r=>r.updateTextStyle.range.startIndex),[180]);
  const replay=example([paragraph(1,CTA,'https://example.test/other'),paragraph(60,otherCode),paragraph(180,CTA,url),paragraph(240,CODE)]);
  assert.equal(planDocWrite(replay,binding,job).verified,true);
});

test('Biên nhận Classroom hợp lệ đi qua tuyến cũ mà không ghi lại CTA',async()=>{
  const code='67-practice-reading_c19_t4_p2_deep_sea_mining';
  const pageBase='https://example.test/reading-practice/';
  const classroomBinding='01923291-abcd-7123-a456-123456789abc';
  const entryUrl=pageBase+'?lesson='+code+'#classroom='+classroomBinding;
  const event={doc_id:id,classroom_course_id:'100',coursework_id:'200',submission_id:'300',student_id:'400'};
  const row={id:classroomBinding,tab_id:tabId,classroom_google_user_id:'400',classroom_submission_id:'300',
    cta_verified_at:'2026-12-10T00:04:59.313Z',course_id:'100',coursework_id:'200'};
  let current=row, selectedLink=entryUrl, queries=0, checks=0;
  const handle=createCtaRegistrar({pageBase,
    pool:{query:async(sql,params)=>{
      queries++;
      assert.match(sql,/JOIN reading_practice[.]classroom_delivery/);
      assert.deepEqual(params,[id,code]);
      return {rows:[current]};
    }},
    docs:{read:async()=>example([paragraph(14,CTA,selectedLink),paragraph(95,code)]),
      write:()=>assert.fail('verified receipt must not write')},
    verifyClassroomCopy:async value=>{checks++;assert.deepEqual(value,event);},
    resolveOwner:()=>assert.fail('native receipt must not register a second owner'),
  });
  for(let i=0;i<2;i++){
    assert.deepEqual(await handle(event),{documentId:id,status:'verified',code,entryMode:'classroom',
      bindingId:classroomBinding,entryUrl});
  }
  assert.equal(queries,2);
  assert.equal(checks,2);
  current={...row,classroom_submission_id:'other'};
  await assert.rejects(handle(event),{code:'DOC_IDENTITY_MISMATCH'});
  current=row;
  selectedLink=undefined;
  await assert.rejects(handle(event),{code:'DOC_READBACK_FAILED'});
});

test('Mã ở ô khác bị giữ chờ, mẫu nút lồng ngay trước mã vẫn được nhận',()=>{
  const label=paragraph(1,CTA),marker=paragraph(100,CODE);
  const table=(...contents)=>({table:{tableRows:[{tableCells:contents.map(content=>({content}))}]}});
  const wrong=example([table([label],[marker])]);
  assert.throws(()=>findReadingCta(wrong),{code:'CTA_CODE_MISMATCH'});
  assert.throws(()=>planDocWrite(wrong,binding,job),{code:'DOC_CODE_MISMATCH'});
  const nested=example([table([table([label]),marker])]);
  assert.deepEqual(findReadingCta(nested),{tabId});
  assert.equal(planDocWrite(nested,binding,job).requests.length,1);
});

test('Practice keeps the stored edition with an independently verified replacement template',async()=>{
 const pageBase='https://example.test/practice/';
 const oldId='fixture-former-template',templateDocumentId='fixture-replacement-template';
 const input={courseId:'100',courseWorkId:'200',code:CODE,version:'fixture-v1',templateDocumentId,
  googleUserId:'400',submissionId:'300',documentId:id,tabId,checkOnly:true,
  observedUrl:pageBase+'?lesson='+CODE+'#classroom=fixture-binding'};
 const delivery={id:'fixture-delivery',template_document_id:oldId,version:input.version};
 const row={id:'fixture-binding',document_id:id,source_course_id:'100',source_work_id:'200',
  classroom_delivery_id:delivery.id,classroom_google_user_id:'400',classroom_submission_id:'300',
  tab_id:tabId,cta_verified_at:'2026-12-10T12:00:00Z'};
 let checkCalls=0;
 const pool={query:async(sql)=>{
   if(sql.startsWith('SELECT d.id'))return{rows:[structuredClone(delivery)]};
   assert.match(sql,/^SELECT b[.][*]/);
   return{rows:[structuredClone(row)]};
  }};
 const make=verifyClassroomEntry=>createClassroomPracticeEntry({pool,pageBase,verifyClassroomEntry,
  transaction:(db,run)=>run(db)});
 const supported=make(async evidence=>{checkCalls++;assert.equal(evidence.templateDocumentId,templateDocumentId);
  assert.equal(evidence.documentId,id);return{name:'QA learner'};});
 const receipt=await supported.copy(input);
 assert.equal(receipt.status,'verified');
 assert.equal(receipt.created,false);
 assert.equal(receipt.version,input.version);
 assert.equal(checkCalls,1);
 assert.equal(delivery.template_document_id,oldId);
 await assert.rejects(make().copy(input),{code:'CLASSROOM_PRACTICE_SOURCE_CHANGED'});
});

test('Legacy Reading registers each paired code and isolates a duplicated code', async()=>{
 const codes=['67-practice-reading_c19_t4_p2_deep_sea_mining','67-practice-reading_c20_t3_p1_frozen_food'];
 const event={doc_id:id,classroom_course_id:'100',coursework_id:'200',submission_id:'300',student_id:'400',class_name:'QA67',check_only:true};
 const checked=[];
 const pair=(code,start)=>[paragraph(start,CTA),paragraph(start+80,code)];
 const good=[...pair(codes[0],10),...pair(codes[1],200)];
 let document=example(good);
 const register=createCtaRegistrar({docs:{read:async()=>document},service:{
  lessonCatalog:async({code})=>{checked.push(code);return{classes:[{classCode:event.class_name}]};}
 },verifyClassroomCopy:async value=>assert.equal(value,event)});
 const eligible=await register(event);
 assert.equal(eligible.status,'eligible');
 assert.deepEqual(eligible.targets.map(target=>target.code),codes);
 document=example([...good,...pair(codes[0],390)]);
 const mixed=await register(event);
 assert.equal(mixed.status,'review');
 assert.deepEqual(mixed.targets.map(target=>target.code),[codes[1]]);
 assert.deepEqual(checked,[...codes,codes[1]]);
});

test('Cùng mã thực chiến sau khi đổi chữ nút trong bảng một ô',()=>{
  const caption='Bắt đầu làm bài';
  const label=paragraph(30,caption),marker=paragraph(100,CODE);
  label.paragraph.paragraphStyle={alignment:'CENTER'};
  const style=label.paragraph.elements[0].textRun.textStyle;
  style.foregroundColor={color:{rgbColor:{red:1,green:1,blue:1}}};
  const wrap=content=>({table:{tableRows:[{tableCells:[{content}]}]}});
  const table=wrap([label]);
  const document=example([wrap([table,marker])]);
  assert.deepEqual(findReadingCta(document),{tabId});
  const plan=planDocWrite(document,binding,job);
  assert.deepEqual(plan.requests.map(r=>r.updateTextStyle.range),[
    {startIndex:30,endIndex:30+caption.length,tabId},
  ]);
  style.link={url};
  assert.equal(planDocWrite(document,binding,job).verified,true);
  table.table.tableRows[0].tableCells[0].content.unshift(paragraph(21,'Nội dung khác'));
  assert.throws(()=>findReadingCta(document),{code:'CTA_SCOPE_AMBIGUOUS'});
});
