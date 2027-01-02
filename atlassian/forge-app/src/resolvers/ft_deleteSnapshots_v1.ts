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
import { buildCompleteDeletionReceipt, buildSelectiveDeletionReceipt, signDeletionReceipt, type DeletionReceipt, type PopulationCounts, type VerificationBlock } from '../domain/enterprise/deletionReceipt';
import { deletionStateOf, DEFAULT_SETTLE_MS, MAX_VERIFY_ATTEMPTS, type DeletionPhase } from '../domain/enterprise/deletionCoverage';
import { DeletedKeyManifest } from '../infra/enterprise/deletionManifest';
import { directVerifyKeys, fixedKnownKeys, countSecretsPresent } from '../infra/enterprise/deletionVerification';
import { createReceiptKeyStore, type ReceiptKeyStore, type SigningMaterial } from '../infra/enterprise/receiptSigningKey';
import { forgeSecretPort } from '../infra/enterprise/installSecret';
import { randomBytes } from 'node:crypto';
import { isRateLimited } from '../domain/enterprise/kvPort';
import { LEGACY_PREFIXES, LEGACY_EXACT_KEYS, LEGACY_OPTIONAL_PREFIXES, tenantPrefixes } from '../domain/enterprise/legacyStorageFamilies';
import { guardStats, UNDECLARED_MARKER_KEY } from '../infra/storageWriteGuard';
import { resolveTenantIdentity } from '../core/tenant_identity';
import { safeLog, errorFields, safeToken } from '../shared/safeLog';
import { attempt } from '../shared/outcome';
import { LEGACY_MONITORING_EXACT_KEYS } from '../domain/enterprise/legacyMonitoringInventory';

/** R66: the enterprise key families (every registered governance family plus the ftjob entity) are deleted by ONE extra stage (infra/enterprise/deletionWiring.ts) after the legacy keys; the legacy protocol and responses are unchanged when no enterprise data exists. */
const ENTERPRISE_BATCH_KEYS = 100;
const enterpriseRuntime = () => buildEnterpriseRuntime({ kvs, WhereConditions, MetadataField, Filter, FilterConditions });
const RUN_MANIFEST_CHAIN_PREFIX = KEY_FAMILIES.RUN_MANIFEST.prefix;

export const DELETE_TOKEN_KEY = 'ft:delete:token:v1';
export const DELETE_PROGRESS_KEY = 'ft:delete:progress:v1';
/** R76 continuation A: verification phase of the open job (stage, pass timestamps, counters; no keys). Removed when the job closes. */
export const DELETE_VERIFY_KEY = 'ft:delete:verify:v1';
/** Settle interval between the two listing passes. `FT_DELETION_SETTLE_MS` overrides it (tests; 0 = run the second pass at once). The platform publishes no consistency bound: this is a conservative choice (UNVERIFIED hosted). */
const settleMs = (): number => { const v = Number(process.env.FT_DELETION_SETTLE_MS); return Number.isFinite(v) && v >= 0 ? v : DEFAULT_SETTLE_MS; };
export { DELETE_JOB_KEY };
const TOKEN_MS = 10 * 60_000;
/** R77: the exact keys of the legacy plain-KVS families (FT_BASELINE_V1, FT_ATTESTATION_LEDGER_V1, ft:ledger:v1) join the pointer keys: bound by value hash, deleted, and read back absent like every other single record. */
export const POINTER_KEYS = ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1', 'ft:snapshot:seed:v1', ...LEGACY_MONITORING_EXACT_KEYS, ...LEGACY_EXACT_KEYS] as const;
/** `snapshot:meta:` (ensureFirstSnapshot's per-tenant first-snapshot metadata) is listed and deleted with the evidence: it is derived from customer data and must not survive delete-all. */
export const LEGACY_META_PREFIX = 'snapshot:meta:';
/** R77: plus the fixed-prefix legacy families (legacyStorageFamilies.ts). The tenant-first phase6 keys are listed under the per-installation prefixes (`tenantPrefixes`), carried in the token record and the job. */
const PREFIXES: readonly string[] = [SNAPSHOT_KEY_PREFIX, CHAIN_ENTRY_PREFIX, LEGACY_META_PREFIX, ...LEGACY_PREFIXES];
/** The tenant tokens this installation's tenant-first keys can have been written under (resolveTenantIdentity returns null, never throws; a context with no identity yields none, and the receipt says so). */
const tenantPrefixesOf = (request: any): string[] => { const c = request?.context; const id = resolveTenantIdentity(c); return tenantPrefixes([id?.cloudId, id?.tenantKey, c?.cloudId, c?.installationId]); };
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
const fail = (reasonCode: string, reason: string) => ({ ok: false, status: 'FAILED', reasonCode, reason, deletionState: 'OPERATION_FAILED' });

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
/**
 * Optional (best-effort) listing of a pre-R77 prefix that the platform's key pattern forbids writing (`t/`): a listing the platform refuses returns null and is disclosed in the receipt notes, it never fails the enumeration.
 * R77 write guard linkage: an undeclared write observed in DETECT mode (marker record, or this process's counter) means records outside the registry may exist, so a deletion can never be PROVEN.
 */
