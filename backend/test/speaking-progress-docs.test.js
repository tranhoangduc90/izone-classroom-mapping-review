import test from 'node:test';
import assert from 'node:assert/strict';
import {progressPayload,planProgressWrite,verifyProgressWrite} from '../src/speaking-progress-docs.js';
const docId='fixture-speaking-doc';
const payload=progressPayload({parts:[{part_key:'freestyle'}],links:[{kind:'main',part:'freestyle',status:'accepted',question_count:2}],requiredPracticeCount:2,assignmentCode:'67-speaking-fixture',documentId:docId,independent:true});
function document(text='',link='') {
  const heading={content:[{paragraph:{elements:[{textRun:{content:'TÌNH TRẠNG NỘP BÀI SPEAKING\n'}}]}}]};
  const cell={content:[{paragraph:{elements:[{startIndex:100,endIndex:101+text.length,textRun:{content:text+'\n',textStyle:{link:{url:link}}}}]}}]};
  return {documentId:docId,revisionId:'revision-fixture',tabs:[{tabProperties:{tabId:'t.0'},documentTab:{body:{content:[{paragraph:{elements:[{textRun:{content:'67-speaking-fixture\n'}}]}},{table:{tableRows:[{tableCells:[heading]},{tableCells:[cell]}]}}]}}}]};
}
const row={document_id:docId,tab_id:'t.0',assignment_code:'67-speaking-fixture',payload,last_text:'',last_link:''};
test('Docs reports accepted parts before a receipt, with short supplement labels',()=>{
  assert.match(payload.text,/1\/3 phần/);assert.match(payload.text,/Speaking chính: đã xác nhận 2 câu/);
  assert.match(payload.text,/Bổ trợ 1: chưa xác nhận/);assert.doesNotMatch(payload.text,/đã nộp/i);
  assert.match(payload.link,/teacher-progress.html\?code=/);
});
test('managed partial progress becomes final and manual edits remain protected',()=>{
  const first=planProgressWrite(document(),row);assert.ok(first.requests.length);
  assert.equal(verifyProgressWrite(document(payload.text,payload.link),row),true);
  assert.equal(planProgressWrite(document(payload.text,payload.link),row).requests.length,0);
  const done=progressPayload({parts:[{part_key:'freestyle'}],links:[],requiredPracticeCount:0,receiptId:'00000000-0000-4000-8000-000000000001',assignmentCode:'67-speaking-fixture',documentId:docId,independent:true});
  assert.ok(planProgressWrite(document(payload.text,payload.link),{...row,payload:done,last_text:payload.text,last_link:payload.link}).requests.length);
  assert.throws(()=>planProgressWrite(document('Teacher manual note'),row),/DOC_MANUAL_CONFLICT/);
});
test('lost acknowledgement can recover the attempted output when newer progress arrives',()=>{
  const newer={...row,payload:{...payload,text:payload.text.replace('1/3','2/3')},attempt_text:payload.text,attempt_link:payload.link};
  assert.ok(planProgressWrite(document(payload.text,payload.link),newer).requests.length);
});
test('wrong document or a modified link cannot count as synchronized',()=>{
  assert.equal(verifyProgressWrite(document(payload.text,'https://example.invalid'),row),false);
  assert.throws(()=>planProgressWrite({...document(),documentId:'another-doc'},row),/DOC_IDENTITY_MISMATCH/);
});

test('a matching read-only Doc reports unavailable writes without weakening the identity guard',()=>{
  for(const revisionId of [undefined,null,'']){
    assert.throws(()=>planProgressWrite({...document(),revisionId},row),/^Error: DOC_WRITE_UNAVAILABLE$/);
    assert.throws(()=>planProgressWrite({...document(),documentId:'another-doc',revisionId},row),/^Error: DOC_IDENTITY_MISMATCH$/);
  }
});

test('first synchronization can adopt an approved exact legacy status while keeping ordinary manual edits protected',()=>{
  for(const text of ['xong','đã hoàn thành đủ']){
    const approved={...row,last_text:text,last_link:'',applied_sequence:0};
    assert.ok(planProgressWrite(document(text),approved).requests.length);
    assert.throws(()=>planProgressWrite(document(text),row),/DOC_MANUAL_CONFLICT/);
    assert.throws(()=>planProgressWrite(document(text+' mới'),approved),/DOC_MANUAL_CONFLICT/);
    assert.throws(()=>planProgressWrite(document(text),{...approved,applied_sequence:1}),/DOC_MANUAL_CONFLICT/);
  }
});

