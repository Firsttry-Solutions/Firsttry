/**
 * Administrator-confirmed deletion of every stored evidence snapshot for THIS installation. Forge storage is already scoped to the
 * installation; no tenant or installation identifier is read from the request.
 *
 *   PREVIEW   counts only. Issues a single-use token valid for 10 minutes, bound to (a) the authenticated administrator and
 *             (b) a fingerprint of the exact stored dataset. The token's expiry is an absolute time stored in the record and checked
 *             independently of Atlassian's asynchronous TTL deletion.
 *   CONFIRM   token + typed DELETE. Re-computes the fingerprint (a changed dataset invalidates the confirmation), consumes the token,
 *             opens a deletion job, removes the latest-snapshot pointers and the history index first, then deletes in bounded batches.
 *   CONTINUE  resumes an open job after a bounded invocation. Collection is refused while a job is open.
 * Each invocation does a bounded amount of work (key count and time). The result is DELETED only after a verification pass finds no
 * remaining snapshot, chain or pointer record; otherwise it is IN_PROGRESS or PARTIAL, never a false success.
 * Only snapshot-related keys are touched. Installation settings, monitoring configuration and first-run records are not.
 * Nothing but counts is logged.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { kvs, MetadataField, WhereConditions } from '@forge/kvs';
import { storage } from '@forge/api';
import { SNAPSHOT_KEY_PREFIX } from '../infra/retention';
import { acquireLock, releaseLock } from '../infra/kvlock';
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY, HASH_CHAIN_STORAGE_KEY } from '../governance/hashChain';

export const DELETE_TOKEN_KEY = 'ft:delete:token:v1';
export const DELETE_JOB_KEY = 'ft:delete:job:v1';
const TOKEN_MS = 10 * 60_000;
const JOB_MS = 24 * 3_600_000;
export const POINTER_KEYS = ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1', 'ft:snapshot:seed:v1'] as const;
const PREFIXES = [SNAPSHOT_KEY_PREFIX, CHAIN_ENTRY_PREFIX] as const;
export const BATCH_KEYS = 100;       // at most this many records are deleted per invocation
const PAGE = 25;                      // records per delete batch
const BUDGET_MS = 12_000;             // wall-clock budget per invocation
const FINGERPRINT_PAGES = 10;         // at most 500 keys are listed to fingerprint/count a dataset
const CONFIRM_WORD = 'DELETE';
const TOKEN_RE = /^[0-9a-f]{32}$/;

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const fail = (reasonCode: string, reason: string) => ({ ok: false, status: 'FAILED', reasonCode, reason });

async function listPrefix(prefix: string, pages: number): Promise<{ keys: string[]; complete: boolean }> {
  const keys: string[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < pages; i++) {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(50);
    if (cursor) q = q.cursor(cursor);
    const res: any = await q.getMany();
    for (const r of res.results) keys.push(r.key);
    cursor = res.nextCursor;
    if (!cursor) return { keys, complete: true };
  }
  return { keys, complete: false };
}

async function datasetFingerprint(): Promise<{ fingerprint: string; snapshotCount: number; complete: boolean }> {
  const snaps = await listPrefix(SNAPSHOT_KEY_PREFIX, FINGERPRINT_PAGES);
  const chain = await listPrefix(CHAIN_ENTRY_PREFIX, FINGERPRINT_PAGES);
  const last: any = await kvs.get('ft:snapshot:last:v1');
  const head: any = await kvs.get(CHAIN_HEAD_KEY);
  const parts = { s: snaps.keys.sort(), c: chain.keys.sort(), p: last?.snapshotId ?? null, h: head?.lastHash ?? null, ok: snaps.complete && chain.complete };
  return { fingerprint: sha(JSON.stringify(parts)), snapshotCount: snaps.keys.length, complete: snaps.complete && chain.complete };
}

function newToken(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

async function liveJob(nowMs: number): Promise<any | null> {
  const r: any = await kvs.get(DELETE_JOB_KEY, { metadataFields: [MetadataField.EXPIRE_TIME] });
  const v = r?.value;
  if (!v || typeof v.expiresAtMs !== 'number' || v.expiresAtMs <= nowMs) return null;
  return v;
}

/** True while a deletion job is open; evidence collection must not start until it finishes. */
export async function deletionInProgress(nowMs: number = Date.now()): Promise<boolean> {
  return (await liveJob(nowMs)) !== null;
}

async function remainingCount(): Promise<{ remaining: number; legacyChain: boolean; pointers: number }> {
  let remaining = 0;
  for (const p of PREFIXES) remaining += (await listPrefix(p, 1)).keys.length;
  let pointers = 0;
  for (const k of [...POINTER_KEYS, CHAIN_HEAD_KEY]) if ((await kvs.get(k)) !== undefined) pointers++;
  const legacyChain = (await storage.get(HASH_CHAIN_STORAGE_KEY)) !== undefined && (await storage.get(HASH_CHAIN_STORAGE_KEY)) !== null;
  return { remaining, legacyChain, pointers };
}