async function listOptional(prefix: string): Promise<string[] | null> {
  let keys: string[] | null = null;
  try { keys = (await listPrefix(prefix, FINGERPRINT_MAX_PAGES)).keys; } catch { /* AUDIT-ALLOW: a pre-R77 prefix the platform refuses to list cannot hold a record (its write is refused); the receipt notes disclose the best-effort listing */ }
  return keys;
}
async function undeclaredStorageObserved(): Promise<boolean> {
  return guardStats().undeclared > 0 || (await kvs.get(UNDECLARED_MARKER_KEY)) !== undefined;
}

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
async function buildDataset(tenantPfx: readonly string[] = []): Promise<Dataset> {
  const deadline = Date.now() + BUDGET_MS;
  const candidates = new Set<string>(); let listingComplete = true;
  for (const prefix of [...PREFIXES, ...tenantPfx]) {
    const { keys, complete } = await listPrefix(prefix, FINGERPRINT_MAX_PAGES);
    if (!complete) listingComplete = false;
    keys.forEach((k) => candidates.add(k));
  }
  for (const prefix of LEGACY_OPTIONAL_PREFIXES) (await listOptional(prefix))?.forEach((k) => candidates.add(k));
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
  const completeness: Dataset['completeness'] = snapshotKeys.every((k) => m.registered.has(k)) && m.unregisteredChain === 0 && legacy === null && (!chainPresent || m.head !== null) && (!enterprise || enterprise.auth.entityListing) && !(await undeclaredStorageObserved()) ? 'PROVEN' : 'IDENTIFIED_ONLY';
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
  // LMR-01: central allowlisted log only; no token, binding, fingerprint or key reference (not even a prefix) is ever logged.
  safeLog('info', 'FT_DELETE_CALL', { action, ok: !!r?.ok, status: r?.status, reasonCode: r?.reasonCode, deleted: r?.deleted, remaining: r?.remaining, ...extra });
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
    // R77 silent-failure control: a progress record that cannot be removed is a record that SURVIVES the deletion, so the tranche is not reported as deleted (the job stays open and the next run closes it).
    const progressClosed = await attempt('PROGRESS_CLOSE', () => kvs.delete(DELETE_PROGRESS_KEY));
    if (progressClosed.ok === false) {
      console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'FINALISE_FAILED', deleted: total, code: safeToken(progressClosed.code, 'none') }));
      return { ok: false, status: 'PARTIAL', reasonCode: 'FINALISE_FAILED', deleted: total, remaining: 0, reason: 'This part of the evidence is deleted but the deletion could not be closed. Run the deletion again to close it.' };
    }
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
    const step = await deleteEnterpriseStep(enterpriseRuntime(), job.enterprise as EnterpriseAuthorisation, { maxKeys: ENTERPRISE_BATCH_KEYS, manifest: new DeletedKeyManifest(kvs as any, job.jobId), eraseSecrets: false });
    const prog2: any = await kvs.get(DELETE_PROGRESS_KEY);
    edel = (prog2 && prog2.jobId === job.jobId && Number.isInteger(prog2.edeleted) ? prog2.edeleted : 0) + step.deleted;
    await kvs.set(DELETE_PROGRESS_KEY, { jobId: job.jobId, next: keys.length, edeleted: edel }, { ttl: { unit: 'DAYS', value: 90 } });
    if (!step.done) {
      console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'ENTERPRISE_CONTINUE', deleted: Number(total + edel) }));
      return { ok: true, status: 'IN_PROGRESS', deleted: total + edel, remaining: Math.max(1, step.remaining.length), enterprise: { deleted: edel, done: false }, reason: 'Deletion is in progress. Continue until it reports DELETED.' };
    }
    enterpriseProven = step.proven;
    if ((job.enterprise as EnterpriseAuthorisation).mode === 'TRANCHE') {
      // A tranche removes the oldest authorised runs only; installation-level enterprise records and the legacy single records are removed by the final, ordinary round.
      const lite = await directLite(job);
      try { await closeJobRecords(job); } catch (closeErr) {
        console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'FINALISE_FAILED', deleted: Number(total + edel), code: errorFields(closeErr).errorCode }));
        return { ok: false, status: 'PARTIAL', reasonCode: 'FINALISE_FAILED', deleted: total + edel, remaining: 0, reason: 'This part of the evidence is deleted but the deletion could not be closed. Run the deletion again to close it.' };
      }
      const more = (job.enterprise as EnterpriseAuthorisation).moreRuns;
      return { __outcome: { lite }, ok: true, status: 'TRANCHE_DELETED', deleted: total + edel, remaining: 0, ...(lite.redeleteFailed > 0 ? { redeleteFailed: lite.redeleteFailed } : {}), moreCollections: more, enterprise: { deleted: edel, done: true }, reason: `The oldest part of the stored enterprise evidence is deleted (${edel} records). ${more} more run(s) remain: select "Review what will be deleted" again to continue until everything is deleted.` };
    }
  }
  // Everything authorised by key is gone. Look for records that survive outside the authorisation (strict membership plus a query sweep).
  const known = new Set(keys);
  const sweep = new Set<string>();
  const mm = await membership();
  for (const k of [...mm.chainKeys, ...mm.registered, ...mm.named]) if (!known.has(k)) sweep.add(k);
  for (const pf of [...PREFIXES, ...(Array.isArray(job.tenantPrefixes) ? job.tenantPrefixes.filter((x: unknown) => typeof x === 'string') : [])]) for (const k of (await listPrefix(pf, FINGERPRINT_MAX_PAGES)).keys) if (!known.has(k)) sweep.add(k);
  for (const prefix of LEGACY_OPTIONAL_PREFIXES) (await listOptional(prefix))?.forEach((k) => { if (!known.has(k)) sweep.add(k); });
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
  // R76 continuation A: a complete deletion is only closed after the VERIFICATION stage (direct reads of every known key, two listing passes a settle interval apart, fence held). A deletion that leaves records outside its authorisation is PARTIAL by definition and is not verified here.
  let outcome: VerifiedOutcome | null = null;
  if (kept.size === 0) {
    const v = await verifyStage(job, { deleted: total + edel });
    if ('response' in v) return v.response;
    outcome = v.outcome;
    if (!outcome.gaveUp) {
      const fin = await eraseSecretsAndVerify();
      if ('response' in fin) return fin.response;
      outcome = { ...outcome, ...fin.result };
    }
  }
  try { await closeJobRecords(job); } catch {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'FINALISE_FAILED', deleted: total }));
    return { ok: false, status: 'PARTIAL', reasonCode: 'FINALISE_FAILED', deleted: total + edel, remaining: kept.size, reason: 'The authorised evidence is deleted but the deletion could not be closed. Run the deletion again to close it.' };
  }
  if (outcome?.gaveUp) {
    return { __outcome: outcome, ok: false, status: 'PARTIAL', reasonCode: 'RECORDS_REMAIN_AFTER_DELETION', deleted: total + edel, remaining: outcome.dirtyCount, reason: 'The authorised evidence was deleted, but records kept (re)appearing in the stored families during verification (written by something else while the deletion ran). They are listed in the receipt. Run the deletion again once nothing else is writing.' };
  }
  if (kept.size > 0) {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'OUTSIDE_AUTHORISATION', deleted: total, outside: kept.size }));
    return { ok: false, status: 'PARTIAL', reasonCode: 'RECORDS_OUTSIDE_AUTHORISATION', deleted: total + edel, remaining: kept.size, reason: `${kept.size} stored record(s) were not part of what you authorised, or changed after you reviewed it, and were kept. The authorised evidence is deleted. Review again to see and delete the rest.` };
  }
  console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'DONE', deleted: total, completeness: safeToken(job.completeness, 'none') }));
  if (job.completeness !== 'PROVEN' || !enterpriseProven) {
    // Records written by earlier versions are not registered anywhere, so only the records that were identified can be claimed.
    return { __outcome: { ...outcome, legacyUnproven: true }, ok: true, status: 'DELETED_IDENTIFIED', reasonCode: 'LEGACY_RECORDS_NOT_PROVEN', deleted: total + edel, remaining: 0, completeness: 'IDENTIFIED_ONLY', ...(job.enterprise ? { enterprise: { deleted: edel, done: true } } : {}), reason: `${total + edel} stored records were identified and deleted. This evidence includes records created by an earlier version that are not registered anywhere, so it cannot be proven that nothing older remains. Review again: anything still stored will be listed and can be deleted.`, note: PLATFORM_NOTE };
  }
  return { __outcome: outcome, ok: true, status: 'DELETED', deleted: total + edel, remaining: 0, completeness: 'PROVEN', ...(job.enterprise ? { enterprise: { deleted: edel, done: true } } : {}), note: PLATFORM_NOTE };
}

