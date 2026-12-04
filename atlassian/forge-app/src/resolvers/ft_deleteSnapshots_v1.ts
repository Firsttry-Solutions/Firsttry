/**
 * Administrator-confirmed deletion of every stored evidence snapshot for THIS installation. Forge storage is already scoped to the
 * installation; no tenant or installation identifier is read from the request.
 *
 *   PREVIEW   counts only. Issues a single-use token valid for 10 minutes, bound to (a) the authenticated administrator and
 *             (b) a hash over the COMPLETE stored dataset (every key, plus the pointer and chain-head values). If the dataset cannot be
 *             listed completely within one invocation no token is issued. The token's expiry is an absolute time stored in the record and
 *             checked independently of Atlassian's asynchronous TTL deletion.
 *   CONFIRM   token + typed DELETE. Re-computes the fingerprint (a changed dataset invalidates the confirmation), consumes the token,
 *             opens a deletion job, removes the latest-snapshot pointers and the history index first, then deletes in bounded batches.
 *   CONTINUE  the ONLY way to resume an open job (explicit Resume deletion). A CONFIRM never resumes a job: while a job is open it is refused. CONTINUE resumes an open job after a bounded invocation. Every invocation first retries the pointer, history-index, chain-head and
 *             legacy-chain cleanup, then deletes the next batch. Collection is refused for as long as a job record exists; the record has the
 *             same 90-day lifetime as the data it covers, after which nothing it protects can still be served.
 * SCOPE: the preview lists the keys it is about to cover (at most MANIFEST_MAX_KEYS); the confirmation record carries that exact list, the job copies it,
 * and deletion touches ONLY those keys plus the fixed pointer, head and legacy-chain records. kvs.query is eventually consistent, so it is used
 * to build the preview and to detect a changed dataset, never to decide what to delete or whether the deletion is complete: those use strictly
 * consistent point reads (kvs.get) of the listed keys. A record that appears after the preview is outside the authorisation and is kept.
 * Each invocation does a bounded amount of work (key count and time). The result is DELETED only after a verification pass finds no
 * remaining snapshot, chain or pointer record; otherwise it is IN_PROGRESS or PARTIAL, never a false success.
 * Only snapshot-related keys are touched. Installation settings, monitoring configuration and first-run records are not.
 * Stored temporarily: the confirmation record and the deletion-job record contain the authorised key list and the administrator's Jira account ID (for the binding
 * and for audit of who started the deletion). The confirmation record expires after 10 minutes and is deleted when used; the job record is
 * deleted when the deletion completes. The consumed or revoked confirmation record is a tombstone with no account ID. The lock record contains no account ID. Nothing but counts is logged.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { kvs, MetadataField, WhereConditions } from '@forge/kvs';
import { storage } from '@forge/api';
import { SNAPSHOT_KEY_PREFIX } from '../infra/retention';
import { acquireLock, releaseLock, isAlreadyExists } from '../infra/kvlock';
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY, HASH_CHAIN_STORAGE_KEY } from '../governance/hashChain';

export const DELETE_TOKEN_KEY = 'ft:delete:token:v1';
export const DELETE_JOB_KEY = 'ft:delete:job:v1';
const TOKEN_MS = 10 * 60_000;
export const POINTER_KEYS = ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1', 'ft:snapshot:seed:v1'] as const;
const PREFIXES = [SNAPSHOT_KEY_PREFIX, CHAIN_ENTRY_PREFIX] as const;
export const BATCH_KEYS = 100;       // at most this many records are deleted per invocation
const PAGE = 25;                      // records per delete batch
const BUDGET_MS = 12_000;             // wall-clock budget per invocation
export const MANIFEST_MAX_KEYS = 1500;      // an authorised deletion names its keys explicitly; more than this is not approved from a preview
export const FINGERPRINT_MAX_PAGES = Math.ceil(MANIFEST_MAX_KEYS / 50) + 1;   // listing pages per prefix; one more than needed proves the limit was exceeded
const MANIFEST_MAX_BYTES = 150_000;   // far below the per-value storage limit
const READ_CHUNK = 50;                // strict point reads issued in parallel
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

/**
 * Hash over the COMPLETE dataset: every snapshot and chain-entry key, the values of the pointers and index, and the chain head. Returns
 * complete=false (and no fingerprint) when the dataset cannot be listed completely within the page and time limits, so a deletion is never
 * approved from a partial view.
 */
