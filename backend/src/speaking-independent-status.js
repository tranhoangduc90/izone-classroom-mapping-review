const STATUS_HEADING = 'TÌNH TRẠNG NỘP BÀI SPEAKING';
const STATUS_TEXT = 'Đã nộp bài thành công - giảng viên nhấn vào link này để xem chi tiết.';
const LINK_TEXT = 'link này';

function cellRuns(cell) {
  return (cell?.content || []).flatMap(item => item.paragraph?.elements || [])
    .filter(item => item.textRun).map(item => ({
      text: item.textRun.content || '', start: item.startIndex,
      end: item.endIndex, link: item.textRun.textStyle?.link?.url || ''
    }));
}
function cellText(cell) { return cellRuns(cell).map(run => run.text).join('').trim(); }
export function speakingStatusScope(document, tabId, assignmentCode, {requireCode=false}={}) {
  const flatten=list=>(list||[]).flatMap(t=>[t,...flatten(t.childTabs)]);
  const tab = flatten(document.tabs).find(item => item.tabProperties?.tabId === tabId);
  if (!tab) throw new Error('DOC_TAB_NOT_FOUND');
  const matches = [];
  function walk(content, ancestors = []) {
    for (const element of content || []) {
      if (!element.table) continue;
      const scope = [...ancestors, element.table];
      const rows = element.table.tableRows || [];
      for (let i = 0; i < rows.length - 1; i += 1) {
        const heading = rows[i].tableCells?.[0];
        if (cellText(heading) === STATUS_HEADING) {
          const target = rows[i + 1].tableCells?.[0];
          if (target) matches.push({target, scope});
        }
      }
      for (const row of rows) for (const cell of row.tableCells || []) walk(cell.content, scope);
    }
  }
  walk(tab.documentTab?.body?.content);
  const markers = new Map();
  function codes(table) {
    if (markers.has(table)) return markers.get(table);
    const result = [];
    function collect(value) {
      if (value?.paragraph) {
        const line = (value.paragraph.elements || []).map(item => item.textRun?.content || '').join('').trim();
        if (/^67-speaking-[a-z0-9_-]+$/.test(line)) result.push(line);
      } else if (value && typeof value === 'object') {
        for (const child of Object.values(value)) collect(child);
      }
    }
    collect(table);
    markers.set(table, result);
    return result;
  }
  const tabMarkers = codes(tab.documentTab?.body);
  if (matches.length === 1 && !requireCode && tabMarkers.length <= 1 &&
      (!assignmentCode || !tabMarkers.length || tabMarkers[0]===assignmentCode))
    return {cell:matches[0].target,table:matches[0].scope[0]};
  if (!/^67-speaking-[a-z0-9_-]+$/.test(assignmentCode || '') ||
    tabMarkers.filter(code => code === assignmentCode).length !== 1)
    throw new Error('DOC_STATUS_CELL_AMBIGUOUS');
  const scoped = matches.flatMap(match => {
    const table = match.scope.findLast(candidate => {
      const known = codes(candidate);
      return known.length === 1 && known[0] === assignmentCode;
    });
    return table ? [{cell:match.target,table}] : [];
  });
  if (scoped.length !== 1) throw new Error('DOC_STATUS_CELL_AMBIGUOUS');
  return scoped[0];
}

export function speakingStatusCell(document,tabId,assignmentCode) {
  return speakingStatusScope(document,tabId,assignmentCode).cell;
}

// Dữ liệu vào: Docs JSON đã đọc, đúng Doc ID, receipt và URL màn giáo viên.
// Việc chính: chỉ nhắm ô vàng dưới heading, gắn link lên đúng hai từ, khóa revision.
// Kết quả: batchUpdate có thể chạy một lần; khi đã ghi đúng thì trả no-op.
export function planSpeakingStatusWrite({ document, documentId, tabId = 't.0', assignmentCode, receiptId, teacherBaseUrl, progress }) {
  if (document.documentId !== documentId) throw new Error('DOC_IDENTITY_MISMATCH');
  if (progress) return planProgressCell(document,tabId,progress,assignmentCode);
  // A readable Doc can omit its revision when Google does not allow this caller to edit it.
  // Keep the real revision guard: Drive writer permissions alone do not prove Docs is writable.
  if (!document.revisionId) throw new Error('DOC_WRITE_UNAVAILABLE');
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(receiptId)) throw new Error('RECEIPT_ID_INVALID');
  const teacherUrl = new URL(teacherBaseUrl);
  if (teacherUrl.protocol !== 'https:' || teacherUrl.origin !== 'https://tranhoangduc90.github.io'
    || !teacherUrl.pathname.endsWith('/speaking-homework/teacher.html')) {
    throw new Error('TEACHER_URL_INVALID');
  }
  teacherUrl.search = '';
  teacherUrl.searchParams.set('receipt', receiptId);
  const linkUrl = teacherUrl.href;
  const cell = speakingStatusCell(document, tabId, assignmentCode);
  const existing = cellText(cell);
  if (existing === STATUS_TEXT) {
    const runs = cellRuns(cell);
    if (runs.some(run => run.text.includes(LINK_TEXT) && run.link === linkUrl)) {
      return { status: 'already_current', linkUrl, requests: [], revisionId: document.revisionId };
    }
    throw new Error('DOC_STATUS_LINK_MISMATCH');
  }
  if (existing) throw new Error('DOC_STATUS_CELL_NOT_EMPTY');
  const paragraph = cell.content?.find(item => item.paragraph);
  if (!paragraph || paragraph.startIndex == null) throw new Error('DOC_STATUS_PARAGRAPH_MISSING');
  const start = paragraph.startIndex;
  const linkStart = start + STATUS_TEXT.indexOf(LINK_TEXT);
  return {
    status: 'write', linkUrl, revisionId: document.revisionId,
    requests: [
      { insertText: { location: { index: start, tabId }, text: STATUS_TEXT } },
      { updateTextStyle: { range: { startIndex: linkStart,
        endIndex: linkStart + LINK_TEXT.length, tabId },
        textStyle: { link: { url: linkUrl }, underline: true }, fields: 'link,underline' } }
    ]
  };
}