/** One bounded unit of deletion work. */
async function runBatch(job: any): Promise<any> {
  const deadline = Date.now() + BUDGET_MS;
  let deleted = 0;
  let failed = 0;
  outer: for (const prefix of PREFIXES) {
    while (deleted + failed < BATCH_KEYS && Date.now() < deadline) {
      const { keys } = await listPrefix(prefix, 1);
      if (keys.length === 0) continue outer;
      for (let i = 0; i < keys.length && deleted + failed < BATCH_KEYS; i += PAGE) {
        const chunk = keys.slice(i, Math.min(i + PAGE, keys.length, i + (BATCH_KEYS - deleted - failed)));
        const res: any = await kvs.batchDelete(chunk.map((key) => ({ key })));
        deleted += res?.successfulKeys?.length ?? 0;
        failed += res?.failedKeys?.length ?? 0;
      }
      if (failed > 0) break outer;
    }
    if (deleted + failed >= BATCH_KEYS || Date.now() >= deadline) break;
  }
  const total = (job.deleted ?? 0) + deleted;
  const left = await remainingCount();
  const done = left.remaining === 0 && left.pointers === 0 && !left.legacyChain;
  if (done) {
    await kvs.delete(DELETE_JOB_KEY);
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'DONE', deleted: total }));
    return { ok: true, status: 'DELETED', deleted: total, remaining: 0, note: 'Storage deletion is processed by Atlassian asynchronously and can take up to 48 hours to complete. Evidence packs you already downloaded are not affected.' };
  }
  if (failed > 0 && deleted === 0) {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'PARTIAL', deleted: total, failed }));
    return { ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE', deleted: total, remaining: left.remaining + left.pointers + (left.legacyChain ? 1 : 0), reason: 'Some stored evidence could not be deleted. Run the deletion again to remove the remainder.' };
  }
  await kvs.set(DELETE_JOB_KEY, { ...job, deleted: total }, { ttl: { unit: 'HOURS', value: 24 } });
  console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'CONTINUE', deleted: total }));
  return { ok: true, status: 'IN_PROGRESS', deleted: total, remaining: left.remaining + left.pointers + (left.legacyChain ? 1 : 0), reason: 'Deletion is in progress. Continue until it reports DELETED.' };
}

export const handler = async (request: any): Promise<any> => {
  const p = request?.payload ?? request ?? {};
  const action = p.action;
  if (action !== 'PREVIEW' && action !== 'CONFIRM' && action !== 'CONTINUE') return fail('INVALID_INPUT', 'Unsupported request.');
  const adminId = request?.context?.accountId;
  if (typeof adminId !== 'string' || adminId.length === 0) return fail('NO_ADMIN_CONTEXT', 'The administrator could not be identified. Reload and try again.');
  const nowMs = Date.now();

  if (action === 'PREVIEW') {
    const job = await liveJob(nowMs);
    if (job) return { ok: true, status: 'IN_PROGRESS', reason: 'A deletion is already in progress. Continue it.', deleted: job.deleted ?? 0 };
    const d = await datasetFingerprint();
    const token = newToken();
    await kvs.set(DELETE_TOKEN_KEY, { tokenHash: sha(token), adminId, issuedAtMs: nowMs, expiresAtMs: nowMs + TOKEN_MS, fingerprint: d.fingerprint }, { ttl: { unit: 'MINUTES', value: 10 } });
    return { ok: true, status: 'PREVIEW', snapshotCount: d.snapshotCount, countComplete: d.complete, confirmationToken: token, expiresInMinutes: 10 };
  }

  if (action === 'CONFIRM' && (typeof p.confirmationToken !== 'string' || !TOKEN_RE.test(p.confirmationToken) || p.typedConfirmation !== CONFIRM_WORD)) {
    return fail('CONFIRMATION_REQUIRED', 'Type DELETE and use the confirmation shown by the preview.');
  }

  const lock = await acquireLock('delete');
  if (lock.acquired === false) {
    return lock.reason === 'HELD'
      ? fail('OPERATION_IN_PROGRESS', 'A collection or deletion is running. Wait a minute and try again.')
      : fail('LOCK_UNAVAILABLE', 'The request could not be protected against a concurrent operation. Try again shortly.');
  }
  try {
    let job = await liveJob(nowMs);
    if (action === 'CONTINUE') {
      if (!job) return fail('NO_DELETION_IN_PROGRESS', 'There is no deletion in progress.');
      return await runBatch(job);
    }
    // CONFIRM
    if (job) return { ok: true, status: 'IN_PROGRESS', reason: 'A deletion is already in progress. Continue it.', deleted: job.deleted ?? 0 };
    const t: any = await kvs.get(DELETE_TOKEN_KEY, { metadataFields: [MetadataField.EXPIRE_TIME] });
    const rec = t?.value;
    if (!rec || typeof rec.expiresAtMs !== 'number' || rec.expiresAtMs <= nowMs || (typeof t.expireTime === 'string' && Date.parse(t.expireTime) <= nowMs)) {
      if (rec) await kvs.delete(DELETE_TOKEN_KEY);
      return fail('CONFIRMATION_INVALID', 'The confirmation has expired or was already used. Start again.');
    }
    const given = Buffer.from(sha(p.confirmationToken), 'hex');
    const want = Buffer.from(String(rec.tokenHash), 'hex');
    if (given.length !== want.length || !timingSafeEqual(given, want) || rec.adminId !== adminId) return fail('CONFIRMATION_INVALID', 'The confirmation does not match this request. Start again.');
    await kvs.delete(DELETE_TOKEN_KEY); // single use: consumed whatever happens next
    const d = await datasetFingerprint();
    if (d.fingerprint !== rec.fingerprint) return fail('CONFIRMATION_STALE', 'The stored evidence changed after the preview. Review it again before deleting.');

    job = { jobId: newToken(), startedAtMs: nowMs, expiresAtMs: nowMs + JOB_MS, adminId, deleted: 0 };
    await kvs.set(DELETE_JOB_KEY, job, { ttl: { unit: 'HOURS', value: 24 } });
    // Pointers and the history index first, so nothing can reference a payload that is about to disappear.
    for (const k of POINTER_KEYS) await kvs.delete(k);
    await kvs.delete(CHAIN_HEAD_KEY);
    await storage.delete(HASH_CHAIN_STORAGE_KEY);
    return await runBatch(job);
  } finally {
    await releaseLock(lock.owner);
  }
};
