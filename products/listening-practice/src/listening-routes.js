import {take,lessonOf,subset} from './support-scope.js';
import { authoredLesson, registerAuthoredLesson } from './authored-content.js';
import { fail } from './domain.js';
import { lessonFor } from './lessons.js';

export const FULL = '67-practice-listening_c21_t1_full_test';
export const VERSION = 'c21-t1-full-listening-20261028-v1';
export const SHORT = FULL + '_p34_v1';
export const AUDIO = '182d415359c2d0ca67ba8d694d75c2d2f10270f1439a733d6c41258ea5159999';
const sourceHash = '07ae42b9617bf4e2885f54fddd2b681b890e83db46a909d958b2f349c6069476';
const shortTitle = 'Cambridge 21 · Test 1 · Listening Part 3 và Part 4';
const full = authoredLesson(FULL);

// Chỉ dùng mã con để cố định đồng hồ và tập câu của lượt. Không đăng thêm bài vào lớp.
function shortMetadata() {
  const [p3,p4] = full.parts.slice(-2);
  if (p3.start !== 21 || p3.startMs !== 764970 || p4.start !== 31 || p4.startMs !== 1149205 ||
      p4.endMs !== 1615060 || full.reviewMs !== 120000) throw new Error('Listening Part 3–4 source changed');
  return registerAuthoredLesson({
    ...full, code:SHORT, title:shortTitle, sourceLabel:shortTitle,
    variant:'parts34', readAheadMs:30000, audioMs:880090, totalMs:1000090,
    parts:[{...p3,startMs:0,endMs:414235},{...p4,startMs:414235,endMs:880090}],
    groups:full.groups.filter(g=>g.start>=21), paragraphs:['P3','P4'],
    preparationGroups:[
      full.preparationGroups[2],
      {label:'Matching', preparationSteps:[...full.preparationGroups[3].preparationSteps.slice(0,2),
        'Ghép từng mục với một phương án trong danh sách A–H.']},
      {label:'Note completion',preparationSteps:['Mỗi chỗ trống chỉ điền một từ.',
        'Đọc các đề mục và dự đoán loại từ còn thiếu.', 'Kiểm tra chính tả và dạng số ít, số nhiều.']}
    ]
  });
}
const short = full && shortMetadata();
export const targeted = b => b.code === FULL && b.version === VERSION;
export function lessonForAttempt(b, a) {
  return lessonOf(a) || (a?.code === SHORT ? {...structuredClone(short), code:FULL} : lessonFor(b.code));
}
export function scopedDefinition(definition, a) {
  if (a?.code !== SHORT) return subset(definition,a);
  if (!short || definition.audio?.sha256 !== sourceHash) fail('CONTENT_MISMATCH','Chưa xác minh được phiên bản bài nghe.',503);
  const groups=definition.groups.filter(g=>g.start>=21 && g.end<=40);
  if (groups.length!==4 || groups.some((g,i)=>g.id!==short.groups[i].id)) fail('CONTENT_MISMATCH','Đề bài chưa khớp phiên bản.',503);
  return {authored:true, lesson:lessonForAttempt({},a), groups, mcq:[], audio:{durationMs:short.audioMs,sha256:AUDIO}};
}
export function materialFor(b,a) {
  if (a?.code !== SHORT) return take(b,a);
  if (!targeted(b)) fail('CONTENT_MISMATCH','Phiên bản đã cấp chưa sẵn sàng.',503);
  const select = (values,ids)=>Object.fromEntries(ids.map(id=>[id,values[id]]));
  return {...b,definition:scopedDefinition(b.definition,a),answer_key:select(b.answer_key,short.questionIds),
    explanations:{entries:select(b.explanations.entries,short.questionIds),passage:select(b.explanations.passage,short.paragraphs)}};
}
export function resultFields(b,a) {
  const {definition,answer_key:key,explanations} = materialFor(b,a);
  return {lesson:lessonForAttempt(b,a),key,explanations,definition,contentVersion:b.version};
}
export function freezeRoute(a,b) {
  if (!targeted(b)&&!lessonOf(a)) return;
  const l=lessonForAttempt(b,a);
  a.route={version:b.version,clock:'audio-v1',variant:l.variant || 'full',audioSha256:scopedDefinition(b.definition,a).audio.sha256,
    questionCount:l.questionIds.length, audioMs:l.audioMs,reviewMs:l.reviewMs,totalMs:l.totalMs,readAheadMs:l.readAheadMs||0};
}