async function datasetFingerprint(): Promise<{ complete: boolean; fingerprint: string; snapshotCount: number; manifest: string[] }> {
  const none = { complete: false, fingerprint: '', snapshotCount: 0, manifest: [] as string[] };
  const deadline = Date.now() + BUDGET_MS;
  const h = createHash('sha256');
  let snapshotCount = 0;
  const manifest: string[] = [];
  for (const prefix of PREFIXES) {
    h.update(`[${prefix}]`);
    const { keys, complete } = await listPrefix(prefix, FINGERPRINT_MAX_PAGES);
    if (!complete || Date.now() > deadline) return none;
    const sorted = [...new Set(keys)].sort();
    for (const k of sorted) h.update(`${k}\n`);
    if (prefix === SNAPSHOT_KEY_PREFIX) snapshotCount = sorted.length;
    manifest.push(...sorted);
  }
  if (manifest.length > MANIFEST_MAX_KEYS || Buffer.byteLength(JSON.stringify(manifest), 'utf8') > MANIFEST_MAX_BYTES) return none;
  for (const k of [...POINTER_KEYS, CHAIN_HEAD_KEY]) h.update(`{${k}=${JSON.stringify((await kvs.get(k)) ?? null)}}`);
  return { complete: true, fingerprint: h.digest('hex'), snapshotCount, manifest };
}

/**
 * Strict point reads (kvs.get is strongly consistent; kvs.query is not) of an explicit key list. Returns the keys that are present. This is
 * the only evidence used to decide what to delete and whether the deletion is complete: it does not depend on a query.
 */
async function presentKeys(keys: string[], deadline: number = Number.POSITIVE_INFINITY): Promise<{ present: string[]; complete: boolean }> {
  const present: string[] = [];
  for (let i = 0; i < keys.length; i += READ_CHUNK) {
    if (Date.now() > deadline) return { present, complete: false };
    const chunk = keys.slice(i, i + READ_CHUNK);
    const vals = await Promise.all(chunk.map((k) => kvs.get(k)));
    chunk.forEach((k, j) => { if (vals[j] !== undefined && vals[j] !== null) present.push(k); });
  }
  return { present, complete: true };
}

function newToken(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** Best-effort read of the open deletion job (informational: used by PREVIEW only; never authorises anything). */
async function openJob(): Promise<any | null> {
  const v: any = await kvs.get(DELETE_JOB_KEY);
  return v && typeof v === 'object' && !v.probe ? v : null;
}

/**
 * AUTHORITATIVE job-existence check, to be called while holding the lock. A plain read cannot be trusted to be current, so the answer comes
 * from the one operation the store guarantees to be atomic: creating the job key only if it does not exist. If that succeeds there was no job
 * (the probe record is removed again); if it reports "already exists" a job (or a probe left by an interrupted check) exists. Anything else
 * is an error and the caller must refuse.
 */
async function jobState(): Promise<{ open: boolean; job: any | null }> {
  try {
    await kvs.set(DELETE_JOB_KEY, { probe: true, at: Date.now() }, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { unit: 'MINUTES', value: 5 } });
  } catch (e: any) {
    if (!isAlreadyExists(e)) throw e;
    const v: any = await kvs.get(DELETE_JOB_KEY);
    return { open: true, job: v && typeof v === 'object' && typeof v.jobId === 'string' ? v : null };
  }
  await kvs.delete(DELETE_JOB_KEY);
  return { open: false, job: null };
}

/** True while a deletion job exists. Authoritative; call while holding the lock (evidence collection does). */
export async function deletionInProgress(): Promise<boolean> {
  return (await jobState()).open;
}

