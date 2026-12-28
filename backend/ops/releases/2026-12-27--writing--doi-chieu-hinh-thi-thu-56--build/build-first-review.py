# Isolated synthetic Mock 56 only. Run on a private copy of the sitting trial.
from pathlib import Path
import sys
from hashlib import sha256
dest=Path(sys.argv[1])
base=Path(__file__).parent
def read(name,digest):
    data=(dest/name).read_bytes()
    if sha256(data).hexdigest()!=digest:raise ValueError(name)
    return data.decode()
def sub(s,x,y):
    if s.count(x)!=1:raise ValueError(x)
    return s.replace(x,y)
server=read('server.mjs','ef75b9f689bc8cec9b14817f539b1e7893cace4f00a9c87323fcb68da5f61ae9')
store=read('store.mjs','04b0ba3efb69a5286ebb1456dbc25aeafed1421fc80ca6ee80f7f6eac535f8e5')
store="import {teacherReview} from './teacher-review.mjs';\nimport {reviewStore,receiptsDDL} from './review-store.mjs';\n"+store
store=sub(store,'openStore({ databaseUrl, dataDir, examId })','openStore({ databaseUrl, dataDir, examId, reviewOwner, reviewClock })')
store=sub(store,'await tx.query(statement);',"""await tx.query(statement);
      if(reviewOwner && allocation?.policy==='figure-1')await tx.query(receiptsDDL);""")
store=sub(store,'    allocation,\n    async read(studentId)',"""    allocation,
    async heldReason(state,selected){
      if (!reviewOwner || allocation?.policy!=='figure-1' || state.sections.writing?.result?.status!=='review_required')return null;
      const {rows}=await engine.query(`SELECT j.* FROM mock_writing_job j JOIN mock_attempt m
        ON m.student_id=j.student_id AND m.state->>'id'=j.attempt_id::text
        WHERE m.exam_id=$1 AND m.class_id=$2 AND j.student_id=$3 AND j.attempt_id=$4
          AND m.state->'sections'->'writing'=$5::jsonb`,
        [examId,selected.classId,selected.studentId,selected.attemptId,JSON.stringify(state.sections.writing)]);
      return rows.length===1 ? teacherReview(allocation,rows[0],state,selected):null;
    },
    review:reviewOwner && allocation?.policy==='figure-1' ? reviewStore(engine,allocation,reviewOwner,reviewClock) : null,
    async read(studentId)""")
server="import {reviewAccess} from './review-access.mjs';\n"+server
server=sub(server,'dataDir, examId:sittingId });',"""dataDir, examId:sittingId,
    reviewOwner:production?null:options.labReviewOwner,reviewClock:options.clock??Date.now });""")
server=sub(server,"{ kind: 'teacher', account }","{ kind: 'teacher', account, ...(store.review?{subject}:{}) }")
server=sub(server,"    if (route === 'permissions'", """    if (store.review && req.method==='POST' && route.startsWith('writing-review/')) {
      const data=await body(req,4096);
      if (!scope.classIds.has(data?.classId) || !roster.getClass(data.classId)?.students.has(data.studentId))
        reject(403,'Không có quyền xem bài này.');
      try {
        const result=await store.review(route.slice('writing-review/'.length),data,{
          subject:token.subject,email:token.account,expires:token.expires,classIds:[...scope.classIds]});
        return send(res,200,result);
      } catch {
        reject(409,'Chưa xác minh được yêu cầu. Nếu đã gửi, hãy tra biên nhận.');
      }
    }
    if (route === 'permissions'""")
server=sub(server,'      if (original) report.teacherFigure = original;',"""      if (original) report.teacherFigure = original;
      if (store.review && group.students.has(state.studentId)) {
        const review=await store.heldReason(state,{classId,studentId:url.searchParams.get('studentId'),
          attemptId:url.searchParams.get('attemptId')});
        if (review)report.writingReview=review;
        const access=reviewAccess(options.labReviewOwner,token,store.allocation,clock(),sha);
        if (access && (review || state.sections.writing?.result?.status==='ready')) {
          report.reviewAccess=access;
          if (review && access.enabled) {
            const {type,alt}=bundle.writing.figure;
            report.teacherFigure={type,alt,sha256:access.imageSha,base64:bundle.writingFigure.toString('base64')};
            report.reviewPrompt=bundle.writing.paragraphs;
          }
        }
      }""")
for name in ['review-access.mjs','teacher-review.mjs','review-service.mjs','review-store.mjs','review-candidate.mjs']:
    with (dest/name).open('xb') as f:f.write((base/name).read_bytes())
(dest/'short-review.mjs').write_bytes((base/'short-review.mjs').read_bytes())
(dest/'server.mjs').write_text(server)
(dest/'store.mjs').write_text(store)
