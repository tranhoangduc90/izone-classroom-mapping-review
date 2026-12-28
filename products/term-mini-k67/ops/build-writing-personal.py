"""Wire only the pinned Lab builds. The caller must inject a dedicated approval pool."""
from pathlib import Path
from hashlib import sha256
import sys

pins = {
    'k56': 'a55cb61df0483a2c6330bc4794593285aefbaf1074e89fff34d6b4de60b7ae18',
    'k67': '645ee4bf63df51b2db611dbd72f5055e09b928c464656f2155d39325b6e4a5c3',
}
family, source, output = sys.argv[1:]
raw = Path(source).read_bytes()
if sha256(raw).hexdigest() != pins[family]:
    raise SystemExit('Review the app revision before mounting Writing')
api = Path(__file__).with_name('writing-personal-api.mjs').read_bytes()
if sha256(api).hexdigest() != 'a3e8ae73b0d8806b2e6f6281029a46dfbfe3ad20677742e9b1ed8fe578dd20d7':
    raise SystemExit('Unexpected review API revision')
app = raw.decode('utf-8')
begin = 'export function createApp({'
anchor = "  app.post('/api/auth/session',"
if app.count(begin) != 1 or app.count(anchor) != 1:
    raise SystemExit('Check teacher app entry points')
guard = ', requireContext' if family == 'k67' else ''
profile = " || deploymentProfile.family !== 'k56'" if family == 'k56' else ''
block = """  if (writingApprovalPool) {
    if (config.authMode !== 'google'PROFILE) {
      throw new Error('WRITING_REVIEW_CONFIG');
    }
    const personal = express.Router();
    mountPersonalWriting(personal, { authenticate, approvalPool: writingApprovalPool, family: 'FAMILY' });
    app.use('/api/term-tests/teacher/writing/first-review', testWriteLimiterGUARD);
    app.use('/api/term-tests', personal);
  }
""".replace('PROFILE', profile).replace('FAMILY', family).replace('GUARD', guard)
start = '  const reportQuery=pool.query.bind(pool);' if family == 'k67' else '  const app = express();'
if app.count(start) != 1:
    raise SystemExit('Check database pool boundary')
app = app.replace(start, "  if (writingApprovalPool && writingApprovalPool === pool) throw new Error('WRITING_REVIEW_CONFIG');\n" + start)
app = app.replace(begin, begin + '\n  writingApprovalPool = null,')
app = "import { mountPersonalWriting } from './writing-personal-api.mjs';\n" + app.replace(anchor, block + anchor)
access = Path(__file__).with_name('writing-personal-access.mjs').read_bytes()
if sha256(access).hexdigest() != '770170083fdeedededeb655c12118e1e3a116d46d36effeb39f6ea70a1d971c5':
    raise SystemExit('Check personal access handler')
short = Path(source).with_name('teacher-short-review.js').read_bytes()
if sha256(short).hexdigest() != '9397f8b4fdef0aaf52dda74cc6b0917b078ec5658f79e5c263d670aa295a86cd':
    raise SystemExit('Check the teacher query')
detail = 'writing: teacherWritingReview(row.writing_detail)'
key = b"'reviewReason','short_high',"
if app.count(detail)!=1 or short.count(key)!=1:
    raise SystemExit('Check personal review detail')
short = short.replace(key,key+b"'reviewAttempt',run.attempt_id,")
app = "import { personalAccess } from './writing-personal-access.mjs';\n" + app.replace(
    detail, "writing: await personalAccess(teacherWritingReview(row.writing_detail), req, writingApprovalPool, '"+family+"')")
sql = Path(source).with_name('sql.js').read_bytes()
sql_pins = {'k56':'12bda02f84901923cb6ec1030d74576150545717f5ca1904297a70acf90f52f9',
            'k67':'cbd6b0a153860d42ee8fd034547d8a6798fb5c764c3ef77299090e0d1d6e0254'}
marker = b"jsonb_build_object('reviewSourceMatches',"
if sha256(sql).hexdigest()!=sql_pins[family] or sql.count(marker)!=1:
    raise SystemExit('Check the published Writing query')
sql = sql.replace(marker,b"jsonb_build_object('publishedAttempt',run.attempt_id,'reviewSourceMatches',")
out = Path(output)
out.mkdir(exist_ok=False)
for name, data in [('app.js', app.encode('utf-8')), ('writing-personal-api.mjs', api), ('teacher-short-review.js',short), ('sql.js',sql), ('writing-personal-access.mjs',access)]:
    (out / name).write_bytes(data)
    print(family, name, sha256(data).hexdigest())
