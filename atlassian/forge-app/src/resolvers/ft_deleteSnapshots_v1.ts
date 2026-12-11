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
 * HISTORICAL SLASH KEYS (storage-key hotfix): production 3.0.0 "Refresh now" wrote `t/<hash16>/snapshots/{byId/<id>,count,latestId,latestAtUtc,lastSuccessUtc,lastError}`. A forward slash is outside the documented
 * key format, so those keys are never queried by prefix and never deleted blindly. For every candidate tenant hash the five fixed keys are read DIRECTLY, each with a structured outcome (probeHistoricalSlashKeys); a key that is
 * present joins the authorised list like any other record (value-hash bound), a read the platform refuses makes the answer UNVERIFIABLE. The result can be DELETED/PROVEN only when the probe is CLEAR (every fixed key absent)
 * or KNOWN_COMPLETE (count is 1 and the one byId record named by latestId is the only record); otherwise it is DELETED_IDENTIFIED / LEGACY_SLASH_KEYS_NOT_VERIFIABLE, never DELETED. Older byId records cannot be named
 * without listing, so a count above 1, a lastError record or a refused read can never be proven complete.
 * Snapshot-related keys and the legacy plain-KVS families (infra/legacyStorageFamilies.ts) are touched. Installation settings (ft:install:*), monitoring configuration (ft:monitoring:config) and first-run records are not.
 * Stored temporarily: the confirmation record and the deletion-job record contain the authorised key list (storage keys and content hashes, no evidence content). NEITHER
 * stores an account id: the confirmation is bound to the administrator by a hash over the random confirmation secret and the account id (see bindHash), the job record
 * has no administrator field. The confirmation record expires after 10 minutes and is overwritten by a tombstone when used; the job record is deleted when the deletion
 * completes. The lock record contains no account id. Nothing but outcome codes, counts and a short dataset-fingerprint reference is logged (no token or administrator-binding reference).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { kvs, MetadataField, WhereConditions } from '@forge/kvs';
import { SNAPSHOT_KEY_PREFIX } from '../infra/retention';
import { attempt, failureLedger } from '../shared/outcome';
import { acquireLock, releaseLock, isAlreadyExists, DELETE_JOB_KEY } from '../infra/kvlock';
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY, HASH_CHAIN_STORAGE_KEY, chainEntryKey } from '../governance/hashChain';
import { LEGACY_PREFIXES, LEGACY_EXACT_KEYS, tenantPrefixes } from '../infra/legacyStorageFamilies';
import { historicalFixedKeys, historicalByIdKey, isHistoricalSlashKey, tenantHash16, SNAPSHOT_ID_RE as COLLECT_SNAPSHOT_ID_RE } from '../status/collectionKeys';
import { resolveTenantIdentity, isValidTenantToken } from '../core/tenant_identity';