// ---- R76 continuation A: verification, secrets, close, receipt ---------------------------------------------------------------------------------------

/** The signing key store plus WHY it is unavailable (code is null when the platform simply has no secret store). The receipt then says it is unsigned and names the code. */
const keyStoreOutcome = (): { store: ReceiptKeyStore | null; code: string | null } => { try { return { store: typeof (kvs as any).getSecret === 'function' ? createReceiptKeyStore(forgeSecretPort(kvs as any), { bytes: (n: number) => Uint8Array.from(randomBytes(n)) }) : null, code: null }; } catch (e) {
  return { store: null, code: errorFields(e).errorCode || 'KEY_STORE_UNAVAILABLE' };
} };
const keyStore = (): ReceiptKeyStore | null => keyStoreOutcome().store;

/** Keys the operation KNOWS it deleted (strongly consistent direct reads must find them absent): the write-ahead manifest, the authorised legacy list, and (FULL) the pointers, the chain head and the deterministic singleton keys. */
async function knownKeysOf(job: any, scope: 'FULL' | 'TRANCHE'): Promise<{ keys: string[]; manifestKeys: number; complete: boolean }> {
  const m = await new DeletedKeyManifest(kvs as any, job.jobId).read();
  const set = new Set<string>([...m.keys, ...(Array.isArray(job.keys) ? job.keys : [])]);
  if (scope === 'FULL') for (const k of [...POINTER_KEYS, CHAIN_HEAD_KEY, HASH_CHAIN_STORAGE_KEY, ...fixedKnownKeys()]) set.add(k);
  return { keys: [...set].sort(), manifestKeys: m.keys.length, complete: m.complete };
}

/** Selective deletion: one direct-read pass over the keys it deleted; a key found present is deleted again and re-read once. No settle (the rest of the data is meant to remain). */
async function directLite(job: any): Promise<VerificationBlock & { redeleteFailed: number }> {
  const rt = enterpriseRuntime(); const known = await knownKeysOf(job, 'TRANCHE');
  const first = await directVerifyKeys(rt.kv, known.keys); let present = first.present;
  const redeleteFailed: string[] = [];
  if (present.length > 0) { for (const k of present) { try { await rt.kv.delete(k); } catch { redeleteFailed.push(k); } } present = (await directVerifyKeys(rt.kv, present)).present; console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'DIRECT_REDELETE', found: first.present.length, deleteFailed: redeleteFailed.length, stillPresent: present.length })); }
  return { listingPasses: 1, settleMs: 0, directKeysChecked: first.checked, directKeysPresent: present.length, manifestKeys: known.manifestKeys, manifestComplete: known.complete, secretsChecked: 0, secretsPresent: 0, signingKeyDeleted: null, redeleteFailed: redeleteFailed.length };
}

