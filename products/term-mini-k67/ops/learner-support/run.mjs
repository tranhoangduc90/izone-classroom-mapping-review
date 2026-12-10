import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import pg from 'pg';
import {createK67CombinedSupportSource} from '../../src/learner-support-source.js';
import {reconcileK67Support} from '../../src/learner-support-reconciliation.js';

const exec = promisify(execFile);
const log = (event, fields = {}) => console.log(JSON.stringify({event, ...fields}));
const credentials = process.env.CREDENTIALS_DIRECTORY;
const hour = 3_600_000;
// Even local hours in Vietnam correspond to odd UTC hours.
const expectedAt = new Date(Math.floor((Date.now() - hour) / (2 * hour)) * 2 * hour + hour).toISOString();
const snapshotPath = process.argv[2];
const shadow = process.env.K67_SUPPORT_MODE !== 'active';
let pool;
try {
  if (!credentials) throw new Error('K67_SUPPORT_CREDENTIALS_MISSING');
  const connectionString = (await readFile(join(credentials, 'pg-url'), 'utf8')).trim();
  const readPortalSnapshot = async () => {
    if (snapshotPath && process.env.K67_SUPPORT_ACCEPT_FIXTURE === '1') {
      return JSON.parse(await readFile(snapshotPath, 'utf8'));
    }
    const {stdout} = await exec('/usr/bin/ssh', [
      '-F', '/etc/izone/k67-support/ssh_config', 'k67-score-source',
    ], {timeout: 110_000, maxBuffer: 1_048_576, encoding: 'utf8'});
    return JSON.parse(stdout);
  };
  pool = new pg.Pool({
    connectionString,
    max: 2, connectionTimeoutMillis: 4000, statement_timeout: 8000,
    idle_in_transaction_session_timeout: 150_000,
    application_name: 'k67-support-reconciliation',
  });
  pool.on('error', () => log('k67_support_pool_idle_error'));
  let scope, classes;
  const source = createK67CombinedSupportSource({
    readScope: async () => {
      const snapshot = await readPortalSnapshot();
      scope = snapshot.scope;
      const elapsedMs = Date.now() - Date.parse(snapshot.capturedAt);
      if (!scope || !Array.isArray(snapshot.classes) || !Number.isFinite(elapsedMs) ||
          elapsedMs < -10_000 || elapsedMs > 120_000) throw new Error('K67_SUPPORT_SNAPSHOT_INVALID');
      classes = new Map(snapshot.classes.map(item => [item.classId, item]));
      if (classes.size !== snapshot.classes.length) throw new Error('K67_SUPPORT_SNAPSHOT_INVALID');
      return scope;
    },
    readClass: async id => {
      const item = classes.get(id);
      if (!item?.complete) throw new Error('K67_SUPPORT_CLASS_UNAVAILABLE');
      if (item.classId !== id || item.scopeRevision !== scope.revision) {
        throw new Error('K67_SUPPORT_SNAPSHOT_INVALID');
      }
      return item;
    },
  }, pool);
  const result = await reconcileK67Support({
    pool, ...source, expectedAt, projectScores: process.env.K67_SUPPORT_SCORE_PROJECTION === '1',
  });
  log('k67_support_run', {...result, mode: shadow ? 'shadow' : 'active'});
  if (result.status === 'partial') process.exitCode = 2;
} catch (error) {
  const code = /^K67_SUPPORT_[A-Z0-9_]+$/.test(error.message) ? error.message : 'K67_SUPPORT_RUN_FAILED';
  log('k67_support_run', {status:'failed', code, expectedAt});
  process.exitCode = 1;
} finally {
  await pool?.end();
}