export const DELETE_TOKEN_KEY = 'ft:delete:token:v1';
export const DELETE_PROGRESS_KEY = 'ft:delete:progress:v1';
export { DELETE_JOB_KEY };
const TOKEN_MS = 10 * 60_000;
/** HOTFIX r77-prod-3-0-0: the exact keys of the legacy plain-KVS families (FT_BASELINE_V1, FT_ATTESTATION_LEDGER_V1, ft:ledger:v1) join the pointer keys: bound by value hash, deleted and read back absent like every other single record. */
export const POINTER_KEYS = ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1', 'ft:snapshot:seed:v1', ...LEGACY_EXACT_KEYS] as const;
/** HOTFIX r77-prod-3-0-0: plus the fixed-prefix legacy families (infra/legacyStorageFamilies.ts); before this the deletion did not list them and still reported DELETED. */
const PREFIXES: readonly string[] = [SNAPSHOT_KEY_PREFIX, CHAIN_ENTRY_PREFIX, ...LEGACY_PREFIXES];
/** The fixed-prefix key spaces delete-all lists (read by the storage writer inventory test, which proves every shipped writer's keys are covered or explicitly excluded). */
export const DELETE_ALL_PREFIXES: readonly string[] = PREFIXES;
/** Tenant tokens under which this installation's tenant-first keys (`<tenant>:phase6_...`) can have been written. resolveTenantIdentity is pure and does not throw; a context with no identity yields none (those keys cannot then be discovered by prefix). */
const tenantPrefixesOf = (request: any): string[] => {
  const c = request?.context;
  const id = resolveTenantIdentity(c);
  return tenantPrefixes([id?.cloudId, id?.tenantKey, c?.cloudId, c?.installationId]);
};
export const BATCH_KEYS = 100;       // at most this many records are deleted per invocation
const PAGE = 25;                      // records per delete batch
const BUDGET_MS = 12_000;             // wall-clock budget per invocation
export const MANIFEST_MAX_KEYS = 1500;      // an authorised deletion names its keys explicitly; more than this is not approved from a preview
export const FINGERPRINT_MAX_PAGES = Math.ceil(MANIFEST_MAX_KEYS / 50) + 1;   // listing pages per prefix; one more than needed proves the limit was exceeded
const MANIFEST_MAX_BYTES = 150_000;   // far below the per-value storage limit
const READ_CHUNK = 50;                // strict point reads issued in parallel
const CONFIRM_WORD = 'DELETE';
/** Atlassian hosted-storage lifecycle (documented): data an app deletes is removed from primary storage and can no longer be read by the app; Atlassian keeps a soft-deleted copy and backups and destroys them on its own retention schedule. */
const IDENTIFIED_PLATFORM_NOTE = 'The identified and authorised records are deleted from this app and can no longer be read here. This does not prove that no older record remains stored. Atlassian keeps soft-deleted copies and backups of deleted storage records and destroys them on its own retention schedule, which this app cannot shorten. Evidence packs you already downloaded are not affected.';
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
    const vals = await Promise.all(chunk.map(readStrict));
    chunk.forEach((k, j) => { if (vals[j] !== undefined && vals[j] !== null) { present.set(k, h16(vals[j])); if (keep(k)) values.set(k, vals[j]); } });
  }
  return { present, values, complete: true };
}
const presentWithHash = async (keys: string[], deadline?: number) => { const r = await readPresent(keys, deadline); return { present: r.present, complete: r.complete }; };