interface VerifyRec { jobId: string; stage: 'LIST1' | 'SETTLE' | 'VERIFIED'; attempts: number; cursor: number; present: string[]; t1: number | null; lateWrites: number }
interface VerifiedOutcome { after: PopulationCounts; verification: VerificationBlock; signing: SigningMaterial | null; gaveUp: boolean; dirtyCount: number; legacyUnproven?: boolean }
const SECRET_LABELS = new Set(['INSTALL_SECRET', 'SECRETS_DERIVED']);
const RECHECK_MAX_KEYS = 1000;
const sampleEvenly = (keys: string[], n: number): string[] => (keys.length <= n ? keys : Array.from({ length: n }, (_v, i) => keys[Math.floor((i * keys.length) / n)]));
const VERIFY_READS_PER_INVOCATION = 100;   // direct reads per invocation (the platform limits requests per second); the cursor resumes the pass
const dirtyFamilies = (c: PopulationCounts): string[] => Object.entries(c.families).filter(([k, n]) => !SECRET_LABELS.has(k) && typeof n === 'number' && n > 0).map(([k]) => k);
const freshVerify = (jobId: string, attempts = 0, lateWrites = 0): VerifyRec => ({ jobId, stage: 'LIST1', attempts, cursor: 0, present: [], t1: null, lateWrites });
const VERIFY_TTL = { unit: 'DAYS' as const, value: 90 };
const pendingResponse = (phase: DeletionPhase, deleted: number, reason: string, extra: Record<string, unknown> = {}) => ({ response: { ok: true, status: 'IN_PROGRESS', deletionState: 'PENDING_VERIFICATION', phase, deleted, remaining: 1, reason, ...extra } });

/**
 * The verification stage of a FULL deletion (runs every CONTINUE until it yields an outcome). The job record (the fence) stays OPEN throughout, so the pump, collection and publication refuse to write.
 *  stage LIST1    direct reads of every known key (resumable by cursor), then the registered families listed to exhaustion. A key found present, or a family found non-empty, means something wrote
 *                 during or after the deletion: the late write is deleted (known keys) or left to the next deletion round (listed keys), the stage restarts, and after MAX_VERIFY_ATTEMPTS the
 *                 operation closes as PARTIAL (never as complete).
 *  stage SETTLE   waits `settleMs` since pass 1 (PENDING_VERIFICATION; no reads), then repeats the direct reads and the listing (pass 2).
 *  stage VERIFIED both passes clean; re-entry after an interrupted close repeats ONE pass (a write may have appeared since).
 */
