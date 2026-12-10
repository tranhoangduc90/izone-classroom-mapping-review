import {readFile} from 'node:fs/promises';

// The assembled source executes beside the existing Portal provider. Only its
// narrow projected roster and grade observations cross the restricted SSH pipe.
const moduleUrl = text => 'data:text/javascript;base64,' + Buffer.from(text).toString('base64');
const policy = moduleUrl(await readFile(new URL('../../src/learner-support-policy.js', import.meta.url), 'utf8'));
const file = await readFile(new URL('../../src/learner-support-portal.js', import.meta.url), 'utf8');
const adapter = moduleUrl(file.replace('./learner-support-policy.js', policy));

process.stdout.write(`
import {readFile} from 'node:fs/promises';
import {createPortalTokenProvider} from './src/direct-portal.mjs';
import {createK67PortalSupportSource} from ${JSON.stringify(adapter)};

try {
  const routes = JSON.parse(await readFile(process.env.PORTAL_SYNC_DIRECT_ROUTES_FILE, 'utf8'));
  const provider = createPortalTokenProvider({credentialsFile: routes.primary.credentialsFile});
  const source = createK67PortalSupportSource(async path => {
    const token = await provider.get();
    const response = await fetch('https://gateway.izone.edu.vn/portal/v1' + path, {
      method: 'GET', headers: {accept: 'application/json', authorization: 'Bearer ' + token},
      redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('K67_SUPPORT_PORTAL_HTTP_' + response.status);
    return response.json();
  });
  const scope = await source.readScope();
  const classes = [];
  for (const classId of scope.activeClassIds) {
    try {
      classes.push(await source.readClass(classId, scope));
    } catch (error) {
      const code = /^K67_SUPPORT_[A-Z0-9_]+$/.test(error.message) ? error.message : 'K67_SUPPORT_PORTAL_CLASS_FAILED';
      classes.push({classId, scopeRevision: scope.revision, complete: false, code});
    }
  }
  console.log(JSON.stringify({capturedAt: new Date().toISOString(), scope, classes}));
} catch (error) {
  const code = /^K67_SUPPORT_[A-Z0-9_]+$/.test(error.message) ? error.message : 'K67_SUPPORT_PORTAL_SOURCE_FAILED';
  console.error(code);
  process.exitCode = 1;
}
`);