/** Result of the direct-read probe of the historical slash keys. CLEAR: all fixed keys absent. KNOWN_COMPLETE: the records present are provably all of them. UNVERIFIABLE: completeness cannot be established. */
export type LegacySlashStatus = 'CLEAR' | 'KNOWN_COMPLETE' | 'UNVERIFIABLE';
interface SlashProbe { status: LegacySlashStatus; present: Map<string, string>; refused: number }
const UNREADABLE = Object.freeze({ unreadable: true });
/** Tenant hashes under which 3.0.0 can have written `t/<hash16>/...`: its tenant key was installationId, else cloudId (security/resolveTenantKey.ts), taken from the invocation context. */
export function legacyTenantHashes(request: any): string[] {
  const c = request?.context; const id = resolveTenantIdentity(c);
  const tokens = [c?.installationId, c?.cloudId, id?.cloudId, id?.tenantKey, c?.siteUrl, c?.hostUrl];
  return [...new Set(tokens.filter(isValidTenantToken).map((t) => tenantHash16(t.trim())))].sort();
}
/** A read of a historical key that never throws: a refused key is counted, not propagated. */
async function readHistorical(key: string): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const r = await attempt('READ_HISTORICAL', () => kvs.get(key));
  return r.ok ? { ok: true, value: r.value === null ? undefined : r.value } : { ok: false };
}
/** Strict point read. A historical slash key the platform refuses reads as UNREADABLE (never absent), so it can neither be mistaken for deleted nor abort the run. */
async function readStrict(k: string): Promise<unknown> {
  if (!isHistoricalSlashKey(k)) return kvs.get(k);
  const r = await readHistorical(k);
  return r.ok ? r.value : UNREADABLE;
}
export async function probeHistoricalSlashKeys(hashes: readonly string[]): Promise<SlashProbe> {
  const present = new Map<string, string>(); let refused = 0; let anyPresent = false; let unproven = false;
  for (const hash of hashes) {
    const [countKey, latestKey, , , errKey] = historicalFixedKeys(hash);
    const vals = new Map<string, unknown>(); let hashRejected = 0;
    for (const k of historicalFixedKeys(hash)) { const r = await readHistorical(k); if (!r.ok) { hashRejected++; continue; } if (r.value !== undefined) { vals.set(k, r.value); present.set(k, h16(r.value)); } }
    const latest = vals.get(latestKey);
    let byIdPresent = false;
    if (typeof latest === 'string' && COLLECT_SNAPSHOT_ID_RE.test(latest)) {
      const bk = historicalByIdKey(hash, latest); const r = await readHistorical(bk);
      if (!r.ok) hashRejected++; else if (r.value !== undefined) { byIdPresent = true; present.set(bk, h16(r.value)); }
    }
    refused += hashRejected;
    if (vals.size === 0 && !byIdPresent) continue;
    anyPresent = true;
    // Everything this tenant has under the historical prefix is known only when exactly one snapshot was ever counted and it is the one latestId names.
    const knownComplete = hashRejected === 0 && vals.get(countKey) === 1 && byIdPresent && !vals.has(errKey);
    if (!knownComplete) unproven = true;
  }
  const status: LegacySlashStatus = refused > 0 || unproven ? 'UNVERIFIABLE' : anyPresent ? 'KNOWN_COMPLETE' : 'CLEAR';
  return { status, present, refused };
}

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
    for (const [k, v] of r.values) { chainKeys.push(k); chainHashes.set(k, r.present.get(k) as string); if (typeof v?.snapshotKey === 'string' && SNAPSHOT_ID_RE.test(v.snapshotKey)) registered.add(v.snapshotKey); else unregisteredChain++; }
  }
  return { head: head ?? null, chainKeys, chainHashes, registered, unregisteredChain, named };
}

interface Dataset {
  complete: boolean; fingerprint: string; snapshotCount: number; keys: string[]; hashes: string[]; ptr: Record<string, string | null>; legacy: string | null;
  mode: 'FULL' | 'TRANCHE'; completeness: 'PROVEN' | 'IDENTIFIED_ONLY'; range: { from: number; to: number } | null; moreCollections: number;
  legacySlash: LegacySlashStatus; legacyHashes: string[];
}
const NONE: Dataset = { complete: false, fingerprint: '', snapshotCount: 0, keys: [], hashes: [], ptr: {}, legacy: null, mode: 'FULL', completeness: 'IDENTIFIED_ONLY', range: null, moreCollections: 0, legacySlash: 'UNVERIFIABLE', legacyHashes: [] };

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
  return { complete: true, fingerprint, snapshotCount: keys.filter((k) => k.startsWith(SNAPSHOT_KEY_PREFIX)).length, keys, hashes, ptr: {}, legacy: null, mode: 'TRANCHE', completeness: 'IDENTIFIED_ONLY', range: { from: lo, to }, moreCollections: Math.max(0, head.lastIndex - to), legacySlash: 'UNVERIFIABLE', legacyHashes: [] };
}

/**
 * The COMPLETE authorisable dataset: the union of what the (eventually consistent) query lists and what strictly read membership names, each
 * confirmed present by a strict read and bound to the exact value it holds now. Single records (pointers, index, chain head, legacy chain) are
 * bound by value hash too. A dataset larger than one authorisation can cover is handled as a tranche (the oldest collections) instead.
 * completeness is PROVEN only when every stored snapshot is registered by a chain entry and no legacy record exists; otherwise the deletion
 * can only ever claim the records it identified.
 */
