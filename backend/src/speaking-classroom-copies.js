import { withTransaction } from './db.js';
import { SpeakingHomeworkError } from './speaking-homework.js';

const CTA_TEXT = 'NHẤN VÀO ĐÂY ĐỂ LUYỆN TẬP SPEAKING';
const PAGE_ORIGIN = 'https://tranhoangduc90.github.io';
const PAGE_PATH = '/izone-ai-team-pages/speaking-homework/lesson-3.html';
const LESSON_4_CODE = '67-speaking-diem_giua';

const CTA_PATTERN = new RegExp(CTA_TEXT.replaceAll(' ', '\\s+'), 'gu');
const graphemes = new Intl.Segmenter('vi', { granularity: 'grapheme' });

// Translate normalized match offsets back to the original UTF-16 indices used by Docs.
function ctaMatches(text) {
  const normalized = text.normalize('NFKC');
  const matches = [...normalized.matchAll(CTA_PATTERN)];
  if (normalized === text || !matches.length) {
    return matches.map(match => [match.index, match.index + match[0].length]);
  }
  const original = [];
  for (const { segment, index } of graphemes.segment(text)) {
    for (let offset = 0; offset < segment.normalize('NFKC').length; offset++) {
      original.push([index, index + segment.length]);
    }
  }
  return matches.map(match => [
    original[match.index][0], original[match.index + match[0].length - 1][1],
  ]);
}

function shapedSpeakingButton(content, assignmentCode, tabId, candidates) {
  let previous;
  for (const item of content || []) {
    const text = (item.paragraph?.elements || []).map(run=>run.textRun?.content || '').join('').trim();
    const rows = item.table?.tableRows || [];
    if (text === assignmentCode) {
      const rows = previous?.table?.tableRows || [];
      const inside = rows.length === 1 && rows[0].tableCells?.length === 1 ?
        (rows[0].tableCells[0].content || []) : [];
      const nodes = inside.filter(node=>node.table || node.paragraph?.elements?.some(run=>run.textRun?.content.trim()));
      const button = previous?.paragraph || (nodes.length === 1 ? nodes[0].paragraph : null);
      if (button?.paragraphStyle?.alignment === 'CENTER' && button.elements?.every(run=>run.textRun)) {
        const spans = button.elements.flatMap(run=>{
          const value=run.textRun.content.trim();
          return value ? [{run,value}] : [];
        });
        if (spans.length && spans.every(({run})=>run.textRun.textStyle?.bold === true &&
            hasWhiteCtaStyle(run.textRun.textStyle) && Number.isSafeInteger(run.startIndex))) {
          const fragments = spans.map(({run,value})=>{
            const startIndex = run.startIndex + run.textRun.content.indexOf(value);
            return {startIndex,endIndex:startIndex+value.length,style:run.textRun.textStyle,
              url:run.textRun.textStyle?.link?.url || ''};
          });
          candidates.push({tabId,fragments});
        }
      }
    }
    for (const row of rows)for (const cell of row.tableCells || [])shapedSpeakingButton(cell.content,assignmentCode,tabId,candidates);
    if (text || item.table || !item.paragraph?.elements?.every(run=>run.textRun))previous=item;
  }
}

