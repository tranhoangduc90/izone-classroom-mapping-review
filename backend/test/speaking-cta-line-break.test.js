import assert from 'node:assert/strict';
import test from 'node:test';
import { planSpeakingCopyCta, speakingCopyUrl, verifySpeakingCopyCta } from '../src/speaking-classroom-copies.js';
import { classroomSpeakingCard, createIndependentDocuments, validateIndependentDocument } from '../src/speaking-independent-documents.js';
import { createIndependentSpeaking } from '../src/speaking-independent.js';
import { createIndependentApp } from '../src/speaking-independent-server.js';
import request from 'supertest';

const input = { documentId: 'fixture-speaking-lesson9', classCode: 'IC2340', assignmentCode: '67-speaking-freestyle_on_tap' };
const url = speakingCopyUrl(input);
const firstLine = 'NHẤN VÀO';
const secondLine = 'ĐÂY ĐỂ LUYỆN TẬP SPEAKING';
const style = href => ({
  ...(href ? { link: { url: href } } : {}),
  foregroundColor: { color: { rgbColor: { red: 1, green: 1, blue: 1 } } },
});
const run = (content, startIndex, href) => ({
  startIndex, endIndex: startIndex + content.length, textRun: { content, textStyle: style(href) },
});
const paragraph = (...elements) => ({ paragraph: { elements } });

function docsFixture({ code = input.assignmentCode, firstUrl = url, secondUrl = firstUrl } = {}) {
  return { documentId: input.documentId, revisionId: 'fixture-revision', tabs: [{
    tabProperties: { tabId: 't.0' },
    documentTab: { body: { content: [
      paragraph(run('SPEAKING - Homework Lesson 9\n' + code + '\n', 1)),
      { table: { tableRows: [{ tableCells: [{ content: [
        paragraph(run(firstLine, 110, firstUrl), run('\n', 110 + firstLine.length)),
        paragraph(run(secondLine, 111 + firstLine.length, secondUrl), run('\n', 111 + firstLine.length + secondLine.length)),
      ] }] }] } },
      paragraph(run('TÌNH TRẠNG NỘP BÀI SPEAKING\n', 180)),
    ] } },
  }] };
}

test('hai đoạn do Enter, cùng hyperlink, được mở và được xác nhận đã gắn nút', () => {
  const document = docsFixture();
  assert.equal(validateIndependentDocument(document, input).tabId, 't.0');
  assert.equal(verifySpeakingCopyCta({ ...input, document }), true);
  assert.deepEqual(planSpeakingCopyCta({ ...input, document }).requests, []);
});

test('gắn nút qua hai đoạn chỉ cập nhật hai mảnh chữ và kiểm lại được', () => {
  const document = docsFixture({ firstUrl: '' });
  const plan = planSpeakingCopyCta({ ...input, document });
  assert.equal(plan.status, 'write');
  const fragments = document.tabs[0].documentTab.body.content[1].table.tableRows[0].tableCells[0].content;
  assert.deepEqual(plan.requests.map(item => item.updateTextStyle.range), fragments.map(fragment => {
    const { startIndex, endIndex } = fragment.paragraph.elements[0];
    return { startIndex, endIndex, tabId: 't.0' };
  }));
  for (const [index, fragment] of fragments.entries()) {
    Object.assign(fragment.paragraph.elements[0].textRun.textStyle, plan.requests[index].updateTextStyle.textStyle);
  }
  assert.equal(verifySpeakingCopyCta({ ...input, document }), true);
  assert.equal(planSpeakingCopyCta({ ...input, document }).status, 'already_current');
});

function httpFixture(document) {
  const accessSecret = 'speaking-fixture-secret-at-least-32-characters';
  const binding = { class_code: input.classCode, assignment_code: input.assignmentCode };
  const studentRef = '11111111-1111-4111-8111-111111111111';
  const unit = { course_id: 'fixture-course', class_code: input.classCode,
    student_ref: studentRef, student_name: 'Fixture Student' };
  const pool = {
    async query(sql) {
      if (sql.includes('JOIN speaking_independent.source_assignment')) return { rows: [binding] };
      assert.match(sql, /status='pending'/);
      return { rows: [] };
    },
    async connect() {
      return { async query(sql,params) {
        if(sql.includes('JOIN speaking_independent.source_assignment a USING')){
          assert.deepEqual(params,[input.documentId,input.assignmentCode]);
          return {rows:[{student_ref:studentRef,conflict:false}]};
        }
        if (/^(BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory_xact_lock)/.test(sql)) return { rows: [] };
        assert.match(sql, /FROM speaking_independent\.document_binding/);
        return { rows: [unit] };
      }, release() {} };
    },
  };
  const source = { async context() { return { template: { assignmentCode: input.assignmentCode } }; } };
  const documents = createIndependentDocuments({ pool, source, accessSecret,
    gateway: { async get() { return document; } } });
  const service = createIndependentSpeaking({ pool, source, documents, accessSecret });
  return { documents, api: request(createIndependentApp({ service })), studentRef };
}