async function buildDataset(tenantPfx: readonly string[] = [], legacyHashes: readonly string[] = []): Promise<Dataset> {
  const deadline = Date.now() + BUDGET_MS;
  const candidates = new Set<string>(); let listingComplete = true;
  for (const prefix of [...PREFIXES, ...tenantPfx]) {
    const { keys, complete } = await listPrefix(prefix, FINGERPRINT_MAX_PAGES);
    if (!complete) listingComplete = false;
    keys.forEach((k) => candidates.add(k));
  }
  if (!listingComplete || candidates.size > MANIFEST_MAX_KEYS + 50) return buildTranche(deadline);
  const m = await membership();
  m.named.forEach((k) => candidates.add(k)); m.registered.forEach((k) => candidates.add(k)); m.chainKeys.forEach((k) => candidates.add(k));
  // Historical slash keys: direct reads of the known fixed keys only (never a prefix query); what is present joins the dataset, what cannot be read makes completeness UNVERIFIABLE.
  const slash = await probeHistoricalSlashKeys(legacyHashes);
  const knownReads = new Map<string, string>(m.chainHashes); slash.present.forEach((h, k) => { candidates.add(k); knownReads.set(k, h); });
  if (candidates.size > MANIFEST_MAX_KEYS + 50) return buildTranche(deadline);
  const all = [...candidates].sort();
  const { present, complete } = await readPresent(all, deadline, undefined, knownReads);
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
  const completeness: Dataset['completeness'] = snapshotKeys.every((k) => m.registered.has(k)) && m.unregisteredChain === 0 && legacy === null && (!chainPresent || m.head !== null) && slash.status !== 'UNVERIFIABLE' ? 'PROVEN' : 'IDENTIFIED_ONLY';
  const fingerprint = sha(JSON.stringify(['FULL', keys, hashes, ptr, legacy, completeness, slash.status]));
  return { complete: true, fingerprint, snapshotCount: snapshotKeys.length, keys, hashes, ptr, legacy, mode: 'FULL', completeness, range: null, moreCollections: 0, legacySlash: slash.status, legacyHashes: [...legacyHashes] };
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
async function deleteIfAuthorised(key: string, authorisedHash: string | null | undefined): Promise<{ status: 'GONE' | 'DELETED' | 'CHANGED' | 'FAILED'; code?: string }> {
  const v = await kvs.get(key);
  if (v === undefined || v === null) return { status: 'GONE' };
  if (authorisedHash == null || h16(v) !== authorisedHash) return { status: 'CHANGED' };
  const r = await attempt('DELETE_POINTER', () => kvs.delete(key));
  return r.ok === false ? { status: 'FAILED', code: r.code } : { status: 'DELETED' };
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
async function runBatch(job: any): Promise<any> {
  const deadline = Date.now() + BUDGET_MS;
  const keys: string[] = job.keys;
  const hashes: string[] = job.hashes;
  const ptr: Record<string, string | null> = job.ptr ?? {};
  const ledger = failureLedger();                       // every failed storage operation is recorded here and downgrades the final status
  let failed = 0;
  const kept = new Set<string>();                       // authorised-by-key but changed since: outside the authorisation
  const tranche = job.mode === 'TRANCHE';
  if (!tranche) for (const k of POINTER_KEYS) { const r = await deleteIfAuthorised(k, ptr[k]); if (r.status === 'FAILED') { failed++; ledger.record(r.code ?? 'DELETE_POINTER'); } if (r.status === 'CHANGED') kept.add(k); }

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
  // A historical slash key is deleted on its own with a structured outcome (the platform may refuse it); a refusal is counted and recorded and keeps the job open. It never rides in a batch whose rejection would hide the other keys' outcome.
  for (const k of todo.filter(isHistoricalSlashKey)) { const r = await attempt('DELETE_HISTORICAL', () => kvs.delete(k)); if (r.ok === false) { failed++; ledger.record(r.code); } }
  const batchTodo = todo.filter((k) => !isHistoricalSlashKey(k));
  for (let i = 0; i < batchTodo.length; i += PAGE) {
    const res = await attempt('BATCH_DELETE', () => kvs.batchDelete(batchTodo.slice(i, i + PAGE).map((key) => ({ key }))) as Promise<any>);
    if (res.ok === false) { failed += Math.min(PAGE, batchTodo.length - i); ledger.record(res.code); } else { const nf = res.value?.failedKeys?.length ?? 0; failed += nf; if (nf > 0) ledger.record('BATCH_DELETE:FAILED_KEYS'); }
  }
  const verifyTodo = await presentWithHash(todo);
  const survived = todo.filter((k) => verifyTodo.present.has(k));
  if (survived.length > 0 && failed === 0) failed += survived.length;
  let housekeepingFailures = 0;                          // cursor and progress-record operations: an optimisation, so a failure never blocks, but it is counted and reported
  if (failed === 0 && complete) { const c = await attempt('SET_CURSOR', () => kvs.set(DELETE_PROGRESS_KEY, { jobId: job.jobId, next }, { ttl: { unit: 'DAYS', value: 90 } })); if (c.ok === false) housekeepingFailures++; }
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
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'PARTIAL', deleted: total, failed, failureCodes: ledger.codes }));
    return { ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE', failureCodes: ledger.codes, ...progress(), reason: 'Some stored evidence could not be deleted. Run the deletion again to remove the remainder.' };
  }
  if (!atEnd || stillAuthorised.length > 0 || pointersLeft.some((k) => !kept.has(k))) {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'CONTINUE', deleted: total }));
    return { ok: true, status: 'IN_PROGRESS', ...progress(), reason: 'Deletion is in progress. Continue until it reports DELETED or DELETED_IDENTIFIED.' };
  }

  if (tranche) {
    // A tranche removes only its own records: no pointers, head or legacy chain, and no survivor sweep (the rest of the dataset is meant to remain).
    const pr1 = await attempt('DELETE_PROGRESS', () => kvs.delete(DELETE_PROGRESS_KEY)); if (pr1.ok === false) housekeepingFailures++;
    const jr1 = await attempt('DELETE_JOB', () => kvs.delete(DELETE_JOB_KEY));
    if (jr1.ok === false) {
      return { ok: false, status: 'PARTIAL', reasonCode: 'FINALISE_FAILED', deleted: total, remaining: 0, reason: 'This part of the identified evidence is deleted but the deletion could not be closed. Run the deletion again to close it.' };
    }
    if (kept.size > 0) return { ok: false, status: 'PARTIAL', reasonCode: 'RECORDS_OUTSIDE_AUTHORISATION', deleted: total, remaining: kept.size, reason: `${kept.size} stored record(s) changed after you reviewed them and were kept. Review again to see the rest.` };
    const hd: any = await kvs.get(CHAIN_HEAD_KEY);
    const moreCollections = Number.isInteger(hd?.lastIndex) ? Math.max(0, hd.lastIndex - (job.range?.to ?? 0)) : 0;
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'TRANCHE_DONE', deleted: total, moreCollections }));
    return { ok: true, status: 'TRANCHE_DELETED', deleted: total, remaining: 0, moreCollections, reason: `The oldest part of the stored evidence is deleted (${total} records). ${moreCollections} more collection(s) remain: select "Review what will be deleted" again to continue until no further records are identified.` };
  }

  // Everything authorised by key is gone. Look for records that survive outside the authorisation (strict membership plus a query sweep).
  const known = new Set(keys);
  const sweep = new Set<string>();
  const mm = await membership();
  for (const k of [...mm.chainKeys, ...mm.registered, ...mm.named]) if (!known.has(k)) sweep.add(k);
  for (const pf of [...PREFIXES, ...(Array.isArray(job.tenantPrefixes) ? job.tenantPrefixes.filter((x: unknown) => typeof x === 'string') : [])]) for (const k of (await listPrefix(pf, FINGERPRINT_MAX_PAGES)).keys) if (!known.has(k)) sweep.add(k);
  // The historical slash keys: a fresh direct-read probe. A key present now that was not authorised is kept and reported; a refused read downgrades the claim below.
  const slashNow = await probeHistoricalSlashKeys(Array.isArray(job.legacyHashes) ? job.legacyHashes : []);
  slashNow.present.forEach((_h, k) => { if (!known.has(k)) sweep.add(k); });
  const survivors = (await presentWithHash([...sweep])).present;
  survivors.forEach((_h, k) => kept.add(k));
  const chainSurvives = [...kept].some((k) => k.startsWith(CHAIN_ENTRY_PREFIX));
  if (!chainSurvives) {
    const hr = await deleteIfAuthorised(CHAIN_HEAD_KEY, ptr[CHAIN_HEAD_KEY]); if (hr.status === 'FAILED') { failed++; ledger.record(hr.code ?? 'DELETE_POINTER'); } if (hr.status === 'CHANGED') kept.add(CHAIN_HEAD_KEY);
    const lg = await kvs.get(HASH_CHAIN_STORAGE_KEY);
    if (lg !== undefined && lg !== null) {
      if (job.legacy != null && h16(lg) === job.legacy) { const lr = await attempt('DELETE_LEGACY_CHAIN', () => kvs.delete(HASH_CHAIN_STORAGE_KEY)); if (lr.ok === false) { failed++; ledger.record(lr.code); } } else kept.add(HASH_CHAIN_STORAGE_KEY);
    }
  }
  if (failed > 0) {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'PARTIAL', deleted: total, failed, failureCodes: ledger.codes }));
    return { ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE', failureCodes: ledger.codes, deleted: total, remaining: 1, reason: 'Some stored evidence could not be deleted. Run the deletion again to remove the remainder.' };
  }
  const pr2 = await attempt('DELETE_PROGRESS', () => kvs.delete(DELETE_PROGRESS_KEY)); if (pr2.ok === false) housekeepingFailures++;
  const jr2 = await attempt('DELETE_JOB', () => kvs.delete(DELETE_JOB_KEY));
  if (jr2.ok === false) {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'FINALISE_FAILED', deleted: total }));
    return { ok: false, status: 'PARTIAL', reasonCode: 'FINALISE_FAILED', deleted: total, remaining: kept.size, reason: 'The authorised evidence is deleted but the deletion could not be closed. Run the deletion again to close it.' };
  }
  if (kept.size > 0) {
    console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'OUTSIDE_AUTHORISATION', deleted: total, outside: kept.size }));
    return { ok: false, status: 'PARTIAL', reasonCode: 'RECORDS_OUTSIDE_AUTHORISATION', deleted: total, remaining: kept.size, reason: `${kept.size} stored record(s) were not part of what you authorised, or changed after you reviewed it, and were kept. The authorised evidence is deleted. Review again to see and delete the rest.` };
  }
  console.log('[FT_DELETE_SNAPSHOTS]', JSON.stringify({ phase: 'DONE', deleted: total, completeness: job.completeness, scope: job.completeness === 'PROVEN' ? 'PROVEN_ALL' : 'IDENTIFIED_AND_AUTHORISED_ONLY' }));
  // PROVEN needs the historical-key probe to be established both when the deletion was authorised and now. A job without that record (opened by code that did not probe), or a refused read, is never PROVEN.
  const legacyNow: LegacySlashStatus = job.legacySlash === 'CLEAR' || job.legacySlash === 'KNOWN_COMPLETE' ? (slashNow.status === 'UNVERIFIABLE' ? 'UNVERIFIABLE' : job.legacySlash) : 'UNVERIFIABLE';
  if (job.completeness === 'PROVEN' && legacyNow === 'UNVERIFIABLE') {
    return { ok: true, status: 'DELETED_IDENTIFIED', reasonCode: 'LEGACY_SLASH_KEYS_NOT_VERIFIABLE', deleted: total, remaining: 0, completeness: 'IDENTIFIED_ONLY', legacyKeyProbe: legacyNow, reason: `${total} identified and authorised records were deleted. Earlier versions stored refresh records under keys the storage platform may not list or confirm as absent, so it cannot be verified that no older records remain. Nothing further can be listed from here.`, note: IDENTIFIED_PLATFORM_NOTE };
  }
  if (job.completeness !== 'PROVEN') {
    // Records written by earlier versions are not registered anywhere, so only the records that were identified can be claimed.
    return { ok: true, status: 'DELETED_IDENTIFIED', reasonCode: 'LEGACY_RECORDS_NOT_PROVEN', deleted: total, remaining: 0, completeness: 'IDENTIFIED_ONLY', legacyKeyProbe: legacyNow, reason: `${total} identified and authorised records were deleted. This evidence includes records created by an earlier version that are not registered anywhere, so it cannot be proven that nothing older remains. Review again: anything still stored will be listed and can be deleted.`, note: IDENTIFIED_PLATFORM_NOTE };
  }
  return { ok: true, status: 'DELETED', deleted: total, remaining: 0, completeness: 'PROVEN', legacyKeyProbe: legacyNow, note: PLATFORM_NOTE };
}

