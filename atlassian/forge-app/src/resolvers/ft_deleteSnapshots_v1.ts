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
 * Stored temporarily: the confirmation record and the deletion-job record contain the authorised key list (storage keys and content hashes, no evidence content). NEITHER
 * stores an account id: the confirmation is bound to the administrator by a hash over the random confirmation secret and the account id (see bindHash), the job record
 * has no administrator field. The confirmation record expires after 10 minutes and is overwritten by a tombstone when used; the job record is deleted when the deletion
 * completes. The lock record contains no account id. Nothing but outcome codes, counts and short hash references is logged.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { kvs, MetadataField, WhereConditions, Filter, FilterConditions } from '@forge/kvs';
import { SNAPSHOT_KEY_PREFIX } from '../infra/retention';
import { acquireLock, releaseLock, isAlreadyExists, DELETE_JOB_KEY } from '../infra/kvlock';
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY, HASH_CHAIN_STORAGE_KEY, chainEntryKey } from '../governance/hashChain';
import { buildEnterpriseRuntime, deleteEnterpriseStep, previewEnterprise, type EnterpriseAuthorisation, type EnterprisePreview } from '../infra/enterprise/deletionWiring';
import { KEY_FAMILIES } from '../domain/enterprise/storageKeys';
import { enumeratePopulation, countAuthorisedRunKeys, RECEIPT_SCOPE_NOTES } from '../infra/enterprise/deletionVerification';
import { buildCompleteDeletionReceipt, buildSelectiveDeletionReceipt, type PopulationCounts } from '../domain/enterprise/deletionReceipt';

/** R66: the enterprise key families (every registered governance family plus the ftjob entity) are deleted by ONE extra stage (infra/enterprise/deletionWiring.ts) after the legacy keys; the legacy protocol and responses are unchanged when no enterprise data exists. */
const ENTERPRISE_BATCH_KEYS = 100;
const enterpriseRuntime = () => buildEnterpriseRuntime({ kvs, WhereConditions, MetadataField, Filter, FilterConditions });
const RUN_MANIFEST_CHAIN_PREFIX = KEY_FAMILIES.RUN_MANIFEST.prefix;

export const DELETE_TOKEN_KEY = 'ft:delete:token:v1';
export const DELETE_PROGRESS_KEY = 'ft:delete:progress:v1';
export { DELETE_JOB_KEY };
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
/** Atlassian hosted-storage lifecycle (documented): data an app deletes is removed from primary storage and can no longer be read by the app; Atlassian keeps a soft-deleted copy and backups and destroys them on its own retention schedule. */
const PLATFORM_NOTE = 'The evidence is deleted from this app and can no longer be read here. Atlassian keeps soft-deleted copies and backups of deleted storage records and destroys them on its own retention schedule, which this app cannot shorten. Evidence packs you already downloaded are not affected.';
const TOKEN_RE = /^[0-9a-f]{32}$/;

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
/**
 * Binds a confirmation to the administrator who reviewed it WITHOUT storing the administrator's account id. What is stored is a hash over the
 * random 128-bit confirmation secret AND the account id; it cannot be reversed or checked without that secret, which only the administrator's
 * browser holds, and the record lives at most 10 minutes (then it is overwritten by a tombstone or expires). A different administrator, or the
 * same token with another account, produces a different hash and is refused. No account id is written to storage or to logs.
 */
const bindHash = (token: string, adminId: string) => sha(`ft-confirm-binding:v1:${token}:${adminId}`);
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

const SNAPSHOT_ID_RE = /^ft:snapshot:governance:\d+$/;
const h16 = (v: unknown) => sha(JSON.stringify(v ?? null)).slice(0, 16);
export const TRANCHE_CHAIN_ENTRIES = Math.floor(MANIFEST_MAX_KEYS / 2);   // a tranche covers at most this many collections (each is one chain entry plus one snapshot)