// A CTA can cross adjacent paragraphs, but stays inside one body or table cell.
export function findSpeakingCta(document, region, assignmentCode) {
  const matches = [];
  const shaped = [];
  function inspect(content, tabId) {
    if(assignmentCode)shapedSpeakingButton(content,assignmentCode,tabId,shaped);
    walk(content,tabId);
  }
  function walk(content, tabId) {
    let text = '';
    let runs = [];
    function flush() {
      for (const [from, to] of ctaMatches(text)) {
        const fragments = [];
        for (const run of runs) {
          const left = Math.max(0, from - run.offset);
          const right = Math.min(run.text.length, to - run.offset);
          if (left >= right) continue;
          // Links apply to the label's text, never to a paragraph terminator.
          for (const span of run.text.slice(left, right).matchAll(/[^\r\n]+/gu)) {
            if (!span[0].trim()) continue;
            const startIndex = Number.isInteger(run.startIndex) ? run.startIndex + left + span.index : null;
            fragments.push({ startIndex, endIndex: startIndex === null ? null : startIndex + span[0].length,
              style: run.style, url: run.style?.link?.url || '' });
          }
        }
        matches.push({ tabId, fragments });
      }
      text = '';
      runs = [];
    }
    for (const element of content || []) {
      if (element.paragraph) {
        for (const part of element.paragraph.elements || []) {
          if (!part.textRun) {
            flush();
            continue;
          }
          const value = part.textRun.content || '';
          runs.push({ offset: text.length, text: value, startIndex: part.startIndex, style: part.textRun.textStyle });
          text += value;
        }
        text += '\n';
        continue;
      }
      flush();
      for (const row of element.table?.tableRows || []) {
        for (const cell of row.tableCells || []) walk(cell.content, tabId);
      }
    }
    flush();
  }
  if (region) inspect([{table:region.table}],region.tabId);
  else {
    const tabs=list=>(list||[]).flatMap(tab=>[tab,...tabs(tab.childTabs)]);
    for (const tab of tabs(document.tabs))inspect(tab.documentTab?.body?.content,tab.tabProperties?.tabId);
  }
  const targets = shaped.length ? shaped : matches;
  if (targets.length !== 1 || !targets[0].tabId) return null;
  const match = targets[0];
  const urls = new Set(match.fragments.map(fragment => fragment.url).filter(Boolean));
  return urls.size <= 1 ? match : null;
}

function hasWhiteCtaStyle(style) {
  const color = style?.foregroundColor?.color?.rgbColor;
  return color?.red === 1 && color?.green === 1 && color?.blue === 1
    && style?.underline !== true;
}

export function speakingCopyUrl({ documentId, classCode, assignmentCode }) {
  // Mã bài quyết định trang; giữ Doc ID và lớp để mở đúng bản homework riêng.
  const page = assignmentCode === '67-speaking-ta_nguoi' || assignmentCode === '67-speaking-ta_nguoi-clone'
    ? '/izone-ai-team-pages/speaking-homework/lesson-15.html'
    : assignmentCode === '67-speaking-ta_vat_mieu_ta_chuc_nang_what_if' || assignmentCode === '67-speaking-ta_vat_mieu_ta_chuc_nang_what_if-clone'
    ? '/izone-ai-team-pages/speaking-homework/lesson-14.html'
    : assignmentCode === '67-speaking-ta_vat_gioi_thieu_mieu_ta' || assignmentCode === '67-speaking-ta_vat_gioi_thieu_mieu_ta-clone'
    ? '/izone-ai-team-pages/speaking-homework/lesson-13.html'
    : assignmentCode === '67-speaking-ke_chuyen_ket_cuc_y_nghia'
    ? '/izone-ai-team-pages/speaking-homework/lesson-12.html'
    : assignmentCode === '67-speaking-ke_chuyen_dien_bien_chi_tiet'
    ? '/izone-ai-team-pages/speaking-homework/lesson-11.html'
    : assignmentCode === '67-speaking-ke_chuyen_boi_canh_truoc_trong_sau'
    ? '/izone-ai-team-pages/speaking-homework/lesson-10.html'
    : assignmentCode === '67-speaking-freestyle_on_tap' || assignmentCode === '67-speaking-freestyle_on_tap-clone'
    ? '/izone-ai-team-pages/speaking-homework/lesson-9.html'
    : assignmentCode === '67-speaking-so_sanh' || assignmentCode === '67-speaking-so_sanh-clone'
    ? '/izone-ai-team-pages/speaking-homework/lesson-8.html'
    : assignmentCode === '67-speaking-cach_lam_mot_viec' || assignmentCode === '67-speaking-cach_lam_mot_viec-clone'
    ? '/izone-ai-team-pages/speaking-homework/lesson-7.html'
    : assignmentCode === '67-speaking-ly_do_hanh_vi' || assignmentCode === '67-speaking-ly_do_hanh_vi-clone'
    ? '/izone-ai-team-pages/speaking-homework/lesson-6.html'
    : assignmentCode === '67-speaking-on_tap_lam_ro_diem_giua' || assignmentCode === '67-speaking-on_tap_lam_ro_diem_giua-clone'
    ? '/izone-ai-team-pages/speaking-homework/lesson-5.html'
    : assignmentCode === LESSON_4_CODE
    ? '/izone-ai-team-pages/speaking-homework/lesson-4.html'
    : assignmentCode === '67-speaking-paraphrase'
      ? '/izone-ai-team-pages/speaking-homework/' : PAGE_PATH;
  const url = new URL(page, PAGE_ORIGIN);
  url.searchParams.set('documentId', documentId);
  url.searchParams.set('class', classCode);
  url.searchParams.set('assignmentCode', assignmentCode);
  return url.href;
}

