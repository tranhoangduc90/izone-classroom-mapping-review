from pathlib import Path
from hashlib import sha256
import sys

source, shared, dest = map(Path,sys.argv[1:])

def pin(folder,name,digest):
    data=(folder/name).read_bytes()
    if sha256(data).hexdigest()!=digest:
        raise ValueError(name)
    return data

app=pin(source,'app.js','ef3680f1fb63374ea6a493b9b2c7e37b416de538855764ffda19a5d752500915')
sql=pin(source,'sql.js','7ba67203bab03ffbec919984076262cee52961f8336fef755751dcf003ab01bf')
pin(source,'teacher-class-access-sql.js','11d904b9c7da298944eaada650940b2187f58d10de30450b5b66caca5a324b54')
review=pin(shared,'teacher-writing-review.js','d3636c39b4be638d36b6b879114d4a0f7086d0b1a77e0d14945607ad832ae551')
assert app.count(b'writing: row.writing_detail')==1
app=b"import {teacherWritingReview} from './teacher-writing-review.js';\n"+app.replace(
    b'writing: row.writing_detail',b'writing: teacherWritingReview(row.writing_detail)')
assert sql.count(b') AS writing_detail')==1
sql=sql.replace(b') AS writing_detail',b""") || CASE WHEN run.result_json#>>'{policy,version}' = 'term-final-half-v2'
      AND attempt.test_slug IN ('term-test-1-k56','term-test-2-k56')
      THEN jsonb_build_object('reviewSourceMatches',
        run.attempt_id=attempt.id AND run.grading_version=final.grading_version
        AND run.result_json#>>'{policy,slug}' = attempt.test_slug
        AND run.result_json#>>'{policy,task}' = run.task_number::text
        AND run.essay_text IS NOT NULL AND run.essay_text =
        CASE WHEN run.task_number=1 THEN attempt.writing_task_1 ELSE attempt.writing_task_2 END)
      ELSE '{}'::jsonb END AS writing_detail""")
held=pin(shared,'teacher-short-review.js','9397f8b4fdef0aaf52dda74cc6b0917b078ec5658f79e5c263d670aa295a86cd')
assert sql.count(b"'updatedAt', grading.updated_at\r\n        )")==1
assert sql.count(b'  WHERE attempt.writing_submitted_at IS NOT NULL')==1
sql=b"import {heldRosterSql,heldWritingDetailSql} from './teacher-short-review.js';\n"+sql
anchor=b"'updatedAt', grading.updated_at\r\n        )"
sql=sql.replace(anchor,anchor+b" || ${heldRosterSql.replace('WRITING_SOURCE','attempt')}")
sql=sql.replace(b'  WHERE attempt.writing_submitted_at IS NOT NULL',
    b'  WHERE attempt.writing_submitted_at IS NOT NULL\n  ${heldWritingDetailSql}')
dest.mkdir(exist_ok=False)
for name,data in [('teacher-short-review.js',held),('app.js',app),('sql.js',sql),('teacher-writing-review.js',review)]:
    (dest/name).write_bytes(data)
    print(name,sha256(data).hexdigest())