export const handler = async (request: any): Promise<any> => {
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
      const d = await buildDataset(tenantPrefixesOf(request), legacyTenantHashes(request));
      if (!d.complete) return logCall(action, fail('DATASET_TOO_LARGE_TO_VERIFY', 'The stored evidence could not be enumerated completely enough to authorise a deletion, so none is offered. Try again shortly; nothing was changed.'));
      const token = newToken();
      await kvs.set(DELETE_TOKEN_KEY, { tokenHash: bindHash(token, adminId), issuedAtMs: nowMs, expiresAtMs: nowMs + TOKEN_MS, fingerprint: d.fingerprint, keys: d.keys, hashes: d.hashes, ptr: d.ptr, legacy: d.legacy, mode: d.mode, completeness: d.completeness, range: d.range, legacySlash: d.legacySlash, legacyHashes: d.legacyHashes }, { ttl: { unit: 'MINUTES', value: 10 } });
      return logCall(action, { ok: true, status: 'PREVIEW', snapshotCount: d.snapshotCount, countComplete: true, mode: d.mode, completeness: d.completeness, legacyKeyProbe: d.legacySlash, moreCollections: d.moreCollections, confirmationToken: token, expiresInMinutes: 10 }, { snapshots: d.snapshotCount, fingerprintRef: d.fingerprint.slice(0, 8) });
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
      // A job that recorded no tenant prefixes (opened by an earlier version with no installation identity, or by 3.0.0 before tenant prefixes were stored) never listed the tenant-first keys: it can finish, but can never be claimed PROVEN.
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
    const d = await buildDataset(tenantPfx, legacyTenantHashes(request));
    if (!d.complete) return logCall(action, fail('DATASET_TOO_LARGE_TO_VERIFY', 'The stored evidence could not be enumerated completely enough to confirm, so nothing was deleted.'));
    if (d.fingerprint !== rec.fingerprint) return logCall(action, fail('CONFIRMATION_STALE', 'The stored evidence changed after the preview. Review it again before deleting.'), { fingerprintRef: d.fingerprint.slice(0, 8), storedFingerprintRef: String(rec.fingerprint).slice(0, 8), ...diag });

    if (!Array.isArray(rec.keys) || !rec.keys.every((k: unknown) => typeof k === 'string') || !Array.isArray(rec.hashes) || rec.hashes.length !== rec.keys.length) return logCall(action, fail('CONFIRMATION_INVALID', 'The confirmation is not valid. Start again.'));
    // The authorised key list is the one the administrator was shown, and it must equal what is stored now (the fingerprint covers both).
    const job = { jobId: newToken(), startedAtMs: nowMs, fingerprintRef: d.fingerprint.slice(0, 16), keys: rec.keys, hashes: rec.hashes, ptr: rec.ptr ?? {}, legacy: rec.legacy ?? null, mode: rec.mode === 'TRANCHE' ? 'TRANCHE' : 'FULL', completeness: rec.completeness === 'PROVEN' ? 'PROVEN' : 'IDENTIFIED_ONLY', range: rec.range ?? null, tenantPrefixes: tenantPfx, legacySlash: rec.legacySlash === 'CLEAR' || rec.legacySlash === 'KNOWN_COMPLETE' ? rec.legacySlash : 'UNVERIFIABLE', legacyHashes: Array.isArray(rec.legacyHashes) ? rec.legacyHashes.filter((x: unknown) => typeof x === 'string') : [] };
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