async function verifyStage(job: any, ctx: { deleted: number }): Promise<{ response: any } | { outcome: VerifiedOutcome }> {
  const rt = enterpriseRuntime(); const sm = settleMs();
  let v: VerifyRec = ((await kvs.get(DELETE_VERIFY_KEY)) as VerifyRec | undefined) ?? freshVerify(job.jobId);
  if (v.jobId !== job.jobId) v = freshVerify(job.jobId);
  const save = async () => { await kvs.set(DELETE_VERIFY_KEY, v, { ttl: VERIFY_TTL }); };
  if (v.stage === 'SETTLE' && v.t1 !== null && Date.now() < v.t1 + sm) {   // cheapest path first: nothing else is read while the listings settle
    const wait = Math.ceil((v.t1 + sm - Date.now()) / 1000);
    return pendingResponse('AWAITING_SETTLE', ctx.deleted, `Deletion finished; waiting ${wait} s for storage listings to settle before the second verification pass. Select "Resume deletion" after that.`, { retryAfterSeconds: wait });
  }
  const known = await knownKeysOf(job, 'FULL');
  try {
    const deadline = Date.now() + BUDGET_MS;
    /** One pass: direct reads (resumable), then the listings. */
    const pass = async (): Promise<{ kind: 'MORE' } | { kind: 'DIRTY'; n: number; deleteFailed: number } | { kind: 'CLEAN'; after: PopulationCounts }> => {
      // pass 1 reads EVERY known key; pass 2 re-reads an evenly spaced sample of at most RECHECK_MAX_KEYS (the read quota is per minute; the settled listing of pass 2 covers the rest)
      const keysForPass = v.stage === 'LIST1' ? known.keys : sampleEvenly(known.keys, RECHECK_MAX_KEYS);
      const d = await directVerifyKeys(rt.kv, keysForPass, { from: v.cursor, deadlineMs: deadline, maxKeys: VERIFY_READS_PER_INVOCATION });
      v.present.push(...d.present.filter((k) => !v.present.includes(k))); v.cursor = d.next;
      if (d.next < keysForPass.length) { await save(); return { kind: 'MORE' }; }
      if (v.present.length > 0) { const n = v.present.length; const lateDeleteFailed: string[] = []; for (const k of v.present.slice(0, 200)) { try { await rt.kv.delete(k); } catch { lateDeleteFailed.push(k); } } console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'LATE_WRITES', found: n, deleteFailed: lateDeleteFailed.length })); return { kind: 'DIRTY', n, deleteFailed: lateDeleteFailed.length }; }
      const after = await enumeratePopulation(rt, { verifyListed: true });
      const dirty = dirtyFamilies(after);
      if (dirty.length > 0) return { kind: 'DIRTY', n: dirty.reduce((a, f) => a + Number(after.families[f] ?? 0), 0), deleteFailed: 0 };
      return { kind: 'CLEAN', after };
    };
    const restart = async (n: number, deleteFailed = 0): Promise<{ response: any } | { outcome: VerifiedOutcome }> => {
      const attempts = v.attempts + 1; const late = v.lateWrites + n;
      if (attempts >= MAX_VERIFY_ATTEMPTS) {
        const after = await enumeratePopulation(rt, { verifyListed: true }); const m = known;
        return { outcome: { after, verification: { listingPasses: 2, settleMs: sm, directKeysChecked: m.keys.length, directKeysPresent: 0, manifestKeys: m.manifestKeys, manifestComplete: m.complete, secretsChecked: 0, secretsPresent: 0, signingKeyDeleted: null }, signing: null, gaveUp: true, dirtyCount: Math.max(1, dirtyFamilies(after).length) } };
      }
      v = freshVerify(job.jobId, attempts, late); await save();
      return { response: { ok: true, status: 'IN_PROGRESS', deletionState: 'PARTIAL_DELETION', phase: 'DELETING' as DeletionPhase, reasonCode: 'RECORDS_WRITTEN_DURING_DELETION', deleted: ctx.deleted, remaining: Math.max(1, n), ...(deleteFailed > 0 ? { lateDeleteFailed: deleteFailed } : {}), reason: 'Records were (re)written while the deletion ran. They are being removed; select "Resume deletion" to repeat the verification.' } };
    };
    const first = await pass();
    if (first.kind === 'MORE') return pendingResponse('VERIFYING', ctx.deleted, 'Verifying that every deleted record is gone. Select "Resume deletion" to continue the verification.');
    if (first.kind === 'DIRTY') return restart(first.n, first.deleteFailed);
    if (v.stage === 'LIST1') {
      v.stage = 'SETTLE'; v.t1 = Date.now(); v.cursor = 0; v.present = []; await save();
      if (sm > 0) return pendingResponse('AWAITING_SETTLE', ctx.deleted, `Deletion finished; waiting ${Math.ceil(sm / 1000)} s for storage listings to settle before the second verification pass. Select "Resume deletion" after that.`, { retryAfterSeconds: Math.ceil(sm / 1000) });
      const second = await pass();
      if (second.kind === 'MORE') return pendingResponse('VERIFYING', ctx.deleted, 'Verifying that every deleted record is gone. Select "Resume deletion" to continue the verification.');
      if (second.kind === 'DIRTY') return restart(second.n, second.deleteFailed);
      v.stage = 'VERIFIED'; v.cursor = 0; await save();
      return { outcome: { after: second.after, verification: { listingPasses: 2, settleMs: sm, directKeysChecked: known.keys.length, directKeysPresent: 0, manifestKeys: known.manifestKeys, manifestComplete: known.complete, secretsChecked: 0, secretsPresent: 0, signingKeyDeleted: null }, signing: null, gaveUp: false, dirtyCount: 0 } };
    }
    // stage SETTLE (interval elapsed) or VERIFIED (re-entry): the pass just completed IS the second pass.
    v.stage = 'VERIFIED'; v.cursor = 0; await save();
    return { outcome: { after: first.after, verification: { listingPasses: 2, settleMs: sm, directKeysChecked: known.keys.length, directKeysPresent: 0, manifestKeys: known.manifestKeys, manifestComplete: known.complete, secretsChecked: 0, secretsPresent: 0, signingKeyDeleted: null }, signing: null, gaveUp: false, dirtyCount: 0 } };
  } catch (e) {
    if ((e as { code?: unknown })?.code === 'FORGE_INVOCATION_KILLED') throw e;
    if (isRateLimited(e)) { let saveError: unknown = null; try { await save(); } catch (se) { saveError = se; } console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'VERIFY_RATE_LIMITED', saved: saveError === null })); return pendingResponse('VERIFYING', ctx.deleted, 'The storage request quota was reached during verification. Nothing was lost; select "Resume deletion" after a minute.', { retryAfterSeconds: 60, ...(saveError === null ? {} : { stateSaved: false, stateSaveCode: errorFields(saveError).errorCode }) }); }
    v.attempts += 1; let saveFailure: unknown = null; try { await save(); } catch (se) { saveFailure = se; }
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'VERIFICATION_ERROR', attempts: v.attempts, saved: saveFailure === null, code: errorFields(e).errorCode }));
    if (v.attempts >= MAX_VERIFY_ATTEMPTS) return { outcome: { after: { families: {} }, verification: { listingPasses: 0, settleMs: sm, directKeysChecked: 0, directKeysPresent: 0, manifestKeys: known.manifestKeys, manifestComplete: false, secretsChecked: 0, secretsPresent: 0, signingKeyDeleted: null }, signing: null, gaveUp: false, dirtyCount: 0 } };
    return { response: { ok: true, status: 'IN_PROGRESS', deletionState: 'VERIFICATION_FAILED', phase: 'VERIFYING' as DeletionPhase, reasonCode: 'VERIFICATION_FAILED', deleted: ctx.deleted, remaining: 1, ...(saveFailure === null ? {} : { stateSaved: false, stateSaveCode: errorFields(saveFailure).errorCode }), reason: 'The verification could not complete (storage error). Nothing was lost; select "Resume deletion" to retry.' } };
  }
}

/** The derived secrets go WITH the data they could re-identify: load the signing key into memory, delete every secret (actor, keyed-reference generations, receipt-signing key), then read each secret key back (strongly consistent) and require absence. */
async function eraseSecretsAndVerify(): Promise<{ response: any } | { result: Pick<VerifiedOutcome, 'signing'> & { secrets: { checked: number; present: number } | null } }> {
  const rt = enterpriseRuntime();
  if (!rt.secrets || typeof rt.secrets.eraseAllSecrets !== 'function') return { result: { signing: null, secrets: null } };
  const store = keyStore(); const signing = store ? await store.load() : null;
  let eraseFailed = false;
  try { await rt.secrets.eraseAllSecrets(); } catch (e) { if ((e as { code?: unknown })?.code === 'FORGE_INVOCATION_KILLED') throw e; eraseFailed = true; }
  const sp = await countSecretsPresent(rt);
  if (eraseFailed && (sp === null || sp.present === 0)) return { response: { ok: true, status: 'IN_PROGRESS', deletionState: 'PARTIAL_DELETION', phase: 'DELETING' as DeletionPhase, reasonCode: 'SECRET_DELETE_INCOMPLETE', deleted: 0, remaining: 1, reason: 'Some derived secrets could not be deleted. Select "Resume deletion" to remove them.' } };
  if (sp !== null && sp.present > 0) return { response: { ok: true, status: 'IN_PROGRESS', deletionState: 'PARTIAL_DELETION', phase: 'DELETING' as DeletionPhase, reasonCode: 'SECRET_DELETE_INCOMPLETE', deleted: 0, remaining: sp.present, reason: 'Some derived secrets could not be deleted. Select "Resume deletion" to remove them.' } };
  return { result: { signing, secrets: sp } };
}