/** Strict point reads of a key list in parallel chunks: the present keys with a hash of the value each holds now (and, for `keep`, the value). */
async function readPresent(keys: string[], deadline: number = Number.POSITIVE_INFINITY, keep: (k: string) => boolean = () => false, known?: Map<string, string>): Promise<{ present: Map<string, string>; values: Map<string, any>; complete: boolean }> {
  const present = new Map<string, string>(); const values = new Map<string, any>();
  // `known` are keys this same invocation has JUST read strictly (their hashes): they are not read a second time, which keeps the per-minute read quota in reach.
  if (known) { keys = keys.filter((k) => { const h = known.get(k); if (h !== undefined) present.set(k, h); return h === undefined; }); }
  for (let i = 0; i < keys.length; i += READ_CHUNK) {
    if (Date.now() > deadline) return { present, values, complete: false };
    const chunk = keys.slice(i, i + READ_CHUNK);
    const vals = await Promise.all(chunk.map((k) => kvs.get(k)));
    chunk.forEach((k, j) => { if (vals[j] !== undefined && vals[j] !== null) { present.set(k, h16(vals[j])); if (keep(k)) values.set(k, vals[j]); } });
  }
  return { present, values, complete: true };
}
const presentWithHash = async (keys: string[], deadline?: number) => { const r = await readPresent(keys, deadline); return { present: r.present, complete: r.complete }; };

interface Membership { head: any | null; chainKeys: string[]; chainHashes: Map<string, string>; registered: Set<string>; unregisteredChain: number; named: Set<string> }
/**
 * AUTHORITATIVE membership from strictly read records, independent of any query: every chain entry from the chain head back (plus the two
 * indices an interrupted append leaves beyond the head) is read, and the snapshot key each entry registers is collected. Snapshots named by
 * the history index or the latest pointers are collected too. `unregisteredChain` counts entries written by earlier versions, which register no
 * snapshot key, so the snapshots of such a dataset cannot be proven complete.
 */
async function membership(fromIndex?: number, toIndex?: number): Promise<Membership> {
  const head: any = await kvs.get(CHAIN_HEAD_KEY);
  const named = new Set<string>(); const registered = new Set<string>(); const chainKeys: string[] = []; const chainHashes = new Map<string, string>(); let unregisteredChain = 0;
  const idx: any = await kvs.get('ft:snapshot:index:v1');
  for (const e of Array.isArray(idx?.entries) ? idx.entries : []) if (typeof e?.snapshotId === 'string' && SNAPSHOT_ID_RE.test(e.snapshotId)) named.add(e.snapshotId);
  for (const k of ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance']) { const v: any = await kvs.get(k); if (typeof v?.snapshotId === 'string' && SNAPSHOT_ID_RE.test(v.snapshotId)) named.add(v.snapshotId); }
  if (Number.isInteger(head?.lastIndex) && head.lastIndex >= 0) {
    const from = fromIndex ?? Math.max(0, head.lastIndex - MANIFEST_MAX_KEYS); const to = toIndex ?? head.lastIndex + 2;
    const probe: string[] = []; for (let i = from; i <= to; i++) probe.push(chainEntryKey(i));
    const r = await readPresent(probe, Number.POSITIVE_INFINITY, () => true);
    for (const [k, v] of r.values) { chainKeys.push(k); chainHashes.set(k, r.present.get(k) as string); if (typeof v?.snapshotKey === 'string' && SNAPSHOT_ID_RE.test(v.snapshotKey)) registered.add(v.snapshotKey); else if (v?.kind === 'RUN_MANIFEST' && typeof v?.snapshotKey === 'string' && v.snapshotKey.startsWith(RUN_MANIFEST_CHAIN_PREFIX)) { /* a run-manifest registration: covered by the enterprise stage's run list, not an unregistered legacy entry */ } else unregisteredChain++; }
  }
  return { head: head ?? null, chainKeys, chainHashes, registered, unregisteredChain, named };
}

interface Dataset {
  complete: boolean; fingerprint: string; snapshotCount: number; keys: string[]; hashes: string[]; ptr: Record<string, string | null>; legacy: string | null;
  mode: 'FULL' | 'TRANCHE'; completeness: 'PROVEN' | 'IDENTIFIED_ONLY'; range: { from: number; to: number } | null; moreCollections: number;
  enterprise?: EnterprisePreview | null;
}
const NONE: Dataset = { complete: false, fingerprint: '', snapshotCount: 0, keys: [], hashes: [], ptr: {}, legacy: null, mode: 'FULL', completeness: 'IDENTIFIED_ONLY', range: null, moreCollections: 0 };

/**
 * The oldest TRANCHE_CHAIN_ENTRIES collections, for a dataset too large to authorise in one step: their chain entries and the snapshots those
 * entries register, each bound to its current content. Pointers, history index, chain head and the legacy chain are NOT part of a tranche; they
 * are removed by the final, ordinary deletion once the dataset is small enough to be authorised whole. The oldest live chain index is found by
 * bisection on strict reads (entries below it have been removed, entries at or above it are present).
 */
async function buildTranche(deadline: number): Promise<Dataset> {
  const head: any = await kvs.get(CHAIN_HEAD_KEY);
  if (!Number.isInteger(head?.lastIndex) || head.lastIndex < 0) return NONE;
  const present = async (i: number) => (await kvs.get(chainEntryKey(i))) !== undefined;
  let lo = 0, hi = head.lastIndex;
  while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (await present(mid)) hi = mid; else lo = mid + 1; }
  if (!(await present(lo))) return NONE;
  const to = Math.min(head.lastIndex, lo + TRANCHE_CHAIN_ENTRIES - 1);
  const m = await membership(lo, to);
  const candidates = new Set<string>([...m.chainKeys, ...m.registered]);
  const r = await readPresent([...candidates].sort(), deadline, undefined, m.chainHashes);
  if (!r.complete) return NONE;
  const keys = [...r.present.keys()].sort(); const hashes = keys.map((k) => r.present.get(k) as string);
  if (keys.length === 0 || keys.length > MANIFEST_MAX_KEYS || Buffer.byteLength(JSON.stringify([keys, hashes]), 'utf8') > MANIFEST_MAX_BYTES) return NONE;
  const fingerprint = sha(JSON.stringify(['TRANCHE', lo, to, keys, hashes]));
  return { complete: true, fingerprint, snapshotCount: keys.filter((k) => k.startsWith(SNAPSHOT_KEY_PREFIX)).length, keys, hashes, ptr: {}, legacy: null, mode: 'TRANCHE', completeness: 'IDENTIFIED_ONLY', range: { from: lo, to }, moreCollections: Math.max(0, head.lastIndex - to) };
}

