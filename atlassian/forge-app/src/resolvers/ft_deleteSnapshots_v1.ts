/**
 * Administrator-confirmed deletion of every stored evidence snapshot for THIS installation.
 *
 * Two steps, both server-side and both restricted to Jira administrators (enforced by the adminOnly wrapper at registration):
 *   PREVIEW  -> counts only, plus a single-use confirmation token valid for 10 minutes.
 *   CONFIRM  -> requires that token and the typed word DELETE; deletes pointers, history index, snapshot payloads and the hash chain.
 * The resolver never reads a tenant or installation identifier from the request: Forge storage is already scoped to the installation.
 * Evidence packs that were already downloaded are files held by the customer and are not affected. Deletion is idempotent and
 * recoverable: a failed run leaves the token unused only if it failed before deletion began, and a repeat run removes what remains.
 * Nothing but counts is logged.
 */
import { kvs, WhereConditions } from '@forge/kvs';
import { storage } from '@forge/api';
import { SNAPSHOT_KEY_PREFIX } from '../infra/retention';
import { deleteChain } from '../governance/hashChain';

export const DELETE_TOKEN_KEY = 'ft:delete:token:v1';
const SCAN_LOCK_KEY = 'ft:scan:lock:v1';
const LOCK_MS = 90_000;
const POINTER_KEYS = ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1', 'ft:snapshot:seed:v1'] as const;
const MAX_PAGES = 400;
const CONFIRM_WORD = 'DELETE';
const TOKEN_RE = /^[0-9a-f]{32}$/;

async function listPayloadKeys(): Promise<{ keys: string[]; complete: boolean }> {
  const keys: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    let q = kvs.query().where('key', WhereConditions.beginsWith(SNAPSHOT_KEY_PREFIX)).limit(50);
    if (cursor) q = q.cursor(cursor);
    const res = await q.getMany<unknown>();
    for (const r of res.results) keys.push(r.key);
    cursor = res.nextCursor;
    if (!cursor) return { keys, complete: true };
  }
  return { keys, complete: false };
}

function newToken(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export const handler = async (request: any): Promise<any> => {
  const p = request?.payload ?? request ?? {};
  const action = p.action;
  if (action !== 'PREVIEW' && action !== 'CONFIRM') {
    return { ok: false, status: 'FAILED', reasonCode: 'INVALID_INPUT', reason: 'Unsupported request.' };
  }

  if (action === 'PREVIEW') {
    const { keys, complete } = await listPayloadKeys();
    const token = newToken();
    await kvs.set(DELETE_TOKEN_KEY, { token }, { ttl: { unit: 'MINUTES', value: 10 } });
    return { ok: true, status: 'PREVIEW', snapshotCount: keys.length, countComplete: complete, confirmationToken: token, expiresInMinutes: 10 };
  }

  // CONFIRM: strict input validation before any state is touched.
  if (typeof p.confirmationToken !== 'string' || !TOKEN_RE.test(p.confirmationToken) || p.typedConfirmation !== CONFIRM_WORD) {
    return { ok: false, status: 'FAILED', reasonCode: 'CONFIRMATION_REQUIRED', reason: 'Type DELETE and use the confirmation shown by the preview.' };
  }

  // Serialise with evidence collection (best effort; Forge storage has no atomic compare-and-set).
  const lock: any = await storage.get(SCAN_LOCK_KEY);
  if (lock && typeof lock.startedMs === 'number' && Date.now() - lock.startedMs < LOCK_MS) {
    return { ok: false, status: 'FAILED', reasonCode: 'OPERATION_IN_PROGRESS', reason: 'A collection or deletion is running. Wait a minute and try again.' };
  }
  await storage.set(SCAN_LOCK_KEY, { startedMs: Date.now(), holder: 'DELETE' });

  try {
    const stored = await kvs.get<{ token?: string }>(DELETE_TOKEN_KEY);
    if (!stored || stored.token !== p.confirmationToken) {
      return { ok: false, status: 'FAILED', reasonCode: 'CONFIRMATION_INVALID', reason: 'The confirmation has expired or was already used. Start again.' };
    }
    await kvs.delete(DELETE_TOKEN_KEY); // single use: a duplicate submission finds no token

    // Pointers and index first so nothing can reference a payload that is about to disappear.
    for (const k of POINTER_KEYS) await kvs.delete(k);
    const { keys, complete } = await listPayloadKeys();
    let deleted = 0;
    let failed = 0;
    for (const k of keys) {
      try { await kvs.delete(k); deleted++; } catch { failed++; }
    }
    let chainDeleted = true;
    try { await deleteChain(); } catch { chainDeleted = false; }

    const remaining = failed + (complete ? 0 : 1) + (chainDeleted ? 0 : 1);
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ deleted, failed, complete, chainDeleted }));
    if (remaining > 0) {
      return { ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE', deleted, remaining, reason: 'Some stored evidence could not be deleted. Run the deletion again to remove the remainder.' };
    }
    return { ok: true, status: 'DELETED', deleted, remaining: 0, note: 'Storage deletion is processed by Atlassian asynchronously and can take up to 48 hours to complete. Evidence packs you already downloaded are not affected.' };
  } finally {
    try { await storage.delete(SCAN_LOCK_KEY); } catch { /* lock expires on its own */ }
  }
};
