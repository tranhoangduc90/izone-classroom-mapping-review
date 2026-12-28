"""Reproduce the K67 Writing overlay. Inputs are Git base app.js, live src and a new output directory."""
from pathlib import Path
from hashlib import sha256
import difflib
import sys

BASE = '225030d0c9191d08f77d01b8499cd674fbb4ae0b1d26631728cabe21c026c368'
LIVE = {
    'app.js': '34c08a90bbd411d708a4b9ddecaa150d6541345486f53670fc9a5c22e1ae31f6',
    'server.js': 'cfdf06463c9f9bb335e130156c2d70d5e5085d8f35d53b9cd4d878d1efa0d685',
    'sql.js': 'c2619d2e0498e76346d106bfc197b882a1c7fb3ffdfbe42ea5aa49dd3c065dd2',
    'term-test-writing-grading.js': '797d037b9bdaeb46f7bb62a7bb3cb72029a5a0e7acfa19503fde441a6efb8cdb',
}
MERGED = '645ee4bf63df51b2db611dbd72f5055e09b928c464656f2155d39325b6e4a5c3'
NEW = ('teacher-short-review.js', 'teacher-writing-review.js', 'writing-class-policy.js', 'writing-evidence.js',
       'writing-inherited.js', 'writing-length.js', 'writing-policy.js')


def check(data, expected, name):
    if sha256(data).hexdigest() != expected:
        raise SystemExit(f'Unexpected revision of {name}')


def build(base, live, out):
    src = Path(__file__).resolve().parents[1] / 'src'
    check(base.read_bytes(), BASE, base)
    for name, digest in LIVE.items():
        check((live / name).read_bytes(), digest, name)
    for name in NEW:
        if (live / name).exists():
            raise SystemExit(f'Existing module requires reconciliation: {name}')
    before = base.read_text(encoding='utf8').splitlines(True)
    after = (src / 'app.js').read_text(encoding='utf8').splitlines(True)
    target = (live / 'app.js').read_text(encoding='utf8')
    for group in difflib.SequenceMatcher(None, before, after, autojunk=False).get_grouped_opcodes(2):
        old = ''.join(before[group[0][1]:group[-1][2]])
        if target.count(old) != 1:
            raise SystemExit('Cannot locate an unambiguous Writing patch')
        target = target.replace(old, ''.join(after[group[0][3]:group[-1][4]]))
    data = target.encode('utf8')
    check(data, MERGED, 'rendered app.js')
    files = {name: (src / name).read_bytes() for name in (*LIVE, *NEW)}
    files['app.js'] = data
    out.mkdir(exist_ok=False)
    for name, content in files.items():
        (out / name).write_bytes(content)
        print(sha256(content).hexdigest(), name)


if __name__ == '__main__':
    build(*(Path(arg) for arg in sys.argv[1:]))