// Đầu vào: JSON của đúng bản sao Google Docs và thông tin bài Classroom đã ghép.
// Việc chính: tìm duy nhất CTA, sửa hyperlink bằng revision để không đè chỉnh sửa mới.
// Kết quả: kế hoạch ghi hoặc no-op; thiếu CTA/trùng CTA sẽ báo lỗi trong execution.
export function planSpeakingCopyCta({ document, documentId, classCode, assignmentCode }) {
  if (document.documentId !== documentId || !document.revisionId) throw new Error('DOC_IDENTITY_MISMATCH');
  const url = speakingCopyUrl({ documentId, classCode, assignmentCode });
  const match = findSpeakingCta(document,undefined,assignmentCode);
  if (!match || match.fragments.some(fragment => fragment.startIndex === null)) {
    throw new Error('DOC_CTA_AMBIGUOUS');
  }
  if (ctaIsCurrent(match, url)) return { status: 'already_current', url,
    revisionId: document.revisionId, requests: [] };
  const requests = match.fragments.map(({ startIndex, endIndex }) => ({ updateTextStyle: {
    range: { startIndex, endIndex, tabId: match.tabId },
    textStyle: { link: { url }, underline: false, foregroundColor: {
      color: { rgbColor: { red: 1, green: 1, blue: 1 } }
    } }, fields: 'link,foregroundColor,underline'
  } }));
  return { status: 'write', url, revisionId: document.revisionId, requests };
}

function ctaIsCurrent(match, url) {
  return Boolean(match && match.fragments.every(fragment => fragment.url === url && hasWhiteCtaStyle(fragment.style)));
}

export function verifySpeakingCopyCta({ document, documentId, classCode, assignmentCode }) {
  if (document.documentId !== documentId) return false;
  return ctaIsCurrent(findSpeakingCta(document,undefined,assignmentCode), speakingCopyUrl({ documentId, classCode, assignmentCode }));
}

