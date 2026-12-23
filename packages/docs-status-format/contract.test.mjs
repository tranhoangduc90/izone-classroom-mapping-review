import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDocsStatus } from './format.mjs';
import { planDocsStatus as reading } from '../../products/reading-practice/src/docs-status-format.js';
import { planDocsStatus as listening } from '../../products/listening-practice/src/docs-status-format.js';

const label = 'nhấn vào đây';
const link = 'https://example.invalid/lesson';
const text = 'Đã hoàn thành. Kết quả: 13/20. Giảng viên ' + label;
const display = text.replace(' Kết quả:', '\nKết quả:').replace(' Giảng viên', '\nGiảng viên');
function input(existing = '', patch = {}) {
  return {revisionId:'rev', tabId:'tab', existing, text, link,
    runs:[{start:17,end:18+existing.length,text:existing+'\n',style:{bold:true,link:{url:link}}}],
    fail: code => {throw Error(code)}, ...patch};
}

for (const mode of [false,true]) {
  const rendered = mode ? text : display;
  test('unchanged revision, tab, text and link, singleLine='+mode, () => {
    const plan = formatDocsStatus(input(),mode);
    assert.equal(plan.revisionId,'rev');
    assert.equal(plan.verified,false);
    assert.deepEqual(plan.requests[0],{insertText:{location:{index:17,tabId:'tab'},text:rendered}});
    const last=plan.requests.at(-1).updateTextStyle;
    assert.deepEqual(last.range,{startIndex:17+rendered.indexOf(label),endIndex:17+rendered.length,tabId:'tab'});
    assert.equal(last.textStyle.link.url,link);
    assert.deepEqual(formatDocsStatus(input(rendered),mode),{revisionId:'rev',verified:true,requests:[]});
  });
  for (const [name, adapter] of Object.entries({reading, listening})) test(name + ' adapter forwards display mode, including retry', t => {
    const key='IZONE_DOC_STATUS_SINGLE_LINE';
    const before=process.env[key];
    t.after(()=>{if(before===undefined)delete process.env[key];else process.env[key]=before;});
    process.env[key]=mode?'1':'0';
    for(const previous of ['',text,display])assert.deepEqual(adapter(input(previous)),formatDocsStatus(input(previous),mode));
  });
}
test('keep manual content and reject ambiguous updates',()=>{
  const prefix='Bài 12 • ';
  const note='Ý kiến riêng 📖';
  assert.throws(()=>formatDocsStatus(input(note),false),/DOC_MANUAL_CONFLICT/);
  assert.throws(()=>formatDocsStatus(input(note,{previous:text,prefix,requirePrevious:true}),false),/DOC_MANUAL_CONFLICT/);
  assert.throws(()=>formatDocsStatus(input(prefix+text+'\n'+prefix+text,{prefix}),false),/DOC_STATUS_AMBIGUOUS/);
  for(const bad of ['\n','\r','\r\n'])assert.throws(()=>formatDocsStatus(input('',{text:text+bad}),false),/DOC_STATUS_INVALID/);
  const plan=formatDocsStatus(input(note,{prefix}),false);
  assert.deepEqual(plan.requests[0].insertText,{location:{index:17+note.length,tabId:'tab'},text:'\n'+prefix+display});
});