export function verifySpeakingStatusWrite({ document, documentId, tabId = 't.0', assignmentCode, linkUrl, expectedText = STATUS_TEXT, receiptId }) {
  if (document.documentId !== documentId) return false;
  const cell = speakingStatusCell(document, tabId, assignmentCode);
  const text=cellText(cell),runs=cellRuns(cell);
  return (text === expectedText || hasLegacyReceipt(text, linkUrl, receiptId)) && linkedLabel(runs,text,linkUrl);
}

function linkedLabel(runs,text,url) {
  const label=text.includes('nhấn vào đây')?'nhấn vào đây':LINK_TEXT;
  const start=(runs[0]?.start??0)+text.indexOf(label),end=start+label.length;
  let covered=start;
  for(const run of runs.filter(r=>r.end>start&&r.start<end)){
    if(run.start>covered||run.link!==url)return false;
    covered=Math.max(covered,Math.min(run.end,end));
  }
  return covered>=end;
}

function hasLegacyReceipt(text, link, receiptId) {
  if (!receiptId || text!==STATUS_TEXT) return false;
  const url=URL.parse(link);
  const ids=url?.searchParams.getAll('receipt');
  return ids?.length===1 && ids[0]===receiptId;
}

function planProgressCell(document,tabId,progress,assignmentCode) {
  const cell=speakingStatusCell(document,tabId,assignmentCode),runs=cellRuns(cell),existing=cellText(cell);
  const url=new URL(progress.link);
  if(url.origin!=='https://tranhoangduc90.github.io'||!/^\/izone-ai-team-pages\/speaking-homework\/teacher(?:-progress)?\.html$/.test(url.pathname))throw new Error('DOC_LINK_INVALID');
  if((existing===progress.text||hasLegacyReceipt(existing,progress.link,progress.receiptId))&&linkedLabel(runs,existing,progress.link))
    return {requests:[],revisionId:document.revisionId,status:'already_current',verifiedText:existing};
  if(!document.revisionId)throw new Error('DOC_WRITE_UNAVAILABLE');
  // Bootstrap only: an operator must first record the exact old text/link in server-owned metadata.
  const legacyStatus=progress.initialStatus&&/^(?:xong|đã hoàn thành đủ|https:\/\/chatgpt\.com\/share\/[a-f0-9-]{36})$/iu.test(existing);
  const oldLinks=[...new Set(runs.map(r=>r.link).filter(Boolean))].sort();
  const approvedInitial=legacyStatus&&JSON.stringify(oldLinks)===JSON.stringify(progress.lastLink?[progress.lastLink]:[]);
  const known=existing===progress.lastText&&(!existing||linkedLabel(runs,existing,progress.lastLink)||approvedInitial);
  const attempted=existing===progress.attemptText&&linkedLabel(runs,existing,progress.attemptLink);
  if(!known&&!attempted)throw new Error('DOC_MANUAL_CONFLICT');
  const start=runs[0]?.start;
  if(!Number.isInteger(start))throw new Error('DOC_STATUS_PARAGRAPH_MISSING');
  const label='nhấn vào đây',index=progress.text.indexOf(label);
  if(index<0)throw new Error('DOC_LINK_LABEL_INVALID');
  const requests=[];
  if(existing)requests.push({deleteContentRange:{range:{startIndex:start,endIndex:start+existing.length,tabId}}});
  requests.push({insertText:{location:{index:start,tabId},text:progress.text}},
    {updateTextStyle:{range:{startIndex:start,endIndex:start+progress.text.length,tabId},textStyle:{bold:false,underline:false},fields:'link,bold,underline'}},
    {updateTextStyle:{range:{startIndex:start+index,endIndex:start+index+label.length,tabId},textStyle:{link:{url:progress.link},underline:true},fields:'link,underline'}});
  return {requests,revisionId:document.revisionId,status:'write'};
}