/**
 * The COMPLETE authorisable dataset: the union of what the (eventually consistent) query lists and what strictly read membership names, each
 * confirmed present by a strict read and bound to the exact value it holds now. Single records (pointers, index, chain head, legacy chain) are
 * bound by value hash too. A dataset larger than one authorisation can cover is handled as a tranche (the oldest collections) instead.
 * completeness is PROVEN only when every stored snapshot is registered by a chain entry and no legacy record exists; otherwise the deletion
 * can only ever claim the records it identified.
 */
async function buildDataset(): Promise<Dataset> {
  const deadline = Date.now() + BUDGET_MS;
  const candidates = new Set<string>(); let listingComplete = true;
  for (const prefix of PREFIXES) {
    const { keys, complete } = await listPrefix(prefix, FINGERPRINT_MAX_PAGES);
    if (!complete) listingComplete = false;
    keys.forEach((k) => candidates.add(k));
  }
  if (!listingComplete || candidates.size > MANIFEST_MAX_KEYS + 50) return buildTranche(deadline);
  const m = await membership();
  m.named.forEach((k) => candidates.add(k)); m.registered.forEach((k) => candidates.add(k)); m.chainKeys.forEach((k) => candidates.add(k));
  if (candidates.size > MANIFEST_MAX_KEYS + 50) return buildTranche(deadline);
  const all = [...candidates].sort();
  const { present, complete } = await readPresent(all, deadline, undefined, m.chainHashes);
  if (!complete) return NONE;
  const keys = [...present.keys()].sort();
  const hashes = keys.map((k) => present.get(k) as string);
  if (keys.length > MANIFEST_MAX_KEYS || Buffer.byteLength(JSON.stringify([keys, hashes]), 'utf8') > MANIFEST_MAX_BYTES) return buildTranche(deadline);
  const ptr: Record<string, string | null> = {};
  for (const k of [...POINTER_KEYS, CHAIN_HEAD_KEY]) { const v = await kvs.get(k); ptr[k] = v === undefined || v === null ? null : h16(v); }
  const lg = await kvs.get(HASH_CHAIN_STORAGE_KEY);
  const legacy = lg === undefined || lg === null ? null : h16(lg);
  const snapshotKeys = keys.filter((k) => k.startsWith(SNAPSHOT_KEY_PREFIX));
  const chainPresent = keys.some((k) => k.startsWith(CHAIN_ENTRY_PREFIX));
  const enterprise = await previewEnterprise(enterpriseRuntime());
  const completeness: Dataset['completeness'] = snapshotKeys.every((k) => m.registered.has(k)) && m.unregisteredChain === 0 && legacy === null && (!chainPresent || m.head !== null) && (!enterprise || enterprise.auth.entityListing) ? 'PROVEN' : 'IDENTIFIED_ONLY';
  const fingerprint = sha(JSON.stringify(enterprise ? ['FULL', keys, hashes, ptr, legacy, completeness, enterprise.auth.fingerprint] : ['FULL', keys, hashes, ptr, legacy, completeness]));
  return { complete: true, fingerprint, snapshotCount: snapshotKeys.length, keys, hashes, ptr, legacy, mode: 'FULL', completeness, range: null, moreCollections: 0, ...(enterprise ? { enterprise } : {}) };
}

