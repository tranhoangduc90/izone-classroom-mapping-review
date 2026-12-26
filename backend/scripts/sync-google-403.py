#!/usr/bin/env python3
"""Refresh immutable Google 403 modules from a reviewed Team Git revision."""
from pathlib import Path
import argparse
import subprocess
import hashlib
import json

root = Path(__file__).resolve().parents[1]
lock = Path(__file__).with_suffix('.json')
parser = argparse.ArgumentParser()
parser.add_argument('--team', type=Path)
parser.add_argument('--revision')
args = parser.parse_args()
files = ('google-403.mjs', 'google-403-message.mjs')
def sha(data):
    return hashlib.sha256(data).hexdigest()

if args.team and args.revision:
    def git(*options):
        return subprocess.check_output(['git', '-C', str(args.team), *options])
    remote = git('remote', 'get-url', 'origin').decode().strip()
    if remote not in ('git@github.com:tranhoangduc90/izone-AI-team.git', 'https://github.com/tranhoangduc90/izone-AI-team.git'):
        raise SystemExit('Unexpected Team remote')
    revision = git('rev-parse', '--verify', '--end-of-options', args.revision + '^{commit}').decode().strip()
    data = {n: git('show', revision + ':services/homework-writing67/src/' + n) for n in files}
    for n, content in data.items():
        (root/'src'/n).write_bytes(content)
    lock.write_text(json.dumps({'team':revision,'sha256':{n:sha(data[n]) for n in files}}, indent=2)+'\n')
elif args.team or args.revision:
    parser.error('Provide both --team and --revision')
pin = json.loads(lock.read_text())
for n in files:
    if sha((root/'src'/n).read_bytes()) != pin['sha256'][n]:
        raise SystemExit('Drift in generated module ' + n)
print('Google 403 verified against Team pin', pin['team'])