export function createSpeakingClassroomCopies({ pool }) {
  async function assignment(client, courseId, courseWorkId) {
    const result = await client.query(`SELECT a.id, a.assignment_code,
      c.erp_class_name_snapshot AS class_code, a.class_id
      FROM speaking_homework.assignment a
      JOIN mapping.classroom_course_mapping c ON c.erp_course_class_id = a.class_id
      WHERE a.course_id = $1 AND a.course_work_id = $2
        AND a.status IN ('draft', 'open') AND c.status = 'approved'`,
    [courseId, courseWorkId]);
    if (result.rows.length !== 1) throw new SpeakingHomeworkError('ASSIGNMENT_NOT_FOUND',
      'Không tìm thấy bài Classroom đã duyệt.', 404);
    return result.rows[0];
  }

  // Đầu vào: snapshot đầy đủ của đúng bài Classroom, kèm ID bản sao từ attachment.
  // Việc chính: đối chiếu userId với mapping được duyệt rồi ghép một file cho một học viên.
  // Kết quả: danh sách file còn cần cập nhật CTA; mọi xung đột danh tính đều rollback.
  async function sync({ courseId, courseWorkId, submissions }) {
    return withTransaction(pool, async client => {
      const a = await assignment(client, courseId, courseWorkId);
      const pending = [];
      let bound = 0;
      let skippedExcluded = 0;
      for (const item of submissions) {
        if (!item.documentId) continue;
        const mapped = await client.query(`SELECT m.public_id AS student_ref,
          e.erp_student_contact_id AS member_id,
          EXISTS (
            SELECT 1 FROM mapping.homework67_eligible_member h
            WHERE h.erp_course_class_id = m.erp_course_class_id
              AND h.erp_student_contact_id = m.erp_student_contact_id
          ) AS homework_eligible
          FROM mapping.student_mapping_review m
          LEFT JOIN mapping.erp_class_membership_snapshot e
            ON e.erp_course_class_id = m.erp_course_class_id
            AND e.erp_student_contact_id = m.erp_student_contact_id
          WHERE m.erp_course_class_id = $1 AND m.classroom_user_id = $2
            AND m.status = 'approved'`,
        [a.class_id, item.userId]);
        if (mapped.rows.length !== 1 || mapped.rows[0].member_id == null) throw new SpeakingHomeworkError('STUDENT_MAPPING_INVALID',
          'Học viên Classroom chưa ghép duy nhất với lớp.', 409);
        // Chỉ gắn CTA khi nguồn Homework xác nhận đúng người còn quyền.
        const member = mapped.rows[0];
        if (!member.homework_eligible) {
          skippedExcluded++;
          continue;
        }
        const studentRef = mapped.rows[0].student_ref;
        const inserted = await client.query(`INSERT INTO speaking_homework.assignment_document
          (assignment_id, document_id, student_ref, classroom_submission_id)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (document_id) DO UPDATE SET document_id = EXCLUDED.document_id
          WHERE speaking_homework.assignment_document.assignment_id = EXCLUDED.assignment_id
            AND speaking_homework.assignment_document.student_ref = EXCLUDED.student_ref
            AND speaking_homework.assignment_document.classroom_submission_id = EXCLUDED.classroom_submission_id
          RETURNING cta_verified_at`,
        [a.id, item.documentId, studentRef, item.id]);
        if (inserted.rows.length !== 1) throw new SpeakingHomeworkError('DOCUMENT_BINDING_CONFLICT',
          'Bản sao Google Docs đã được ghép với bài hoặc học viên khác.', 409);
        bound++;
        if (!inserted.rows[0].cta_verified_at) pending.push({ documentId: item.documentId,
          classroomSubmissionId: item.id, classCode: a.class_code,
          assignmentCode: a.assignment_code });
      }
      return { pending, bound, skippedExcluded };
    });
  }

  async function plan({ documentId, document }) {
    const result = await pool.query(`SELECT d.document_id, d.classroom_submission_id,
      a.assignment_code, c.erp_class_name_snapshot AS class_code
      FROM speaking_homework.assignment_document d
      JOIN speaking_homework.assignment a ON a.id = d.assignment_id
      JOIN mapping.classroom_course_mapping c ON c.erp_course_class_id = a.class_id
      WHERE d.document_id = $1 AND d.student_ref IS NOT NULL
        AND d.classroom_submission_id IS NOT NULL
        AND a.status IN ('draft', 'open') AND c.status = 'approved'`, [documentId]);
    if (result.rows.length !== 1) throw new SpeakingHomeworkError('DOCUMENT_NOT_BOUND',
      'File chưa được đối chiếu với Classroom.', 404);
    const plan = planSpeakingCopyCta({ document, documentId,
      classCode: result.rows[0].class_code,
      assignmentCode: result.rows[0].assignment_code });
    return { ...plan, documentId };
  }

  async function verify({ documentId, document }) {
    return withTransaction(pool, async client => {
      const result = await client.query(`SELECT d.id, d.cta_verified_at,
        a.assignment_code, c.erp_class_name_snapshot AS class_code
        FROM speaking_homework.assignment_document d
        JOIN speaking_homework.assignment a ON a.id = d.assignment_id
        JOIN mapping.classroom_course_mapping c ON c.erp_course_class_id = a.class_id
        WHERE d.document_id = $1 AND d.student_ref IS NOT NULL
          AND d.classroom_submission_id IS NOT NULL
          AND a.status IN ('draft', 'open') AND c.status = 'approved'
        FOR UPDATE OF d`, [documentId]);
      if (result.rows.length !== 1) throw new SpeakingHomeworkError('DOCUMENT_NOT_BOUND',
        'File chưa được đối chiếu với Classroom.', 404);
      const row = result.rows[0];
      if (!verifySpeakingCopyCta({ document, documentId,
        classCode: row.class_code, assignmentCode: row.assignment_code })) {
        throw new SpeakingHomeworkError('DOC_CTA_NOT_VERIFIED',
          'Link trong file Homework chưa trỏ đúng bản sao.', 409);
      }
      if (!row.cta_verified_at) await client.query(`UPDATE speaking_homework.assignment_document
        SET cta_verified_at = now() WHERE id = $1`, [row.id]);
      return { documentId, verified: true, alreadyVerified: Boolean(row.cta_verified_at) };
    });
  }
  return { sync, plan, verify };
}