function newToken(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * Job-existence check, to be called while holding the lock. kvs.get is strictly consistent (documented), and the job record is created only by
 * create-if-absent, so a strict read is authoritative. No probe record is written: a probe left behind by an interrupted check would carry a TTL
 * and, as an expired-but-unswept key, would block create-if-absent (and so every collection) for up to the documented 48 hours.
 */
async function jobState(): Promise<{ open: boolean; job: any | null }> {
  const v: any = await kvs.get(DELETE_JOB_KEY);
  if (v === undefined || v === null) return { open: false, job: null };
  return { open: true, job: typeof v === 'object' && typeof v.jobId === 'string' ? v : null };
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

/** Deletes `key` only if it still holds exactly the value that was authorised (or is already absent). Returns what happened. */
async function deleteIfAuthorised(key: string, authorisedHash: string | null | undefined): Promise<'GONE' | 'DELETED' | 'CHANGED' | 'FAILED'> {
  const v = await kvs.get(key);
  if (v === undefined || v === null) return 'GONE';
  if (authorisedHash == null || h16(v) !== authorisedHash) return 'CHANGED';
  try { await kvs.delete(key); return 'DELETED'; } catch { return 'FAILED'; }
}

/**
 * One bounded unit of deletion work on the EXACT records the administrator authorised: each key AND the value it held at the preview.
 *  - Every destructive step re-reads the target strictly and deletes it only if it still holds the authorised value. A record that was
 *    recreated or changed since is outside the authorisation: it is kept and reported, never deleted.
 *  - Derived single records (latest pointers, history index) are deleted only when they still hold the authorised value. The chain head and
 *    the legacy chain are deleted LAST, only when every authorised record is gone and no chain record survives, so a survivor is never left
 *    without its head (which would make the chain inconsistent).
 *  - Counts and completion come from strict reads, so they stay truthful after an interrupted invocation. DELETED means every authorised
 *    record, pointer, head and legacy record reads back as absent AND no record outside the authorisation remains; otherwise the result is
 *    IN_PROGRESS, PARTIAL or RECORDS_OUTSIDE_AUTHORISATION, never a claim that everything was deleted.
 */
async function runBatchCore(job: any): Promise<any> {
  const deadline = Date.now() + BUDGET_MS;
  const keys: string[] = job.keys;
  const hashes: string[] = job.hashes;
  const ptr: Record<string, string | null> = job.ptr ?? {};
  let failed = 0;
  const kept = new Set<string>();                       // authorised-by-key but changed since: outside the authorisation
  const tranche = job.mode === 'TRANCHE';
  if (!tranche) for (const k of POINTER_KEYS) { const r = await deleteIfAuthorised(k, ptr[k]); if (r === 'FAILED') failed++; if (r === 'CHANGED') kept.add(k); }

  // Work through the authorised list from a persisted cursor, so each invocation reads only the next slice (the read quota is per minute);
  // the whole list is verified once, at the end. The cursor lives in its own small record bound to this job id: losing it only repeats reads.
  const prog: any = await kvs.get(DELETE_PROGRESS_KEY);
  let next = prog && prog.jobId === job.jobId && Number.isInteger(prog.next) && prog.next >= 0 && prog.next <= keys.length ? prog.next : 0;
  const todo: string[] = [];
  let complete = true;
  while (next < keys.length && todo.length < BATCH_KEYS - failed) {
    if (Date.now() > deadline) { complete = false; break; }
    const chunk = keys.slice(next, next + Math.min(READ_CHUNK, BATCH_KEYS - failed - todo.length));
    const got = await presentWithHash(chunk, deadline);
    if (!got.complete) { complete = false; break; }
    chunk.forEach((k, j) => { const h = got.present.get(k); if (h === undefined) return; if (h === hashes[next + j]) todo.push(k); else kept.add(k); });
    next += chunk.length;
  }
  for (let i = 0; i < todo.length; i += PAGE) {
    const res: any = await kvs.batchDelete(todo.slice(i, i + PAGE).map((key) => ({ key })));
    failed += res?.failedKeys?.length ?? 0;
  }
  const verifyTodo = await presentWithHash(todo);
  const survived = todo.filter((k) => verifyTodo.present.has(k));
  if (survived.length > 0 && failed === 0) failed += survived.length;
  if (failed === 0 && complete) { try { await kvs.set(DELETE_PROGRESS_KEY, { jobId: job.jobId, next, ...(prog && prog.jobId === job.jobId && Number.isInteger(prog.edeleted) ? { edeleted: prog.edeleted } : {}) }, { ttl: { unit: 'DAYS', value: 90 } }); } catch { /* AUDIT-ALLOW: the resume cursor is an optimisation only; a missed write means the next run rescans the keys */ } }
  else next = Math.max(0, next - todo.length);          // a failed batch is rescanned next time (its keys are re-read)
  const atEnd = next >= keys.length && failed === 0 && complete;
  // The end of the list: verify the WHOLE authorised list once (strict reads), so nothing recreated or surviving behind the cursor is missed.
  const after = atEnd ? await presentWithHash(keys) : { present: new Map<string, string>(), complete: true };
  const stillAuthorised: string[] = []; let changed = 0;
  if (atEnd) keys.forEach((k, i) => { const h = after.present.get(k); if (h === undefined) return; if (h === hashes[i]) stillAuthorised.push(k); else { changed++; kept.add(k); } });
  const total = atEnd ? keys.length - stillAuthorised.length - changed : Math.max(0, next - kept.size);
  const remainingKeys = atEnd ? stillAuthorised.length : keys.length - next;

  const pointersLeft: string[] = [];
  if (!tranche) for (const k of POINTER_KEYS) { if ((await kvs.get(k)) !== undefined) pointersLeft.push(k); }
  const progress = () => ({ deleted: total, remaining: remainingKeys + pointersLeft.length });

  if (failed > 0) {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'PARTIAL', deleted: total, failed }));
    return { ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE', ...progress(), reason: 'Some stored evidence could not be deleted. Run the deletion again to remove the remainder.' };
  }
  if (!atEnd || stillAuthorised.length > 0 || pointersLeft.some((k) => !kept.has(k))) {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'CONTINUE', deleted: total }));
    return { ok: true, status: 'IN_PROGRESS', ...progress(), reason: 'Deletion is in progress. Continue until it reports DELETED.' };
  }

  if (tranche) {
    // A tranche removes only its own records: no pointers, head or legacy chain, and no survivor sweep (the rest of the dataset is meant to remain).
    try { await kvs.delete(DELETE_PROGRESS_KEY); } catch { /* AUDIT-ALLOW: progress key is bound to the job id and harmless if left; closure failure is detected on the job-key delete that follows */ }
    try { await kvs.delete(DELETE_JOB_KEY); } catch {
      return { ok: false, status: 'PARTIAL', reasonCode: 'FINALISE_FAILED', deleted: total, remaining: 0, reason: 'This part of the evidence is deleted but the deletion could not be closed. Run the deletion again to close it.' };
    }
    if (kept.size > 0) return { ok: false, status: 'PARTIAL', reasonCode: 'RECORDS_OUTSIDE_AUTHORISATION', deleted: total, remaining: kept.size, reason: `${kept.size} stored record(s) changed after you reviewed them and were kept. Review again to see the rest.` };
    const hd: any = await kvs.get(CHAIN_HEAD_KEY);
    const moreCollections = Number.isInteger(hd?.lastIndex) ? Math.max(0, hd.lastIndex - (job.range?.to ?? 0)) : 0;
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'TRANCHE_DONE', deleted: total, moreCollections }));
    return { ok: true, status: 'TRANCHE_DELETED', deleted: total, remaining: 0, moreCollections, reason: `The oldest part of the stored evidence is deleted (${total} records). ${moreCollections} more collection(s) remain: select "Review what will be deleted" again to continue until everything is deleted.` };
  }

  // R66 enterprise stage: runs only when the confirmation authorised enterprise data (job.enterprise); a legacy-only installation never reaches it.
  let edel = 0; let enterpriseProven = true;
  if (job.enterprise) {
    const step = await deleteEnterpriseStep(enterpriseRuntime(), job.enterprise as EnterpriseAuthorisation, { maxKeys: ENTERPRISE_BATCH_KEYS });
    const prog2: any = await kvs.get(DELETE_PROGRESS_KEY);
    edel = (prog2 && prog2.jobId === job.jobId && Number.isInteger(prog2.edeleted) ? prog2.edeleted : 0) + step.deleted;
    await kvs.set(DELETE_PROGRESS_KEY, { jobId: job.jobId, next: keys.length, edeleted: edel }, { ttl: { unit: 'DAYS', value: 90 } });
    if (!step.done) {
      console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'ENTERPRISE_CONTINUE', deleted: total + edel }));
      return { ok: true, status: 'IN_PROGRESS', deleted: total + edel, remaining: Math.max(1, step.remaining.length), enterprise: { deleted: edel, done: false }, reason: 'Deletion is in progress. Continue until it reports DELETED.' };
    }
    enterpriseProven = step.proven;
    if ((job.enterprise as EnterpriseAuthorisation).mode === 'TRANCHE') {
      // A tranche removes the oldest authorised runs only; installation-level enterprise records and the legacy single records are removed by the final, ordinary round.
      try { await kvs.delete(DELETE_PROGRESS_KEY); await kvs.delete(DELETE_JOB_KEY); } catch (closeErr) {
        console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'FINALISE_FAILED', deleted: total + edel, code: (closeErr as { code?: unknown })?.code ?? 'ERROR' }));
        return { ok: false, status: 'PARTIAL', reasonCode: 'FINALISE_FAILED', deleted: total + edel, remaining: 0, reason: 'This part of the evidence is deleted but the deletion could not be closed. Run the deletion again to close it.' };
      }
      const more = (job.enterprise as EnterpriseAuthorisation).moreRuns;
      return { ok: true, status: 'TRANCHE_DELETED', deleted: total + edel, remaining: 0, moreCollections: more, enterprise: { deleted: edel, done: true }, reason: `The oldest part of the stored enterprise evidence is deleted (${edel} records). ${more} more run(s) remain: select "Review what will be deleted" again to continue until everything is deleted.` };
    }
  }
  // Everything authorised by key is gone. Look for records that survive outside the authorisation (strict membership plus a query sweep).
  const known = new Set(keys);
  const sweep = new Set<string>();
  const mm = await membership();
  for (const k of [...mm.chainKeys, ...mm.registered, ...mm.named]) if (!known.has(k)) sweep.add(k);
  for (const pf of PREFIXES) for (const k of (await listPrefix(pf, FINGERPRINT_MAX_PAGES)).keys) if (!known.has(k)) sweep.add(k);
  const survivors = (await presentWithHash([...sweep])).present;
  survivors.forEach((_h, k) => kept.add(k));
  const chainSurvives = [...kept].some((k) => k.startsWith(CHAIN_ENTRY_PREFIX));
  if (!chainSurvives) {
    const hr = await deleteIfAuthorised(CHAIN_HEAD_KEY, ptr[CHAIN_HEAD_KEY]); if (hr === 'FAILED') failed++; if (hr === 'CHANGED') kept.add(CHAIN_HEAD_KEY);
    const lg = await kvs.get(HASH_CHAIN_STORAGE_KEY);
    if (lg !== undefined && lg !== null) {
      if (job.legacy != null && h16(lg) === job.legacy) { try { await kvs.delete(HASH_CHAIN_STORAGE_KEY); } catch { failed++; } } else kept.add(HASH_CHAIN_STORAGE_KEY);
    }
  }
  if (failed > 0) {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'PARTIAL', deleted: total, failed }));
    return { ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE', deleted: total + edel, remaining: 1, reason: 'Some stored evidence could not be deleted. Run the deletion again to remove the remainder.' };
  }
  try { await kvs.delete(DELETE_PROGRESS_KEY); } catch { /* AUDIT-ALLOW: progress key is bound to the job id and harmless if left; closure failure is detected on the job-key delete that follows */ }
  try { await kvs.delete(DELETE_JOB_KEY); } catch {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'FINALISE_FAILED', deleted: total }));
    return { ok: false, status: 'PARTIAL', reasonCode: 'FINALISE_FAILED', deleted: total + edel, remaining: kept.size, reason: 'The authorised evidence is deleted but the deletion could not be closed. Run the deletion again to close it.' };
  }
  if (kept.size > 0) {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'OUTSIDE_AUTHORISATION', deleted: total, outside: kept.size }));
    return { ok: false, status: 'PARTIAL', reasonCode: 'RECORDS_OUTSIDE_AUTHORISATION', deleted: total + edel, remaining: kept.size, reason: `${kept.size} stored record(s) were not part of what you authorised, or changed after you reviewed it, and were kept. The authorised evidence is deleted. Review again to see and delete the rest.` };
  }
  console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'DONE', deleted: total, completeness: job.completeness }));
  if (job.completeness !== 'PROVEN' || !enterpriseProven) {
    // Records written by earlier versions are not registered anywhere, so only the records that were identified can be claimed.
    return { ok: true, status: 'DELETED_IDENTIFIED', reasonCode: 'LEGACY_RECORDS_NOT_PROVEN', deleted: total + edel, remaining: 0, completeness: 'IDENTIFIED_ONLY', ...(job.enterprise ? { enterprise: { deleted: edel, done: true } } : {}), reason: `${total + edel} stored records were identified and deleted. This evidence includes records created by an earlier version that are not registered anywhere, so it cannot be proven that nothing older remains. Review again: anything still stored will be listed and can be deleted.`, note: PLATFORM_NOTE };
  }
  return { ok: true, status: 'DELETED', deleted: total + edel, remaining: 0, completeness: 'PROVEN', ...(job.enterprise ? { enterprise: { deleted: edel, done: true } } : {}), note: PLATFORM_NOTE };
}