/** Closes the operation: manifest, verification record, progress cursor, then the job record (the fence) LAST. The job record failing to delete is the only failure that is reported (FINALISE_FAILED). */
async function closeJobRecords(job: any): Promise<string[]> {
  const unreleased: string[] = [];   // operational records that could not be deleted (storage keys only, 90-day TTL, bound to the job id); reported in the log, never hidden
  try { await new DeletedKeyManifest(kvs as any, job.jobId).clear(); } catch { unreleased.push('MANIFEST'); }
  try { await kvs.delete(DELETE_VERIFY_KEY); } catch { unreleased.push('VERIFY'); }
  try { await kvs.delete(DELETE_PROGRESS_KEY); } catch { unreleased.push('PROGRESS'); }
  await kvs.delete(DELETE_JOB_KEY);
  if (unreleased.length > 0) console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'OPERATIONAL_RECORDS_UNRELEASED', records: safeToken(unreleased.join(':'), 'none') }));
  return unreleased;
}

/**
 * R76 deletion receipt. After a TERMINAL result (the job record is already closed) a privacy-safe receipt (counts only, content-hashed, Ed25519-signed when a key was available) is
 * RETURNED to the authorised caller; it is never stored. The population evidence of a complete deletion is the verification stage's SECOND pass (after the settle interval and the direct reads of every
 * known key), not a fresh single listing. DELETED is only claimed when that evidence is clean: otherwise the result is downgraded to DELETED_IDENTIFIED with the reason, and the receipt lists the
 * families that remain or could not be enumerated. The before-counts travel in the confirmation and job records (counts only, no keys), which are deleted when the job closes.
 */
async function runBatch(job: any): Promise<any> {
  const r = await runBatchCore(job);
  const outcome = r?.__outcome; if (r && '__outcome' in r) delete r.__outcome;
  const terminal = r && ((r.ok === true && ['DELETED', 'DELETED_IDENTIFIED', 'TRANCHE_DELETED'].includes(r.status)) || (r.status === 'PARTIAL' && outcome?.gaveUp));
  if (!terminal) return r;
  const tranche = r.status === 'TRANCHE_DELETED';
  if (tranche && !job.enterprise) return r;   // a legacy-only tranche authorises individual legacy keys: no population-level receipt is offered for it
  const signAndStamp = (receipt: DeletionReceipt, signing: SigningMaterial | null): DeletionReceipt => {
    try { return signing ? signDeletionReceipt(receipt, signing) : receipt; } catch { return receipt; }
  };
  try {
    const rt = enterpriseRuntime();
    const before: PopulationCounts = { families: job.receiptBefore && typeof job.receiptBefore === 'object' ? job.receiptBefore : {} };
    const rtKey = keyStore(); const sign = tranche ? (rtKey ? await rtKey.load() : null) : (outcome?.signing ?? null);
    const unsignedNote = sign ? [] : ['This receipt is not signed: no receipt signing key was available for this installation. It carries the content hash only.'];
    let receipt: DeletionReceipt;
    if (tranche) {
      const after = await enumeratePopulation(rt, { verifyListed: true });
      receipt = buildSelectiveDeletionReceipt({ before, after, authorisedRunCount: job.enterprise.runIds.length, runsStillToDelete: Number(job.enterprise.moreRuns) || 0, authorisedKeysRemaining: await countAuthorisedRunKeys(rt, job.enterprise), nowMs: Date.now(), scopeNotes: [...RECEIPT_SCOPE_NOTES, ...unsignedNote], ...(outcome?.lite ? { verification: outcome.lite } : {}) });
    } else {
      const o = outcome as VerifiedOutcome & { secrets?: { checked: number; present: number } | null };
      const after: PopulationCounts = { families: { ...o.after.families }, coverage: { ...(o.after.coverage ?? {}) } };
      const secrets = (o as any).secrets as { checked: number; present: number } | null | undefined;
      if (secrets) { for (const label of ['SECRETS_DERIVED', 'INSTALL_SECRET']) { if (label === 'SECRETS_DERIVED' || secrets.present === 0) after.families[label] = secrets.present === 0 ? 0 : after.families[label]; after.coverage![label] = 'DIRECT_KEY_VERIFIED'; } }
      const verification: VerificationBlock = { ...o.verification, secretsChecked: secrets?.checked ?? 0, secretsPresent: secrets?.present ?? 0, signingKeyDeleted: secrets ? (o.signing ? secrets.present === 0 : null) : null };
      receipt = buildCompleteDeletionReceipt({ before, after, nowMs: Date.now(), scopeNotes: [...RECEIPT_SCOPE_NOTES, ...unsignedNote], verification, ...(o.legacyUnproven ? { extraLimitations: [{ code: 'LEGACY_RECORDS_NOT_PROVEN' }] } : {}) });
    }
    receipt = signAndStamp(receipt, sign);
    if (!tranche && receipt.result !== 'ALL_ENUMERATED_FAMILIES_EMPTY' && r.status === 'DELETED') {
      return { ...r, status: 'DELETED_IDENTIFIED', reasonCode: 'POST_DELETION_VERIFICATION_INCOMPLETE', completeness: 'IDENTIFIED_ONLY', receipt, reason: 'The authorised evidence was deleted, but the independent check afterwards found records that remain, were written during the deletion, or could not be listed (see the receipt). Review again and delete the rest; complete deletion is not claimed.' };
    }
    return { ...r, receipt };
  } catch {
    return r.status === 'DELETED' ? { ...r, status: 'DELETED_IDENTIFIED', reasonCode: 'POST_DELETION_VERIFICATION_UNAVAILABLE', completeness: 'IDENTIFIED_ONLY', reason: 'The authorised evidence was deleted, but the independent check afterwards could not run, so complete deletion is not claimed. Review again to confirm.' } : r;
  }
}