/**
 * Invalidates any outstanding confirmation. Evidence collection calls this (while holding the lock) so a confirmation issued for an earlier
 * dataset can never be used after the dataset changed, however fresh or stale the reads of the dataset are.
 */
export async function revokeDeletionConfirmation(): Promise<void> {
  await kvs.set(DELETE_TOKEN_KEY, { revoked: true, at: Date.now() }, { ttl: { unit: 'MINUTES', value: 10 } });
}

/** Operational log: action, outcome code and counts only. Never a token, account identifier, key name or evidence. */
function logCall(action: string, r: any, extra: Record<string, unknown> = {}): any {
  console.log('[FT_DELETE_CALL]', JSON.stringify({ action, ok: !!r?.ok, status: r?.status, reasonCode: r?.reasonCode, deleted: r?.deleted, remaining: r?.remaining, ...extra }));
  return r;
}

/** Completion proof: strict reads of every authorised key, the pointers, the chain head and the legacy chain. No query is involved. */
async function remaining(manifest: string[]): Promise<{ records: number; pointers: number; legacyChain: boolean }> {
  const { present } = await presentKeys(manifest);
  let pointers = 0;
  for (const k of [...POINTER_KEYS, CHAIN_HEAD_KEY]) { const v = await kvs.get(k); if (v !== undefined && v !== null) pointers++; }
  const legacy = await storage.get(HASH_CHAIN_STORAGE_KEY);
  return { records: present.length, pointers, legacyChain: legacy !== undefined && legacy !== null };
}

/** Pointers, history index, chain head and the legacy single-record chain. Retried on every invocation; returns how many deletes failed. */
async function cleanupSingles(): Promise<number> {
  let failed = 0;
  for (const k of [...POINTER_KEYS, CHAIN_HEAD_KEY]) { try { await kvs.delete(k); } catch { failed++; } }
  try { await storage.delete(HASH_CHAIN_STORAGE_KEY); } catch { failed++; }
  return failed;
}

/**
 * One bounded unit of deletion work on the EXACT key list the administrator authorised (job.keys, copied from the confirmed preview).
 * Nothing outside that list is ever deleted, whatever a query returns. Which keys are still present, and the counts reported, come from strict
 * point reads of the storage state after the deletes, so they stay truthful if an earlier invocation was interrupted after deleting but before
 * recording anything. DELETED is reported only when every authorised key, pointer and chain record reads back as absent.
 */
async function runBatch(job: any): Promise<any> {
  const deadline = Date.now() + BUDGET_MS;
  const manifest: string[] = Array.isArray(job.keys) ? job.keys : [];
  let failed = await cleanupSingles();
  const before = await presentKeys(manifest, deadline);
  const take = before.present.slice(0, Math.max(0, BATCH_KEYS - failed));
  for (let i = 0; i < take.length && Date.now() < deadline; i += PAGE) {
    const res: any = await kvs.batchDelete(take.slice(i, i + PAGE).map((key) => ({ key })));
    failed += res?.failedKeys?.length ?? 0;
  }
  const left = await remaining(manifest);
  const total = manifest.length - left.records;
  const leftCount = left.records + left.pointers + (left.legacyChain ? 1 : 0);
  if (leftCount === 0 && failed === 0 && before.complete) {
    try {
      await kvs.delete(DELETE_JOB_KEY);
    } catch {
      console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'FINALISE_FAILED', deleted: total }));
      return { ok: false, status: 'PARTIAL', reasonCode: 'FINALISE_FAILED', deleted: total, remaining: 0, reason: 'The stored evidence is deleted but the deletion could not be closed. Run the deletion again to close it.' };
    }
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'DONE', deleted: total }));
    return { ok: true, status: 'DELETED', deleted: total, remaining: 0, note: 'Storage deletion is processed by Atlassian asynchronously and can take up to 48 hours to complete. Evidence packs you already downloaded are not affected.' };
  }
  if (failed === 0 && leftCount > 0) {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'CONTINUE', deleted: total }));
    return { ok: true, status: 'IN_PROGRESS', deleted: total, remaining: leftCount, reason: 'Deletion is in progress. Continue until it reports DELETED.' };
  }
  console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'PARTIAL', deleted: total, failed }));
  return { ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE', deleted: total, remaining: leftCount, reason: 'Some stored evidence could not be deleted. Run the deletion again to remove the remainder.' };
}

