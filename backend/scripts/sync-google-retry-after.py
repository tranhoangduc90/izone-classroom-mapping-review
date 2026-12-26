#!/usr/bin/env python3
"""Check or import the pinned Reading and Listening Homework delay helper."""
from pathlib import Path
import hashlib
import subprocess
import sys

revision = '831f9109cb1e35df51f121e8a438b86686850afc'
digest = 'a98572dd821447943a956eb90ec154c6ab7f42dd76d2c5150b040d413d89928b'
target = Path(__file__).resolve().parents[1] / 'src/google-retry-after.js'
if len(sys.argv) == 2:
    repo = Path(sys.argv[1]).resolve()
    def git(*args):
        return subprocess.check_output(['git','-C',str(repo),*args])
    if git('remote','get-url','origin').decode().strip() != 'git@github.com:tranhoangduc90/izone-writing-task1-practice.git':
        raise SystemExit('Wrong repository')
    data = git('show',revision + ':backend/src/reading-listening67/google-retry-after.js')
    if hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit('Source differs from reviewed pin')
    target.write_bytes(data)
elif len(sys.argv) != 1:
    raise SystemExit('Expected optional source repository')
if hashlib.sha256(target.read_bytes()).hexdigest() != digest:
    raise SystemExit('Generated helper drifted from pinned source')
print('Verified', revision)