/**
 * R76 deletion receipt. After a TERMINAL result (the job record is already closed) the storage population is re-enumerated independently and a privacy-safe receipt (counts only,
 * content-hashed) is RETURNED to the authorised caller; it is never stored. DELETED is only claimed when the re-enumeration finds every family empty: otherwise the result is
 * downgraded to DELETED_IDENTIFIED with the reason, and the receipt lists the families that remain or could not be enumerated. The before-counts travel in the confirmation and job
 * records (counts only, no keys), which already exist and are deleted when the job closes.
 */
async function runBatch(job: any): Promise<any> {
  const r = await runBatchCore(job);
  if (!r || r.ok !== true || !['DELETED', 'DELETED_IDENTIFIED', 'TRANCHE_DELETED'].includes(r.status)) return r;
  const tranche = r.status === 'TRANCHE_DELETED';
  if (tranche && !job.enterprise) return r;   // a legacy-only tranche authorises individual legacy keys: no population-level receipt is offered for it
  try {
    const rt = enterpriseRuntime();
    const before: PopulationCounts = { families: job.receiptBefore && typeof job.receiptBefore === 'object' ? job.receiptBefore : {} };
    const after = await enumeratePopulation(rt, { verifyListed: true });
    const receipt = tranche
      ? buildSelectiveDeletionReceipt({ before, after, authorisedRunCount: job.enterprise.runIds.length, runsStillToDelete: Number(job.enterprise.moreRuns) || 0, authorisedKeysRemaining: await countAuthorisedRunKeys(rt, job.enterprise), nowMs: Date.now(), scopeNotes: [...RECEIPT_SCOPE_NOTES] })
      : buildCompleteDeletionReceipt({ before, after, nowMs: Date.now(), scopeNotes: [...RECEIPT_SCOPE_NOTES] });
    if (!tranche && receipt.result !== 'ALL_ENUMERATED_FAMILIES_EMPTY' && r.status === 'DELETED') {
      return { ...r, status: 'DELETED_IDENTIFIED', reasonCode: 'POST_DELETION_VERIFICATION_INCOMPLETE', completeness: 'IDENTIFIED_ONLY', receipt, reason: 'The authorised evidence was deleted, but the independent check afterwards found records that remain, were written during the deletion, or could not be listed (see the receipt). Review again and delete the rest; complete deletion is not claimed.' };
    }
    return { ...r, receipt };
  } catch {
    return r.status === 'DELETED' ? { ...r, status: 'DELETED_IDENTIFIED', reasonCode: 'POST_DELETION_VERIFICATION_UNAVAILABLE', completeness: 'IDENTIFIED_ONLY', reason: 'The authorised evidence was deleted, but the independent check afterwards could not run, so complete deletion is not claimed. Review again to confirm.' } : r;
  }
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
      const d = await buildDataset();
      if (!d.complete) return logCall(action, fail('DATASET_TOO_LARGE_TO_VERIFY', 'The stored evidence could not be enumerated completely enough to authorise a deletion, so none is offered. Try again shortly; nothing was changed.'));
      const token = newToken();
      const receiptBefore = (await enumeratePopulation(enterpriseRuntime())).families;
      await kvs.set(DELETE_TOKEN_KEY, { receiptBefore, tokenHash: bindHash(token, adminId), issuedAtMs: nowMs, expiresAtMs: nowMs + TOKEN_MS, fingerprint: d.fingerprint, keys: d.keys, hashes: d.hashes, ptr: d.ptr, legacy: d.legacy, mode: d.mode, completeness: d.completeness, range: d.range, ...(d.enterprise ? { enterprise: d.enterprise.auth } : {}) }, { ttl: { unit: 'MINUTES', value: 10 } });
      return logCall(action, { ok: true, status: 'PREVIEW', snapshotCount: d.snapshotCount, countComplete: true, mode: d.mode, completeness: d.completeness, moreCollections: d.moreCollections, ...(d.enterprise ? { enterprise: { runCount: d.enterprise.runCount, keyCount: d.enterprise.keyCount, moreRuns: d.enterprise.moreRuns, mode: d.enterprise.auth.mode } } : {}), confirmationToken: token, expiresInMinutes: 10 }, { snapshots: d.snapshotCount, tokenRef: bindHash(token, adminId).slice(0, 8), fingerprintRef: d.fingerprint.slice(0, 8) });
    }

    if (action === 'CONTINUE') {
      // Explicit resume of a job that a confirmed deletion already opened. It cannot start a deletion and takes no token.
      if (!state.open) return logCall(action, fail('NO_DELETION_IN_PROGRESS', 'There is no deletion in progress.'));
      if (state.job && !Array.isArray(state.job.keys)) {
        // A job record written before authorised key lists existed carries no authorisation to delete anything. It is closed without deleting.
        await kvs.delete(DELETE_JOB_KEY);
        return logCall(action, fail('DELETION_JOB_UNUSABLE', 'The earlier deletion record held no authorised list, so nothing was deleted and it was closed. Review again to start a new deletion.'));
      }
      if (!state.job) return logCall(action, fail('DELETION_STATE_UNCERTAIN', 'The state of the deletion could not be confirmed, so nothing was deleted. Try again shortly.'));
      return logCall(action, await runBatch(state.job));
    }

    // CONFIRM. A confirmation can never resume an open job: that is only ever CONTINUE.
    if (state.open) return logCall(action, fail('DELETION_ALREADY_IN_PROGRESS', 'A deletion is already in progress. Select "Resume deletion" to finish it.'));

    // Cheap pre-check on an ordinary read: an obviously wrong token is refused without touching the real one.
    const peek: any = await kvs.get(DELETE_TOKEN_KEY);
    const wantRef = typeof peek?.tokenHash === 'string' ? peek.tokenHash : '';
    const givenHash = bindHash(p.confirmationToken, adminId);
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
    if (given.length !== want.length || !timingSafeEqual(given, want) ) return logCall(action, fail('CONFIRMATION_INVALID', 'The confirmation does not match this request. Start again.'), { tokenRef: givenHash.slice(0, 8), storedRef: String(rec.tokenHash).slice(0, 8), ...diag });

    const d = await buildDataset();
    if (!d.complete) return logCall(action, fail('DATASET_TOO_LARGE_TO_VERIFY', 'The stored evidence could not be enumerated completely enough to confirm, so nothing was deleted.'));
    if (d.fingerprint !== rec.fingerprint) return logCall(action, fail('CONFIRMATION_STALE', 'The stored evidence changed after the preview. Review it again before deleting.'), { fingerprintRef: d.fingerprint.slice(0, 8), storedFingerprintRef: String(rec.fingerprint).slice(0, 8), ...diag });

    if (!Array.isArray(rec.keys) || !rec.keys.every((k: unknown) => typeof k === 'string') || !Array.isArray(rec.hashes) || rec.hashes.length !== rec.keys.length) return logCall(action, fail('CONFIRMATION_INVALID', 'The confirmation is not valid. Start again.'));
    // The authorised key list is the one the administrator was shown, and it must equal what is stored now (the fingerprint covers both).
    const job = { jobId: newToken(), startedAtMs: nowMs, fingerprintRef: d.fingerprint.slice(0, 16), keys: rec.keys, hashes: rec.hashes, ptr: rec.ptr ?? {}, legacy: rec.legacy ?? null, mode: rec.mode === 'TRANCHE' ? 'TRANCHE' : 'FULL', completeness: rec.completeness === 'PROVEN' ? 'PROVEN' : 'IDENTIFIED_ONLY', range: rec.range ?? null, ...(rec.receiptBefore && typeof rec.receiptBefore === 'object' ? { receiptBefore: rec.receiptBefore } : {}), ...(rec.enterprise && Array.isArray(rec.enterprise.runIds) ? { enterprise: rec.enterprise } : {}) };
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
