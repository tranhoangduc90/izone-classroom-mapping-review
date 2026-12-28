"""Produce result.mjs for the dedicated trial origin. Never write over the existing exam."""
from pathlib import Path
from hashlib import sha256
import sys

source,dest=map(Path,sys.argv[1:])
data=source.read_bytes()
if sha256(data).hexdigest()!='586aae22962d2b8375fd20aeb877c14588070c58d9c0a6bd18ee515e5c62d98a':
    raise ValueError('Wrong report version')
s=data.decode()
def replace(old,new):
    global s
    if s.count(old)!=1:raise ValueError(old)
    s=s.replace(old,new)

replace('renderResult({ identity,','renderResult({ teacherFigure, identity,')
replace('  renderWritingResult(writing);','  renderWritingResult(writing, teacherFigure);')
replace('function renderWritingResult(writing) {',"""function renderWritingResult(writing, teacherFigure) {""")
replace('      if (showData) criterion.append',"""      if (check && teacherFigure) {
        const frame = node('figure');
        frame.style.margin = '1em 0';
        const caption = node('figcaption', 'Biểu đồ gốc của lượt thi này');
        const image = node('img');
        image.alt = teacherFigure.alt;
        image.style.cssText = 'display:block;width:100%;height:auto';
        image.onerror = () => {
          image.remove();
          caption.textContent = 'Không tải được hình. Hãy mở lại kết quả của lượt này để đối chiếu.';
        };
        image.src = 'data:' + teacherFigure.type + ';base64,' + teacherFigure.base64;
        frame.append(caption, image);
        criterion.append(frame);
      }
      if (showData) criterion.append""")
replace("        header.after(alert);","""        if (teacherFigure) alert.textContent =
          'Cần kiểm tra số liệu. Mở nhận xét chi tiết để đối chiếu với hình gốc ở Task Achievement. Điểm trên phiếu giữ nguyên.';
        header.after(alert);""")
replace("node('p', 'Trong bài của bạn')","node('p', 'Trong bài viết')")
length=(Path(__file__).resolve().parents[4]/'products/term-mini-k67/src/writing-length.js').read_bytes()
if sha256(length).hexdigest()!='2ce72b8130b3264257154b80558096890421dcf40325f8005eee2ded5050bb25':
    raise ValueError('Wrong length review version')
s+='\n'+length.decode()+'\n'+Path(__file__).with_name('display-evidence.mjs').read_text()
replace("    for (const { code, band, feedback, components = [] } of grading.criteria) {","""    const evidence = displayEvidence(grading, writing.answers.essay);
    if (evidence) {
      const {words,required,short}=evidence.length;
      const info = node('p', words+' từ · Yêu cầu tối thiểu '+required+' từ.'+
        (short?' Bài chưa đủ số từ.':'')+
        (evidence.flag.size?' Cần rà lại cách giải thích điểm ở '+[...evidence.flag].join(', ')+'. Không tự đặt trần điểm theo số từ. Điểm đã trả giữ nguyên.':''), 'writing-feedback');
      if (short && teacherFigure) info.append(node('strong',
        ' Trước khi xác nhận mức điểm, hãy kiểm tra bài có đủ so sánh chính, cách nhóm ý, từ vựng và cấu trúc câu để chứng minh từng band. Không suy năng lực từ phần chưa viết.'));
      panel.append(info);
    }
    for (const { code, band, feedback, components = [] } of grading.criteria) {""")
replace("      if (showData) criterion.append(node('p', feedback, 'writing-feedback'));","""      if (evidence?.flag.has(code)) criterion.append(node('p',
        'Phần giải thích gốc có viện dẫn độ dài để giới hạn điểm. Cần đối chiếu bằng chứng trong bài trước khi kết luận về band này.', 'writing-feedback'));
      if (showData) {
        const body = node('p', evidence ? evidence.visible(feedback) : feedback, 'writing-feedback');
        if (evidence?.flag.has(code)) {
          const source = node('details');
          source.append(node('summary','Xem nhận xét gốc cần rà về độ dài'),body);
          criterion.append(source);
        } else criterion.append(body);
      }""")
replace("node('p', component.feedback,", "node('p', evidence ? evidence.visible(component.feedback) : component.feedback,")
with dest.open('x',encoding='utf-8') as out:out.write(s)