test('adopting a legacy share URL requires its exact link and excludes already submitted work',()=>{
  const text='https://chatgpt.com/share/10000000-0000-4000-8000-000000000001';
  const approved={...row,last_text:text,last_link:text,applied_sequence:0};
  assert.ok(planProgressWrite(document(text,text),approved).requests.length);
  assert.throws(()=>planProgressWrite(document(text,'https://example.invalid'),approved),/DOC_MANUAL_CONFLICT/);
  assert.throws(()=>planProgressWrite(document(text,text),{...approved,payload:{...payload,receiptId:'10000000-0000-4000-8000-000000000002'}}),/DOC_MANUAL_CONFLICT/);
});

test('Docs distinguish an exhausted technical check, active retry, and a completed content check',()=>{
  const review={kind:'practice',slot:1,status:'pending',check_job_status:'review',check_job_attempts:5};
  const render=link=>progressPayload({parts:[{part_key:'freestyle'}],links:[link],requiredPracticeCount:1,assignmentCode:'67-speaking-fixture',documentId:docId});
  assert.match(render(review).text,/Bổ trợ 1: cần kiểm tra lại/);
  assert.match(render({...review,check_job_status:'failed',check_job_attempts:4}).text,/Bổ trợ 1: đang kiểm tra/);
  assert.match(render({...review,status:'rejected',check_job_status:'done'}).text,/Bổ trợ 1: chưa được công nhận/);
  assert.match(render({...review,status:'accepted'}).text,/Bổ trợ 1: đã xác nhận/);
  assert.match(render({...review,status:'rejected',check_job_status:'done',check_code:'CHECK_SERVICE_UNAVAILABLE'}).text,/Bổ trợ 1: cần kiểm tra lại/);
});

test('two existing one-line receipts verify on their own cards without a Docs write',()=>{
  const finalText='Đã nộp bài thành công - giảng viên nhấn vào link này để xem chi tiết.';
  const codes=['67-speaking-fixture','67-speaking-other'];
  const records=codes.map((assignmentCode,index)=>({...row,assignment_code:assignmentCode,payload:progressPayload({
    parts:[{part_key:'freestyle'}],links:[],requiredPracticeCount:0,
    receiptId:`00000000-0000-4000-8000-00000000000${index+1}`,
    assignmentCode,documentId:docId,independent:true
  })}));
  const cards=records.map((record,index)=>{
    const [marker,status]=document(finalText,record.payload.link).tabs[0].documentTab.body.content;
    marker.paragraph.elements[0].textRun.content=record.assignment_code+'\n';
    const note={paragraph:{elements:[{textRun:{content:'Ghi chú của học viên '+(index+1)+'\n',
      textStyle:{link:{url:'https://example.invalid/manual'}}}}]}};
    return {table:{tableRows:[{tableCells:[{content:[marker,status,note]}]}]}};
  });
  const doc=document();
  doc.tabs[0].documentTab.body.content=cards;
  delete doc.revisionId;
  const before=structuredClone(doc);
  for(const record of records) {
    const plan=planProgressWrite(doc,record);
    assert.equal(plan.status,'already_current');
    assert.deepEqual(plan.requests,[]);
    assert.equal(verifyProgressWrite(doc,record),true);
  }
  assert.deepEqual(doc,before);
  const wrong=structuredClone(doc);
  wrong.revisionId='revision-2';
  wrong.tabs[0].documentTab.body.content[0].table.tableRows[0].tableCells[0].content[1]
    .table.tableRows[1].tableCells[0].content[0].paragraph.elements[0].textRun.textStyle.link.url=records[1].payload.link;
  assert.throws(()=>planProgressWrite(wrong,records[0]),/DOC_MANUAL_CONFLICT/);
  assert.equal(verifyProgressWrite(wrong,records[0]),false);
  assert.equal(verifyProgressWrite(wrong,records[1]),true);
});
