#!/usr/bin/env bash
set -Eeuo pipefail

if [[ ${1:-} != --prepare && ${1:-} != --run && ${1:-} != --all ]]; then
  printf 'Usage: %s {--prepare|--run|--all} ABSOLUTE_SCRATCH_PATH\n' "$0" >&2
  exit 2
fi
action=$1
lab=${2:-}
[[ $# == 2 && $lab == /* && $lab != / ]] || { echo 'Supply an absolute scratch path' >&2; exit 2; }
mark() { printf 'Q14_TIME %s %s %s\n' "$action" "$1" "$(date -u +%Y-%m-%dT%H:%M:%S.%NZ)"; }
mark START

if [[ $action != --run ]]; then
  [[ ! -e $lab ]] || { echo 'Preparation requires a new scratch path' >&2; exit 2; }
  mkdir -p "$lab/sources"
  backend_sha=2c45ade2e9d1458afe7bf35095269961a6a00d5d
  frontend_sha=b78006ffc5fd1a3e048d3a6bbc8fcff87521baad
  mark GIT_START
  fetch_source() {
    local repo=$1 expected=$2 dir="$lab/sources/$1"
    git init -q "$dir"
    git -C "$dir" remote add origin "https://github.com/tranhoangduc90/$repo.git"
    GIT_TERMINAL_PROMPT=0 git -C "$dir" -c core.askPass= fetch --depth=1 origin "$expected"
    [[ $(git -C "$dir" rev-parse FETCH_HEAD) == "$expected" ]]
    printf 'Q14_HEAD %s %s\n' "$repo" "$expected"
  }
  fetch_source izone-classroom-mapping-review "$backend_sha"
  fetch_source izone-ai-team-pages "$frontend_sha"
  mark GIT_READY
  mark INSTALL_START
  if ! command -v chromium >/dev/null; then
    sudo -n /usr/local/bin/cloud-agent-packages update
    sudo -n /usr/local/bin/cloud-agent-packages install chromium
  fi
cat > "$lab/install.sh" <<'IZONE_READING_INSTALL'
#!/usr/bin/env bash
set -euo pipefail
lab=${IZONE_READING_LAB_DIR:-/workspace/scratch/izone-reading-lab}
backend_sha=2c45ade2e9d1458afe7bf35095269961a6a00d5d
frontend_sha=b78006ffc5fd1a3e048d3a6bbc8fcff87521baad
node -e 'if (process.versions.node.split(".")[0] !== "24") throw new Error("Node 24 required")'
command -v chromium
mkdir -p "$lab"/{backend,frontend,npm-cache,browser}
git -C "$lab"/sources/izone-classroom-mapping-review archive "$backend_sha" products/reading-practice \
  products/test-support/homework-docs.js \
  products/test-support/native-practice-pool.mjs \
  products/test-support/teacher-mixed-load.mjs | tar -x -C "$lab/backend"
git -C "$lab"/sources/izone-ai-team-pages archive "$frontend_sha" reading-practice shared | tar -x -C "$lab/frontend"
cd "$lab/backend/products/reading-practice"
npm ci --ignore-scripts --cache "$lab/npm-cache"
npm install --prefix "$lab/browser" --ignore-scripts --no-save --no-package-lock --cache "$lab/npm-cache" playwright@1.65.2
python3 - "$lab" <<'PY'
from pathlib import Path
import sys

lab = Path(sys.argv[1])
config = lab / "frontend/reading-practice/config.js"
config.write_text("window.READING_CONFIG = Object.freeze({ apiBase: '/api' });\n")
preview = lab / "backend/products/reading-practice/tools/preview.mjs"
source = preview.read_text()
def replace(old, new):
    global source
    if source.count(old) != 1:
        raise RuntimeError(f"Expected exactly one runner anchor: {old}")
    source = source.replace(old, new)

replace("fixtureOnly:true,documentId:input.documentId,studentRef:input.studentRef",
        "fixtureOnly:true,documentId:input.documentId,studentRef:input.studentRef,code:input.code,"
        "verifiedAt:new Date().toISOString(),courseId:'fixture-course',courseWorkId:'fixture-work',"
        "submissionId:'fixture-submission',googleUserId:'fixture-google-user'")
preview.write_text(source)
PY
node --input-type=module <<'JS'
import { writeFileSync } from 'node:fs';
import { fixtureContent } from './test/helpers.js';
const content = fixtureContent();
const roman = ['i','ii','iii','iv','v','vi','vii','viii'];
content.definition.headings = content.definition.headings.map(([, text], i) => [roman[i], text]);
content.explanations.entries[14] = {
  number: 14, kind: 'headings', paragraph: 'A', answer: ['i'],
  heading: { runs: [{ text: content.definition.headings[0][1] }] },
  evidence: [{ runs: [{ text: 'Paragraph A test text.' }] }],
  reason: [{ runs: [{ text: 'Fixture heading matches Paragraph A.' }] }]
};
writeFileSync('../../../content.json', JSON.stringify(content, null, 2) + '\n');
JS
cat > "$lab/q14.mjs" <<'READING_Q14'
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const lab = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(lab, 'browser/package.json'));
const { chromium } = require('playwright');
const open = JSON.parse(await readFile(process.argv[2] ?? path.join(lab, 'preview-data/open.json'), 'utf8'));
const artifacts = path.join(lab, 'evidence', new Date().toISOString().replaceAll(':', '-'));
const origin = 'http://127.0.0.1:3000';
const url = new URL(open.entryUrl);
assert.equal(url.origin, origin);
assert.equal(url.pathname, '/reading-practice/');
await mkdir(artifacts, { recursive: true });

const contextUrl = new URL('/api/entry-context', origin);
for (const name of ['assignmentCode', 'documentId']) {
  contextUrl.searchParams.set(name === 'assignmentCode' ? 'code' : name, url.searchParams.get(name));
}
const ownerResponse = await fetch(contextUrl);
assert.equal(ownerResponse.status, 200);
assert.equal((await ownerResponse.json()).selectedStudentRef, open.studentRef);
const foreign = await fetch(contextUrl, { headers: { Origin: 'https://denied.invalid' } });
assert.equal(foreign.status, 403);
const other = new URL(contextUrl);
other.searchParams.set('documentId', 'fixture_unknown_document_123456');
assert.equal((await fetch(other)).status, 403);

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true });
const report = {
  node: process.version,
  playwright: require('playwright/package.json').version,
  chromium: browser.version(),
  pglite: JSON.parse(await readFile(path.join(lab, 'backend/products/reading-practice/package-lock.json'))).packages['node_modules/@electric-sql/pglite'].version,
  backendSHA: '2c45ade2e9d1458afe7bf35095269961a6a00d5d',
  frontendSHA: 'b78006ffc5fd1a3e048d3a6bbc8fcff87521baad',
  checks: ['entry-context selected fixture owner', 'unknown document denied', 'foreign Origin denied'],
  blockedOrigins: [],
  viewports: []
};
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const requestOrigin = new URL(route.request().url()).origin;
    if (requestOrigin === origin) return route.continue();
    if (!report.blockedOrigins.includes(requestOrigin)) report.blockedOrigins.push(requestOrigin);
    await route.abort('blockedbyclient');
  });
  await context.routeWebSocket('**/*', socket => socket.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const api = [];
  page.on('response', response => {
    const endpoint = new URL(response.url());
    if (endpoint.origin === origin && endpoint.pathname.startsWith('/api/')) {
      api.push({ method: response.request().method(), path: endpoint.pathname, status: response.status() });
    }
  });
  await page.goto(url.href);
  await page.locator('#login-submit').click();
  await page.waitForURL(u => u.hash === "#prep");
  await page.locator('[data-action="begin"]').click();
  await page.waitForURL(u => u.hash === '#exercise');
  const answer = page.locator('#answer-14');
  assert.deepEqual(await answer.locator('option').evaluateAll(nodes => nodes.map(n => n.value)),
    ['', 'i','ii','iii','iv','v','vi','vii','viii']);
  await answer.selectOption('i');
  await page.locator('[data-action="request-submit"]').click();
  await page.locator('#modal [data-action="confirm-modal"]').click();
  await page.waitForURL(u => u.hash.startsWith('#result'));
  const row = page.locator('[data-result-question="14"]');
  await row.waitFor();
  assert.match(await row.innerText(), /Đúng/);
  assert.equal(await row.locator('td').nth(1).innerText(), 'i');
  assert.equal(await row.locator('td').nth(2).innerText(), 'i');
  report.checks.push('Q14 roman numerals i–viii', 'server-scored Q14 correct');
  const toggle = row.getByRole('button', { name: 'Xem giải thích' });
  const dialog = page.locator('#explanation-dialog[open]');
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await toggle.click();
    await dialog.waitFor();
    assert.match(await dialog.locator('h2').innerText(), /Câu 14 · Matching Headings/);
    assert.match(await dialog.locator('.explanation-dialog-answer').innerText(), /Đáp án đúng i/);
    const evidence = dialog.locator('.explanation-dialog-compare section').filter({ hasText: 'Bằng chứng · Đoạn A' });
    assert.match(await evidence.innerText(), /Paragraph A test text\./);
    const box = await dialog.boundingBox();
    assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1 && box.y >= -1 && box.y + box.height <= height + 1);
    const screenshot = `q14-${width}x${height}.png`;
    await page.screenshot({ path: path.join(artifacts, screenshot) });
    report.viewports.push({ width, height, screenshot, box });
    await dialog.getByRole('button', { name: 'Đóng giải thích' }).click();
    await dialog.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(errors, []);
  for (const endpoint of ['/api/open','/api/login','/api/begin','/api/activate','/api/submit']) {
    assert.ok(api.some(entry => entry.path === endpoint && entry.status >= 200 && entry.status < 300), endpoint);
  }
  report.api = api;
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error.message;
  throw error;
} finally {
  await browser.close();
  await writeFile(path.join(artifacts, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(artifacts);
}
READING_Q14
IZONE_READING_INSTALL
IZONE_READING_LAB_DIR="$lab" bash "$lab/install.sh"
  mark INSTALL_END
  mark READY
fi
[[ $action != --prepare ]] || exit 0
[[ -s $lab/q14.mjs && -s $lab/content.json ]] || { echo 'Prepare this staging first' >&2; exit 2; }
sha256sum "$lab/q14.mjs" "$lab/content.json" "$lab/backend/products/reading-practice/package-lock.json"
run=$(mktemp -d "$lab/run.XXXXXX")
echo "Q14_RUN_DIR $run"
export TMPDIR="$run"
port=$(python3 - <<'PY'
from socket import socket
with socket() as sock:
    sock.bind(('127.0.0.1', 0))
    print(sock.getsockname()[1])
PY
)
runner="$lab/q14-runtime.mjs"
sed "s/127.0.0.1:3000/127.0.0.1:$port/g" "$lab/q14.mjs" > "$runner"
preview="$lab/backend/products/reading-practice/tools/preview.mjs"
sha256sum "$runner" "$preview"
mark Q14_START
node "$preview" "$lab/content.json" "$lab/frontend" "$run/data" "$port" homework >"$run/server.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true' EXIT
for i in $(seq 1 150); do
  [[ -s "$run/data/open.json" ]] && break
  kill -0 "$server" 2>/dev/null || break
  sleep 0.1
done
[[ -s "$run/data/open.json" ]] || { echo 'PREVIEW_NOT_READY (see private server.log)'; exit 2; }
mark PREVIEW_READY
node "$runner" "$run/data/open.json" | tee "$run/runner.log"
evidence=$(tail -n1 "$run/runner.log")
python3 - "$evidence" <<'PY'
import hashlib, json, sys
from pathlib import Path
d = Path(sys.argv[1])
r = json.loads((d / 'result.json').read_text())
assert r['status'] == 'passed'
assert [(v['width'], v['height']) for v in r['viewports']] == [(1440,900), (390,844)]
for v in r['viewports']:
    f = d / v['screenshot']
    assert f.stat().st_size > 0
    print('Q14_PNG', f, f.stat().st_size, hashlib.sha256(f.read_bytes()).hexdigest())
print('Q14_RESULT', json.dumps({k:r[k] for k in ['status','node','playwright','chromium','pglite','checks','viewports','api']}, ensure_ascii=False))
PY
mark Q14_END
