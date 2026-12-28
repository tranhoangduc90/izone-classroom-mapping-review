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
with dest.open('x',encoding='utf-8') as out:out.write(s)