test('cùng bản Docs tách hai đoạn qua đường lập kế hoạch CTA và mở bài thật của API', async () => {
  const document = docsFixture();
  const { documents, api, studentRef } = httpFixture(document);
  for (const path of ['open', 'roster']) {
    const response = await api.post('/api/speaking-homework-independent/assignment/' + path).send(input);
    assert.equal(response.status, 200);
    assert.equal(response.body.assignment.selectedStudentRef, studentRef);
    assert.equal(response.body.assignment.classCode, input.classCode);
  }
  const plan = await documents.plan({ documentId: input.documentId, document });
  assert.equal(plan.status, 'already_current');
  assert.deepEqual(plan.requests, []);
});

test('mở bài qua HTTP và lập kế hoạch CTA từ chối Docs có mã sai dù nút đúng', async () => {
  const document = docsFixture({ code: input.assignmentCode + '-clone' });
  const { documents, api } = httpFixture(document);
  for (const path of ['open', 'roster']) {
    const response = await api.post('/api/speaking-homework-independent/assignment/' + path).send(input);
    assert.equal(response.status, 409);
    assert.equal(response.body.error, 'DOCUMENT_CONTENT_INVALID');
  }
  await assert.rejects(documents.plan({ documentId: input.documentId, document }), { code: 'DOCUMENT_CONTENT_INVALID' });
  await assert.rejects(documents.verify({ documentId: input.documentId, document }), { code: 'DOCUMENT_CONTENT_INVALID' });
});

test('tab và khoảng trắng Unicode được chấp nhận, vị trí ghi vẫn theo chữ gốc', () => {
  const document = docsFixture({ firstUrl: '' });
  const cell = document.tabs[0].documentTab.body.content[1].table.tableRows[0].tableCells[0];
  const label = ('NHẤN\u00a0VÀO\t  ĐÂY ĐỂ LUYỆN TẬP SPEAKING').normalize('NFD');
  const prefix = 'Ghi chú: ';
  cell.content = [paragraph(run(prefix + label + '\n', 110))];
  assert.equal(validateIndependentDocument(document, input).tabId, 't.0');
  const [{ updateTextStyle: { range } }] = planSpeakingCopyCta({ ...input, document }).requests;
  assert.deepEqual(range, { startIndex: 110 + prefix.length, endIndex: 110 + prefix.length + label.length, tabId: 't.0' });
});

test('hai link khác nhau, hai ô riêng, hoặc hai nút cùng nhãn đều bị chặn', () => {
  const conflictingLinks = docsFixture({ secondUrl: 'https://example.test/other-document' });
  const differentCells = docsFixture();
  const cells = differentCells.tabs[0].documentTab.body.content[1].table.tableRows[0].tableCells;
  cells.push({ content: cells[0].content.splice(1) });
  const duplicated = docsFixture();
  const content = duplicated.tabs[0].documentTab.body.content;
  content.push(paragraph(run(firstLine + ' ' + secondLine, 250, url)));
  for (const document of [conflictingLinks, differentCells, duplicated]) {
    assert.throws(() => validateIndependentDocument(document, input), { code: 'DOCUMENT_CONTENT_INVALID' });
    assert.throws(() => planSpeakingCopyCta({ ...input, document }), /DOC_CTA_AMBIGUOUS/);
    assert.equal(verifySpeakingCopyCta({ ...input, document }), false);
  }
});

test('Cùng mã Speaking tìm đúng thẻ đã đổi chữ trong Docs có nút Speaking khác',()=>{
  const document=docsFixture();
  const {content}=document.tabs[0].documentTab.body;
  content[0]=paragraph(run('SPEAKING - Homework Lesson 9\n',1));
  content[1]=paragraph(run('NHẤN VÀO ĐÂY ĐỂ LUYỆN TẬP SPEAKING\n',48));
  const caption='Mở bài Speaking này';
  const label=paragraph(run(caption+'\n',110));
  label.paragraph.paragraphStyle={alignment:'CENTER'};
  const textStyle=label.paragraph.elements[0].textRun.textStyle;
  textStyle.bold=true;
  content.splice(2,0,{table:{tableRows:[{tableCells:[{content:[label]}]}]}},
    paragraph(run(input.assignmentCode+'\n',148)));
  assert.equal(classroomSpeakingCard(document,input).fragments[0].startIndex,110);
  const plan=planSpeakingCopyCta({...input,document});
  assert.deepEqual(plan.requests.map(r=>r.updateTextStyle.range),[{startIndex:110,endIndex:110+caption.length,tabId:'t.0'}]);
  textStyle.link={url};
  assert.equal(verifySpeakingCopyCta({...input,document}),true);
  assert.deepEqual(planSpeakingCopyCta({...input,document}).requests,[]);
});