const handle = async (request: any): Promise<any> => {
  const p = request?.payload ?? request ?? {};
  const action = p.action;
  if (action !== 'PREVIEW' && action !== 'CONFIRM' && action !== 'CONTINUE') return fail('INVALID_INPUT', 'Unsupported request.');
  const adminId = request?.context?.accountId;
  if (typeof adminId !== 'string' || adminId.length === 0) return logCall(action, fail('NO_ADMIN_CONTEXT', 'The administrator could not be identified. Reload and try again.'));
  /** Root cause (F100): with no installation identity the tenant-first (phase6) keys cannot be listed, so a delete-all would report DELETED/PROVEN while they survive. Refuse before anything is read or deleted; CONTINUE resumes a job whose tenant prefixes are already recorded. */
  if (action !== 'CONTINUE' && tenantPrefixesOf(request).length === 0) return logCall(action, fail('NO_TENANT_CONTEXT', 'The installation could not be identified, so the stored evidence cannot be enumerated completely. Nothing was deleted. Reload and try again.'));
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
      const d = await buildDataset(tenantPrefixesOf(request));
      if (!d.complete) return logCall(action, fail('DATASET_TOO_LARGE_TO_VERIFY', 'The stored evidence could not be enumerated completely enough to authorise a deletion, so none is offered. Try again shortly; nothing was changed.'));
      const token = newToken();
      const ko = keyStoreOutcome();
      const signingInfoResult = await (async (): Promise<{ info: { keyId: string; generation: number; fingerprint: string } | null; code: string | null }> => { try { const i = await ko.store?.info(); return { info: i ? { keyId: i.keyId, generation: i.generation, fingerprint: i.fingerprint } : null, code: null }; } catch (infoError) {
        return { info: null, code: errorFields(infoError).errorCode || 'SIGNING_INFO_UNAVAILABLE' };
      } })();
      const signingInfo = signingInfoResult.info;
      const signingUnavailableCode = ko.code ?? signingInfoResult.code ?? (signingInfo ? null : (ko.store?.readError?.() ?? null));
      const receiptBefore = (await enumeratePopulation(enterpriseRuntime())).families;
      await kvs.set(DELETE_TOKEN_KEY, { receiptBefore, tokenHash: bindHash(token, adminId), issuedAtMs: nowMs, expiresAtMs: nowMs + TOKEN_MS, fingerprint: d.fingerprint, keys: d.keys, hashes: d.hashes, ptr: d.ptr, legacy: d.legacy, mode: d.mode, completeness: d.completeness, range: d.range, ...(d.enterprise ? { enterprise: d.enterprise.auth } : {}) }, { ttl: { unit: 'MINUTES', value: 10 } });
      return logCall(action, { ok: true, status: 'PREVIEW', snapshotCount: d.snapshotCount, countComplete: true, mode: d.mode, completeness: d.completeness, moreCollections: d.moreCollections, ...(d.enterprise ? { enterprise: { runCount: d.enterprise.runCount, keyCount: d.enterprise.keyCount, moreRuns: d.enterprise.moreRuns, mode: d.enterprise.auth.mode } } : {}), confirmationToken: token, expiresInMinutes: 10, settleSeconds: Math.ceil(settleMs() / 1000), ...(signingInfo ? { receiptSigning: signingInfo } : signingUnavailableCode ? { receiptSigningUnavailableCode: signingUnavailableCode } : {}) }, { snapshots: d.snapshotCount,  });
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
      // A job that recorded no tenant prefixes (opened by an earlier version with no installation identity) never listed the tenant-first keys: it can finish, but can never be claimed PROVEN.
      const noTenantRecorded = !Array.isArray(state.job.tenantPrefixes) || state.job.tenantPrefixes.length === 0;
      return logCall(action, await runBatch(noTenantRecorded ? { ...state.job, completeness: 'IDENTIFIED_ONLY' } : state.job));
    }

    // CONFIRM. A confirmation can never resume an open job: that is only ever CONTINUE.
    if (state.open) return logCall(action, fail('DELETION_ALREADY_IN_PROGRESS', 'A deletion is already in progress. Select "Resume deletion" to finish it.'));

    // Cheap pre-check on an ordinary read: an obviously wrong token is refused without touching the real one.
    const peek: any = await kvs.get(DELETE_TOKEN_KEY);
    const wantRef = typeof peek?.tokenHash === 'string' ? peek.tokenHash : '';
    const givenHash = bindHash(p.confirmationToken, adminId);
    if (!wantRef || peek?.spent || peek?.revoked || wantRef !== givenHash) {
      return logCall(action, fail('CONFIRMATION_INVALID', 'The confirmation does not match this request, or it has expired or was already used. Start again.'), {});
    }
    // Authoritative consumption: replace the record with a tombstone and receive what it replaced, atomically. Validation uses THAT value, not
    // a read that might lag, so a replaced, revoked, expired or already used confirmation cannot pass.
    const swapped: any = await kvs.set(DELETE_TOKEN_KEY, { spent: true, at: nowMs }, { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS', returnMetadataFields: [MetadataField.EXPIRE_TIME], ttl: { unit: 'MINUTES', value: 10 } });
    // Structured, content-free observation of what the platform returned (shape and presence only), so a hosted run can show that the previous record and its expiry metadata were returned.
    const diag = { swapShape: swapped === undefined || swapped === null ? 'none' : typeof swapped === 'object' && 'value' in swapped ? 'wrapped' : 'raw', expireMetaReturned: typeof swapped?.expireTime === 'string' };
    const physicallyExpired = typeof swapped?.expireTime === 'string' && Date.parse(swapped.expireTime) <= nowMs;
    const rec = swapped && typeof swapped === 'object' && 'value' in swapped ? swapped.value : swapped;
    const okRec = rec && typeof rec.tokenHash === 'string' && !rec.spent && !rec.revoked && typeof rec.expiresAtMs === 'number' && rec.expiresAtMs > nowMs && !physicallyExpired;
    if (!okRec) return logCall(action, fail('CONFIRMATION_INVALID', 'The confirmation has expired, was replaced or was already used. Start again.'), { ...diag });
    const given = Buffer.from(givenHash, 'hex');
    const want = Buffer.from(String(rec.tokenHash), 'hex');
    if (given.length !== want.length || !timingSafeEqual(given, want) ) return logCall(action, fail('CONFIRMATION_INVALID', 'The confirmation does not match this request. Start again.'), { ...diag });

    const tenantPfx = tenantPrefixesOf(request);
    const d = await buildDataset(tenantPfx);
    if (!d.complete) return logCall(action, fail('DATASET_TOO_LARGE_TO_VERIFY', 'The stored evidence could not be enumerated completely enough to confirm, so nothing was deleted.'));
    if (d.fingerprint !== rec.fingerprint) return logCall(action, fail('CONFIRMATION_STALE', 'The stored evidence changed after the preview. Review it again before deleting.'), { ...diag });

    if (!Array.isArray(rec.keys) || !rec.keys.every((k: unknown) => typeof k === 'string') || !Array.isArray(rec.hashes) || rec.hashes.length !== rec.keys.length) return logCall(action, fail('CONFIRMATION_INVALID', 'The confirmation is not valid. Start again.'));
    // The authorised key list is the one the administrator was shown, and it must equal what is stored now (the fingerprint covers both).
    // R76: make sure this installation has a receipt signing key BEFORE anything is deleted (create-only; a failure only means an unsigned, hash-only receipt).
    let receiptSigning: { keyId: string; generation: number; fingerprint: string } | null = null;
    try { const ks = keyStore(); if (ks) { const i = await ks.prepare(); receiptSigning = { keyId: i.keyId, generation: i.generation, fingerprint: i.fingerprint }; } } catch { receiptSigning = null; }
    const job = { jobId: newToken(), startedAtMs: nowMs, fingerprintRef: d.fingerprint.slice(0, 16), keys: rec.keys, hashes: rec.hashes, ptr: rec.ptr ?? {}, legacy: rec.legacy ?? null, mode: rec.mode === 'TRANCHE' ? 'TRANCHE' : 'FULL', completeness: rec.completeness === 'PROVEN' ? 'PROVEN' : 'IDENTIFIED_ONLY', range: rec.range ?? null, tenantPrefixes: tenantPfx, ...(rec.receiptBefore && typeof rec.receiptBefore === 'object' ? { receiptBefore: rec.receiptBefore } : {}), ...(rec.enterprise && Array.isArray(rec.enterprise.runIds) ? { enterprise: rec.enterprise } : {}) };
    try {
      await kvs.set(DELETE_JOB_KEY, job, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { unit: 'DAYS', value: 90 } });
    } catch (e: any) {
      // The probe key was removed above, so a conflict means another job appeared: never continue it from here.
      return logCall(action, fail(isAlreadyExists(e) ? 'DELETION_ALREADY_IN_PROGRESS' : 'DELETE_NOT_STARTED', isAlreadyExists(e) ? 'A deletion is already in progress. Select "Resume deletion" to finish it.' : 'The deletion could not be started and nothing was deleted. Start again.'));
    }
    return logCall(action, { ...(await runBatch(job)), jobStarted: true, ...(receiptSigning ? { receiptSigning } : {}) }, { ...diag, authorisedKeys: rec.keys.length });   // retries the pointer, index, head and legacy-chain cleanup as its first step
  } finally {
    await releaseLock(lock.owner);
  }
};

const STATE_STAMPED = new Set(['DELETED', 'DELETED_IDENTIFIED', 'PARTIAL', 'TRANCHE_DELETED', 'IN_PROGRESS']);
/**
 * Public entry. Every response keeps its `status` (the contract the UI and tests depend on) and gains `deletionState` (COMPLETE_VERIFIED_DELETION | IDENTIFIED_RECORD_DELETION | PARTIAL_DELETION |
 * PENDING_VERIFICATION | VERIFICATION_FAILED | OPERATION_FAILED; domain/enterprise/deletionCoverage.ts) and, while IN_PROGRESS, `phase` (DELETING | AWAITING_SETTLE | VERIFYING).
 */
export const handler = async (request: any): Promise<any> => {
  const r = await handle(request);
  if (r && typeof r === 'object' && r.deletionState === undefined && STATE_STAMPED.has(r.status)) r.deletionState = deletionStateOf(r);
  if (r && typeof r === 'object' && r.status === 'IN_PROGRESS' && r.phase === undefined) r.phase = 'DELETING';
  return r;
};
