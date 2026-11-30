import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const product = 'listening-practice';
const keyId = 'lp-cloud-v1';
const digest = /^[a-f0-9]{64}$/;
const proofAge = 30 * 86_400_000;

export function createListeningPracticeRecovery({
  journal, scopeFor, scopeIdFor, cloudTicket, readMode, verifyCloudProof,
}) {
  return async ({ loadScopes, bindingIds, lane = 'collector', previousCloudGrants = [] }) => {
    if (!Array.isArray(bindingIds) || bindingIds.length < 1 || bindingIds.length > 16 ||
        bindingIds.some(id => typeof id !== 'string' || !digest.test(id)) ||
        !['preferred', 'collector', 'cloud'].includes(lane)) {
      throw Object.assign(new Error('LISTENING_JOURNAL_BINDINGS_INVALID'), { status: 400 });
    }
    const preferred = lane === 'preferred';
    const target = preferred ? await readMode() : lane;
    if (preferred && target !== 'cloud' || target === 'cloud' && !cloudTicket) return [];
    const pending = new Set(bindingIds);
    if (lane === 'cloud') {
      const verified = new Set(previousCloudGrants.map(verifyCloudProof));
      for (const id of pending) if (!verified.has(id)) pending.delete(id);
    }
    if (!pending.size) return [];
    const result = [];
    for (const native of await loadScopes()) {
      if (!pending.size) break;
      const scope = scopeFor(native);
      const bindingId = scopeIdFor(scope);
      if (!pending.has(bindingId)) continue;
      const grant = target === 'cloud' ? { bindingId, ...cloudTicket.issue(scope) } : await journal.context(native);
      if (grant?.bindingId === bindingId) {
        result.push({ ...grant, archiveLane: target });
        pending.delete(bindingId);
      }
    }
    return result;
  };
}

export function listeningPracticeRecovery({ journal, env = process.env, clock = Date.now, report = () => {} }) {
  const modeFile = env.LISTENING_PRACTICE_JOURNAL_BROWSER_MODE_FILE;
  const keyFile = env.LISTENING_PRACTICE_JOURNAL_BROWSER_KEY_FILE;
  if (!journal || !modeFile && !keyFile) return null;
  const ready = (async () => {
    if (!isAbsolute(modeFile || '') || !isAbsolute(keyFile || '')) throw Error('Invalid path');
    const encoded = (await readFile(keyFile, 'utf8')).trim();
    const key = Buffer.from(encoded, 'base64');
    if (key.length !== 32 || key.toString('base64') !== encoded) throw Error('Invalid ticket key');
    const root = env.EXAM_JOURNAL_LIBRARY_ROOT || '/opt/exam-journal';
    const load = part => import(pathToFileURL(resolve(root, part)).href);
    const [{ canonical }, { storageScope }, { listeningPracticeBinding }, { createTicketCodec }] = await Promise.all([
      load('src/contract.mjs'), load('src/product-record.mjs'), load('adapters/listening-practice.mjs'), load('src/ticket.mjs'),
    ]);
    const scopeFor = native => storageScope(listeningPracticeBinding(native));
    const scopeIdFor = scope => createHash('sha256').update(canonical(scope)).digest('hex');
    const keys = { [keyId]: key };
    const cloudTicket = createTicketCodec({ keys, currentKeyId: keyId, clock });
    const readMode = async () => {
      try {
        const mode = (await readFile(modeFile, 'utf8')).trim();
        if (mode === 'collector' || mode === 'cloud') return mode;
      } catch {}
      report('LISTENING_PRACTICE_JOURNAL_MODE_UNAVAILABLE');
      return 'collector';
    };
    const verifyCloudProof = ({ ticket, ticketId, issuedAt }) => {
      const now = clock();
      if (!Number.isSafeInteger(issuedAt) || issuedAt > now || now - issuedAt > proofAge) return null;
      try {
        const claims = createTicketCodec({ keys, currentKeyId: keyId, clock: () => issuedAt }).verify(ticket);
        return claims.scope.product === product && claims.issuedAt === issuedAt && claims.id === ticketId
          ? scopeIdFor(claims.scope) : null;
      } catch {
        return null;
      }
    };
    return createListeningPracticeRecovery({ journal, scopeFor, scopeIdFor, cloudTicket, readMode, verifyCloudProof });
  })().catch(() => { report('LISTENING_PRACTICE_JOURNAL_RECOVERY_UNAVAILABLE'); return null; });
  return async input => (await ready)?.(input) ?? [];
}