export const handler = async (request: any): Promise<any> => {
  const p = request?.payload ?? request ?? {};
  const action = p.action;
  if (action !== 'PREVIEW' && action !== 'CONFIRM' && action !== 'CONTINUE') return fail('INVALID_INPUT', 'Unsupported request.');
  const adminId = request?.context?.accountId;
  if (typeof adminId !== 'string' || adminId.length === 0) return logCall(action, fail('NO_ADMIN_CONTEXT', 'The administrator could not be identified. Reload and try again.'));
  const nowMs = Date.now();

  if (action === 'CONFIRM' && (typeof p.confirmationToken !== 'string' || !TOKEN_RE.test(p.confirmationToken) || p.typedConfirmation !== CONFIRM_WORD)) {
    return logCall(action, fail('CONFIRMATION_REQUIRED', 'Type DELETE and use the confirmation shown by the preview.'));
  }

  // Every action runs under the shared lock, so it cannot interleave with an evidence collection or another deletion step.
  const lock = await acquireLock(action === 'PREVIEW' ? 'preview' : 'delete');
  if (lock.acquired === false) {
    return logCall(action, lock.reason === 'HELD'
      ? fail('OPERATION_IN_PROGRESS', 'A collection or deletion is running. Wait a minute and try again.')
      : fail('LOCK_UNAVAILABLE', 'The request could not be protected against a concurrent operation. Try again shortly.'));
  }
  try {
    const state = await jobState();      // authoritative

    if (action === 'PREVIEW') {
      if (state.open) return logCall(action, { ok: true, status: 'IN_PROGRESS', reason: 'A deletion is already in progress. Continue it.' });
      const d = await datasetFingerprint();
      if (!d.complete) return logCall(action, fail('DATASET_TOO_LARGE_TO_VERIFY', 'The stored evidence is too large to be verified in one step, so deletion is not offered. Contact support.'));
      const token = newToken();
      await kvs.set(DELETE_TOKEN_KEY, { tokenHash: sha(token), adminId, issuedAtMs: nowMs, expiresAtMs: nowMs + TOKEN_MS, fingerprint: d.fingerprint, keys: d.manifest }, { ttl: { unit: 'MINUTES', value: 10 } });
      return logCall(action, { ok: true, status: 'PREVIEW', snapshotCount: d.snapshotCount, countComplete: true, confirmationToken: token, expiresInMinutes: 10 }, { snapshots: d.snapshotCount, tokenRef: sha(token).slice(0, 8), fingerprintRef: d.fingerprint.slice(0, 8) });
    }

    if (action === 'CONTINUE') {
      // Explicit resume of a job that a confirmed deletion already opened. It cannot start a deletion and takes no token.
      if (!state.open) return logCall(action, fail('NO_DELETION_IN_PROGRESS', 'There is no deletion in progress.'));
      if (!state.job) return logCall(action, fail('DELETION_STATE_UNCERTAIN', 'The state of the deletion could not be confirmed, so nothing was deleted. Try again shortly.'));
      return logCall(action, await runBatch(state.job));
    }

    // CONFIRM. A confirmation can never resume an open job: that is only ever CONTINUE.
    if (state.open) return logCall(action, fail('DELETION_ALREADY_IN_PROGRESS', 'A deletion is already in progress. Select "Resume deletion" to finish it.'));

    // Cheap pre-check on an ordinary read: an obviously wrong token is refused without touching the real one.
    const peek: any = await kvs.get(DELETE_TOKEN_KEY);
    const wantRef = typeof peek?.tokenHash === 'string' ? peek.tokenHash : '';
    const givenHash = sha(p.confirmationToken);
    if (!wantRef || peek?.spent || peek?.revoked || wantRef !== givenHash) {
      return logCall(action, fail('CONFIRMATION_INVALID', 'The confirmation does not match this request, or it has expired or was already used. Start again.'), { tokenRef: givenHash.slice(0, 8), storedRef: wantRef.slice(0, 8) });
    }
    // Authoritative consumption: replace the record with a tombstone and receive what it replaced, atomically. Validation uses THAT value, not
    // a read that might lag, so a replaced, revoked, expired or already used confirmation cannot pass.
    const swapped: any = await kvs.set(DELETE_TOKEN_KEY, { spent: true, at: nowMs }, { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS', returnMetadataFields: [MetadataField.EXPIRE_TIME], ttl: { unit: 'MINUTES', value: 10 } });
    // Structured, content-free observation of what the platform returned (shape and presence only), so a hosted run can show that the previous record and its expiry metadata were returned.
    const diag = { swapShape: swapped === undefined || swapped === null ? 'none' : typeof swapped === 'object' && 'value' in swapped ? 'wrapped' : 'raw', expireMetaReturned: typeof swapped?.expireTime === 'string' };
    const physicallyExpired = typeof swapped?.expireTime === 'string' && Date.parse(swapped.expireTime) <= nowMs;
    const rec = swapped && typeof swapped === 'object' && 'value' in swapped ? swapped.value : swapped;
    const okRec = rec && typeof rec.tokenHash === 'string' && !rec.spent && !rec.revoked && typeof rec.expiresAtMs === 'number' && rec.expiresAtMs > nowMs && !physicallyExpired;
    if (!okRec) return logCall(action, fail('CONFIRMATION_INVALID', 'The confirmation has expired, was replaced or was already used. Start again.'), { tokenRef: givenHash.slice(0, 8), storedRef: String(rec?.tokenHash ?? '').slice(0, 8), ...diag });
    const given = Buffer.from(givenHash, 'hex');
    const want = Buffer.from(String(rec.tokenHash), 'hex');
    if (given.length !== want.length || !timingSafeEqual(given, want) || rec.adminId !== adminId) return logCall(action, fail('CONFIRMATION_INVALID', 'The confirmation does not match this request. Start again.'), { tokenRef: givenHash.slice(0, 8), storedRef: String(rec.tokenHash).slice(0, 8), ...diag });

    const d = await datasetFingerprint();
    if (!d.complete) return logCall(action, fail('DATASET_TOO_LARGE_TO_VERIFY', 'The stored evidence could not be verified completely, so nothing was deleted.'));
    if (d.fingerprint !== rec.fingerprint) return logCall(action, fail('CONFIRMATION_STALE', 'The stored evidence changed after the preview. Review it again before deleting.'), { fingerprintRef: d.fingerprint.slice(0, 8), storedFingerprintRef: String(rec.fingerprint).slice(0, 8), ...diag });

    if (!Array.isArray(rec.keys) || !rec.keys.every((k: unknown) => typeof k === 'string')) return logCall(action, fail('CONFIRMATION_INVALID', 'The confirmation is not valid. Start again.'));
    // The authorised key list is the one the administrator was shown, and it must equal what is stored now (the fingerprint covers both).
    const job = { jobId: newToken(), startedAtMs: nowMs, adminId, fingerprintRef: d.fingerprint.slice(0, 16), keys: rec.keys };
    try {
      await kvs.set(DELETE_JOB_KEY, job, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { unit: 'DAYS', value: 90 } });
    } catch (e: any) {
      // The probe key was removed above, so a conflict means another job appeared: never continue it from here.
      return logCall(action, fail(isAlreadyExists(e) ? 'DELETION_ALREADY_IN_PROGRESS' : 'DELETE_NOT_STARTED', isAlreadyExists(e) ? 'A deletion is already in progress. Select "Resume deletion" to finish it.' : 'The deletion could not be started and nothing was deleted. Start again.'));
    }
    return logCall(action, { ...(await runBatch(job)), jobStarted: true }, { ...diag, authorisedKeys: rec.keys.length });   // retries the pointer, index, head and legacy-chain cleanup as its first step
  } finally {
    await releaseLock(lock.owner);
  }
};
