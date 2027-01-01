/**
 * CollectionExecutor (R66 integration B): the Lane 2 `BatchExecutor` seam implemented over the real collection rules, for BOTH contexts, with the context made
 * structural rather than a convention:
 *
 *   SCHEDULED_APP    the executor is given a `JiraAppPort` ONLY: typed methods that read as the app (users search, app project listing, permission schemes). There is no
 *                    method that could read as a person, so a scheduled or queue invocation cannot assume administrator context even by mistake. A dataset the app is not
 *                    PROVEN able to read (permission schemes before the readability spike, project scheme mapping, roles, group lookups) is never attempted: the job plan marks it
 *                    NOT_ATTEMPTED with a reason (see `planForContext`), the run is PARTIAL, and nothing is ever COMPLETE from the end of pagination alone.
 *   ADMIN_INITIATED  driven synchronously by the administrator start-job resolver, which additionally supplies an `AdminProjectPort` (the administrator's own project listing).
 *                    That listing is what lets `projects` reach COMPLETE through the existing by-project-ID comparison. Deep grant datasets stay on the existing synchronous
 *                    administrator path (they are NOT_ATTEMPTED here, reason ADMIN_DEEP_DATASETS_USE_EXISTING_SYNC_PATH).
 * What is real: the same endpoints, page size, empty-page end for accounts, `projectPageVerdict`, project identity by Jira project ID, record anomalies (missing identity, duplicates,
 * repeated page), and `finalizeDatasetCoverage` (the coverage invariants), all through the QuotaGovernor (budgets, Retry-After, 429). What is bounded differently from the one-shot
 * handler: accounts repeated across NON-ADJACENT pages are not detected (only an identical adjacent page, a duplicate inside a page and a missing identity are), because the full
 * identity set is not kept across invocations. A stored account record carries the account type and active flag only: no account id, name or e-mail is ever stored.
 *
 * Evidence is written as final immutable chunks (key `ft:gov:v1:chunk:<datasetId>:<index>`, one chunk per batch, create-only, an equal replay is a success, a different body is an
 * integrity failure), sealed per dataset by writing the dataset manifest, and committed through Integration A's publication contract (`publishDatasets`) under the job's fencing token.
 * No value is larger than the chunk budget (192 KiB < 240 KiB). Nothing here calls Jira with a user identity, reads a request, or holds module-level state.
 */
import { COLLECTION_POLICY } from '../../domain/enterprise/collection/policy';
import { canonicalJson, sha256Hex } from '../../domain/enterprise/canonical';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import { COVERAGE_DATASETS, projectIdOf, projectPageVerdict, type CoverageState } from '../../resolvers/coverage';
import { buildManifest, deriveDatasetId, startJob, validateChunkManifest, CHUNK_BYTE_BUDGET, type BuiltChunk, type ChunkManifest, type ChunkRef, type DatasetKind } from '../../domain/enterprise/shardedEvidence';
import { READ_CONCURRENCY, checkChunk, finishVerify, type VerifyResult } from '../../domain/enterprise/shardedEvidence';
import { publishDatasets } from '../../domain/enterprise/publication';
import type { ChainPort, KvStore } from '../../domain/enterprise/kvPort';
import { chunkKey, chunkKeyAddr, chunkMetaKey, verifyMarkKey, verifyMarkPrefix, manifestKey, ttlFor, KEY_FAMILIES } from '../../domain/enterprise/storageKeys';
import { chunkSha8, getChunkValue, LEGACY_SHA8, UNIT_MAX, entryOf, joinEntries, splitEntries, unitsAt, sha8At, unitsOfBytes } from '../../domain/enterprise/chunkAddress';
import { KEYED_FP, buildCheckpoint, nextPendingKey, COLLECTION_ORDER, type Checkpoint, type DatasetProgress, type ProgressKey } from '../../domain/enterprise/collection/checkpoint';
import { readTimesBasis, planCollection, finalizeDatasetCoverage, type AppReadability, type AppReadableKey, type DatasetFacts, type DatasetPlanItem } from '../../domain/enterprise/collection/planner';
import type { BatchContext, BatchExecutor, BatchOutcome } from '../../domain/enterprise/collection/runner';
import { attempt, attemptSync } from '../../shared/outcome';
import type { CollectionKind, JobRecord } from '../../domain/enterprise/collection/jobModel';
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import type { DatasetPlanLite } from '../../domain/enterprise/collection/admission';
import type { JobStore } from '../../domain/enterprise/collection/jobStore';
import { isAlreadyExists } from '../kvlock';
import { claimReadBlock } from './readBudgetLedger';
import { TRACKED } from '../../domain/enterprise/grantAnalysis';
import type { KeyedRefProvider } from './keyedRefProvider';
import type { TransportRecorder } from './transportPrincipalRecorder';
import { buildAttestedManifestV2 } from '../../domain/enterprise/collection/attestationWriterV2';
import { identityOfSealedDataset, principalOfIdentity } from '../../domain/enterprise/collection/authority';
import type { AttestationKeyProvider } from '../../domain/enterprise/collection/attestationV2';
import type { QuotaGovernor } from '../../domain/enterprise/collection/quotaGovernor';

/**
 * G1 OWNER-DECISION DEPENDENCY, isolated here. A checkpoint written BEFORE G1 holds an UNKEYED received-order digest of the page's account ids in `lastChunkSha256`.
 *   REFUSE        (default, fail closed) a job whose accounts checkpoint carries a legacy digest is not continued (dataset FAILED, LEGACY_FINGERPRINT_UNSUPPORTED). No unkeyed digest is computed by new code.
 *   COMPARE_ONCE  the legacy digest is compared once, transiently, with the first page read after the resume (the page's received-order digest is held in memory only), then replaced by a keyed value.
 * Neither migrates, rewrites or resets a stored checkpoint. Changing the default needs the owner's decision; it is not taken here.
 */
export const LEGACY_FINGERPRINT_POLICY_DEFAULT: 'REFUSE' | 'COMPARE_ONCE' = 'REFUSE';

/** Reads as the APP. The only Jira surface a scheduled or queue invocation receives. */
export interface JiraAppPort {
  usersSearch(startAt: number, maxResults: number): Promise<HttpResponseLike>;
  projectSearch(startAt: number, maxResults: number): Promise<HttpResponseLike>;
  permissionSchemes(): Promise<HttpResponseLike>;
}
/** The administrator's own project listing. Supplied only by the administrator-context driver; never available to a scheduled or queue invocation. */
export interface AdminProjectPort { projectSearch(startAt: number, maxResults: number): Promise<HttpResponseLike> }

/**
 * The administrator's per-project grant reads (R68 B1): the deep datasets of an ADMIN_INITIATED FULL collection. Supplied only by the administrator-context driver (collection module provider);
 * never available to a scheduled or queue invocation (the static asUser test pins that). Four read-only GETs; the scheme list is the app-level one (same as the scheduled dataset).
 */
export interface AdminGrantsPort {
  permissionSchemes(): Promise<HttpResponseLike>;
  projectScheme(key: string): Promise<HttpResponseLike>;
  projectRoles(key: string): Promise<HttpResponseLike>;
  projectRole(key: string, roleId: string): Promise<HttpResponseLike>;
}

/** Upper bound on one emergency-stop check; beyond it the batch stops (fail-safe). */
export const STOP_CHECK_TIMEOUT_MS = 2_000;
/** A moved listing (overlap read mismatch) is restarted from the beginning at most this many times; after that the dataset is sealed with LISTING_MOVED (never COMPLETE). */
/**
 * MEMORY BOUNDS. Sizes are the stored byteLength of the manifest's chunk refs, known BEFORE anything is read, so a
 * dataset that would not fit is refused up front with a named reason instead of exhausting the function's memory.
 *   ITEMS_CACHE_MAX_BYTES : the sealed-dataset items kept between batches (projects, permission schemes, scheme mapping); past it the cache is emptied, and a dataset alone over it is not cached at all.
 *   MATERIALIZE_MAX_BYTES : the most chunk text ONE step (items of one dataset, the interim run, the final commit) may hold in memory at once.
 */
export const ITEMS_CACHE_MAX_BYTES = 32 * 1024 * 1024;
export const MATERIALIZE_MAX_BYTES = 128 * 1024 * 1024;
export class MemoryBoundExceeded extends Error { constructor(readonly bytes: number, readonly limit: number) { super('MEMORY_BOUND_EXCEEDED'); this.name = 'MemoryBoundExceeded'; } }
/** The final check keeps its position in the store, so the size of a run is bounded by what one lease can finish in time, not by memory. Refused BEFORE any read, named FINAL_CHECK_TOO_LARGE. */
export const FINAL_CHECK_MAX_BYTES = 512 * 1024 * 1024;
export const MAX_FINAL_CHECK_PIECES = 4_000;
const FINAL_CHECK_MARK_EVERY = 64;
const refBytes = (chunks: ReadonlyArray<{ byteLength: number }>): number => chunks.reduce((n, c) => n + c.byteLength, 0);
/** How many addresses (salts) a chunk body may try before failing closed. */
export const CHUNK_ADDRESS_ATTEMPTS = 16;
export const MAX_LISTING_RESTARTS = COLLECTION_POLICY.listingRestartsMax;
export interface ExecutorDeps {
  /** True when collection must stop NOW (administrator kill-switch or deletion in progress). Checked between pages; absent = never. */
  readonly emergencyStop?: () => Promise<boolean>;
  readonly kv: KvStore;
  /** Test seam: storage reads per minute per executor (default COLLECTION_POLICY.kvReadBudgetPerMinute). */
  readonly kvReadBudgetPerMinute?: number;
  readonly store: JobStore;
  readonly clock: Clock;
  readonly chain: ChainPort;
  readonly jira: JiraAppPort;
  readonly adminListing?: AdminProjectPort;
  readonly adminGrants?: AdminGrantsPort;
  /** Scheduled (app identity) grant reads and the app read access that was PROVEN for them. Both absent by default: the scheduled plan then never attempts the deep datasets. */
  readonly appGrants?: AdminGrantsPort;
  readonly appReadability?: Partial<Record<AppReadableKey, AppReadability>>;
  readonly pageSize?: number;
  readonly pagesPerBatch?: number;
  /** R77 TTV (default OFF, flag ENTERPRISE_FIRST_SLICE): administrator jobs collect the cheap, decision-bearing datasets first and publish what is already sealed before a quota wait. */
  readonly firstSlice?: boolean;
  /** G1: the keyed-reference provider (purpose `collection-page-fp`). Absent: the accounts dataset is not collected (FINGERPRINT_KEY_UNAVAILABLE), never collected with a weaker or unkeyed fingerprint. */
  readonly refKeys?: KeyedRefProvider;
  readonly legacyFingerprintPolicy?: 'REFUSE' | 'COMPARE_ONCE';
  /**
   * S1b attestation boundary (DEFAULT ABSENT; production never supplies it, so every manifest stays version 1 and no authority is established). When present AND enabled with a key
   * provider that has an installation binding, a dataset whose read was fully observed by the transport recorder is sealed as a version 2 manifest. `gate` comes from the trusted admission
   * context (the central administrator decision), never from this executor. Anything missing (no span, mixed principals, no gate, no provider) writes the ordinary version 1 manifest.
   */
  readonly attestation?: { readonly enabled: boolean; readonly recorder: TransportRecorder; readonly provider: AttestationKeyProvider | null; readonly gate: (job: JobRecord) => { verified: boolean; invocationDigest: string } | null };
}

/** R77 TTV order for an administrator FULL job under the flag: schemes (one call), projects, scheme mapping, roles (all per project), and the expensive account listing LAST (2 points per account). Same datasets, same coverage rules; only the order differs. */
export const FIRST_SLICE_ORDER: readonly ProgressKey[] = ['permissionSchemes', 'projects', 'projectSchemeMapping', 'projectRoles', 'accounts', 'globalAdminGroups'];

export class EvidenceIntegrityError extends Error { readonly code = 'INTEGRITY_FAILURE'; constructor(m: string) { super(m); this.name = 'EvidenceIntegrityError'; } }
const SCHEMA = 'ft.dataset@1';
const iso = (ms: number): string => new Date(ms).toISOString();
const isCoverage = (k: string): k is DatasetKind => (COVERAGE_DATASETS as readonly string[]).includes(k);
/** Datasets this executor can collect in each context. Everything else in a plan is demoted to NOT_ATTEMPTED by `planForContext`. */
const IMPLEMENTED: Readonly<Record<'SCHEDULED_APP' | 'ADMIN_INITIATED', readonly ProgressKey[]>> = Object.freeze({ SCHEDULED_APP: ['accounts', 'projects', 'permissionSchemes', 'projectSchemeMapping', 'projectRoles'], ADMIN_INITIATED: ['accounts', 'projects', 'permissionSchemes', 'projectSchemeMapping', 'projectRoles'] });

/**
 * The coverage-aware plan of a job for a context, restricted to what this executor really implements. Used as the admission `planFor`, so the job record itself says what was
 * and was not attempted (never silently skipped). `appReadability` is the proven app read access (default: every key UNVERIFIED, so permission schemes are not attempted).
 */
export function planForContext(contextKind: 'ADMIN_INITIATED' | 'SCHEDULED_APP', collectionKind: CollectionKind, appReadability: Partial<Record<AppReadableKey, AppReadability>> = {}): DatasetPlanLite {
  const plan = planCollection({ contextKind, collectionKind, appReadability });
  const ok = new Set(IMPLEMENTED[contextKind]);
  const reasonFor = (k: ProgressKey): string => (contextKind === 'ADMIN_INITIATED' ? (k === 'globalAdminGroups' ? 'GROUP_LOOKUP_NOT_IN_RUNTIME' : 'ADMIN_DEEP_DATASETS_USE_EXISTING_SYNC_PATH') : (k === 'globalAdminGroups' ? 'GROUP_LOOKUP_NOT_IN_RUNTIME' : 'NOT_IMPLEMENTED_IN_APP_RUNTIME'));
  const datasets: ProgressKey[] = []; const notAttempted: Array<{ kind: ProgressKey; reason: string }> = [];
  for (const i of plan.items) {
    if (i.action === 'COLLECT') { if (ok.has(i.kind)) datasets.push(i.kind); else notAttempted.push({ kind: i.kind, reason: reasonFor(i.kind) }); }
    else if (i.action === 'NOT_ATTEMPTED' && i.reason !== null) notAttempted.push({ kind: i.kind, reason: i.reason });
  }
  return { datasets, notAttempted };
}

type Outcome = Awaited<ReturnType<QuotaGovernor['execute']>>;

const CHUNK_PREFIX = KEY_FAMILIES.DATASET_CHUNK.prefix;
const isAddressedChunkKey = (k: string): boolean => k.startsWith(CHUNK_PREFIX) && /:[0-9]{10}:[0-9a-f]{8}$/.test(k);
/** The 9-character piece entries (address + size in units) of a manifest's chunk list. */
export const entriesOfRefs = (refs: ReadonlyArray<{ sha256: string; byteLength: number }>): string => refs.map((c) => entryOf(chunkSha8(c.sha256), c.byteLength)).join('');
/** Read-through cache for content-addressed chunk values only (bounded; the key names the content, so a cached value is never stale). Everything else passes straight through. */
export const CHUNK_CACHE_MAX_ENTRIES = 1_500;
/** ASSUMPTION: about 50 MB of cached chunk text per executor at most (a chunk is at most CHUNK_BYTE_BUDGET; the cache is cleared, never grown past it). */
export const CHUNK_CACHE_MAX_BYTES = 50 * 1024 * 1024;
export function immutableChunkReads(kv: ExecutorDeps['kv'], limits: { entries?: number; bytes?: number; onStoreRead?: (key: string) => void | Promise<void> } = {}): ExecutorDeps['kv'] {
  const maxEntries = limits.entries ?? CHUNK_CACHE_MAX_ENTRIES, maxBytes = limits.bytes ?? CHUNK_CACHE_MAX_BYTES;
  const cache = new Map<string, unknown>(); let bytes = 0;
  const remember = (k: string, v: unknown): void => {
    const sized = attemptSync('CHUNK_CACHE_SIZE', () => Buffer.byteLength(JSON.stringify(v) ?? '', 'utf8'));
    if (!sized.ok) return;   // a value that cannot be measured is not cached (it is still returned to the caller)
    const size = sized.value;
    if (size > maxBytes) return;   // never cache a value that alone exceeds the whole allowance
    if (cache.size >= maxEntries || bytes + size > maxBytes) { cache.clear(); bytes = 0; }
    cache.set(k, v); bytes += size;
  };
  return {
    ...kv,
    get: async (k: string) => { if (isAddressedChunkKey(k) && cache.has(k)) return cache.get(k); await limits.onStoreRead?.(k); const v = await kv.get(k); if (v !== undefined && isAddressedChunkKey(k)) remember(k, v); return v; },
    set: ((...a: unknown[]) => Reflect.apply(kv.set as never, kv, a)) as never, delete: ((...a: unknown[]) => Reflect.apply(kv.delete as never, kv, a)) as never,   // writes pass straight through: a content-addressed key's value never changes, so a cached read is never stale
    list: (pfx: string, cur: string | null, lim: number) => kv.list(pfx, cur, lim),
    __cacheStats: () => ({ entries: cache.size, bytes }),
  } as ExecutorDeps['kv'];
}

/** The batch has used its storage read budget for this minute: it parks (WAIT_QUOTA / KV_READ_BUDGET) and resumes after the minute turns. Never surfaced as a failure. */
/** The per-minute read budget in force. The test seam can only LOWER it: it can never raise it above the policy value, so no setting (in production or elsewhere) can lift the safety margin below the platform limit. */
export const effectiveKvReadBudget = (seam: number | undefined): number => (typeof seam === 'number' && Number.isFinite(seam) && seam >= 1 ? Math.min(Math.floor(seam), COLLECTION_POLICY.kvReadBudgetPerMinute) : COLLECTION_POLICY.kvReadBudgetPerMinute);

/** One batch needs more STORE reads than the per-minute budget: waiting cannot help. */
/** An UPPER BOUND of the stored size of a dataset manifest from its piece count (fixed part: dataset, coverage with a basis of at most 300 characters, hashes, timestamps; per piece: one reference of index, byteLength, sha256 and count). The opening reads of the final check claim this, not the largest possible piece (24 units each), so they fit a minute that the piece reads still need; a test compares it with real manifests. */
export const manifestUnitsUpperBound = (pieceCount: number): number => unitsOfBytes(2_560 + 170 * Math.max(0, pieceCount));
export class KvReadBudgetBatchTooLarge extends Error { constructor(readonly needed: number, readonly budget: number) { super('KV_READ_BUDGET_BATCH_TOO_LARGE'); this.name = 'KvReadBudgetBatchTooLarge'; } }
export class KvReadBudgetWait extends Error { constructor(readonly resumeAfterMs: number) { super('KV_READ_BUDGET'); this.name = 'KvReadBudgetWait'; } }

/** The optional interim publication would not fit in the time left of this invocation: skip it (it never costs a failure or a killed invocation). */
class InterimNoTime extends Error { constructor() { super('INTERIM_NO_TIME'); this.name = 'InterimNoTime'; } }
const INTERIM_MIN_REMAINING_MS = 8_000;
/** ASSUMPTION for the interim publication budget: per chunk, one read plus (write, existence check, fence check) about 125 ms in total; measured in the harness at 3 sequential storage operations of 20 ms plus reads. It is a cost estimate, not a limit. */
const INTERIM_MS_PER_CHUNK = 125;

/**
 * The fence of a publication: the holder still owns the job. the lease must also be UNEXPIRED at the moment of the check (a holder whose lease has run out may be replaced at any instant,
 * so it must not write a commit marker even if nobody has taken over yet).
 */
export function leaseFence(store: { getJob(id: string): Promise<JobRecord | null> }, clock: { nowMs(): number }, jobId: string, holder: { generation: number }): { token: number; check: () => Promise<boolean> } {
  return { token: holder.generation, check: async (): Promise<boolean> => { const j = await store.getJob(jobId); return j !== null && j.state === 'RUNNING' && j.lease !== null && j.lease.generation === holder.generation && clock.nowMs() <= j.lease.expiresAtMs; } };
}
export class CollectionExecutor implements BatchExecutor {
  private readWindow = { minute: -1, used: 0 };
  private pacing = false;
  /** Clock time of the first accepted read of the current batch (null = nothing accepted yet): stored as the dataset's firstReadAtMs the first time. */
  private firstAcceptedMs: number | null = null;
  private markRead(): void { if (this.firstAcceptedMs === null) this.firstAcceptedMs = this.d.clock.nowMs(); }
  private readonly itemsCache = new Map<string, { items: any[]; bytes: number }>();
  private itemsCacheBytes = 0;
  /** Test/measurement view of the bounded caches. */
  cacheStats(): { itemsEntries: number; itemsBytes: number } { return { itemsEntries: this.itemsCache.size, itemsBytes: this.itemsCacheBytes }; }
  /** Count `n` storage reads against this minute's budget; over it: park until the next minute. Only while a batch runs (the commit path reads once and is not paced). */
  private batchReads = 0;
  /** Reads this executor may still do in `allowance.minute` (claimed from the installation-wide ledger in blocks), and the last block it claimed. */
  private allowance: { minute: number; left: number; block: number | undefined } = { minute: -1, left: 0, block: undefined };
  private readonly holderTag = 'x';   // informational only: the claim is the create-only key, not its value
  /**
   * Count `n` STORE reads. The reads are claimed in blocks from the installation-wide ledger (readBudgetLedger): across ALL executors of the installation (a worker, a restarted invocation, a stale
   * worker, the interim publication) the blocks of one UTC minute add up to the budget at most. Out of blocks = park until the next minute. Only while a batch runs.
   */
  private paceReads(n: number): void {
    if (!this.pacing) return;
    const budget = effectiveKvReadBudget(this.d.kvReadBudgetPerMinute);
    // a single batch that alone needs more reads than a whole minute allows can never fit: it ends with a NAMED reason, it is not parked again and again
    // a RESUMABLE step (the final check, which keeps its position in the store) only needs each single read to fit; any other step must fit whole
    if ((this.resumable ? n : this.batchReads + n) > budget) throw new KvReadBudgetBatchTooLarge(this.batchReads + n, budget);
    this.batchReads += n;
    this.pendingReads += n;
  }
  private pendingReads = 0;
  /** Storage units of the next read of a key whose size is known (a piece: from its checkpoint entry or manifest ref). Any other key counts as the maximum (24 units = the 240 KiB value limit). */
  private readonly unitHints = new Map<string, number>();
  private hint(key: string, units: number): void { if (this.unitHints.size > 8192) this.unitHints.clear(); this.unitHints.set(key, units); }
  /** Runs `fn` with every uncached storage read claimed in units from the installation-wide ledger (the final save and the early result are not batches, but they read storage all the same). */
  private resumable = false;
  private async paced<T>(fn: () => Promise<T>, resumable = false): Promise<T> { const was = this.pacing, wasR = this.resumable; this.pacing = true; this.resumable = resumable; this.batchReads = 0; this.pendingReads = 0; try { return await fn(); } finally { this.pacing = was; this.resumable = wasR; } }
  /** Refs of the pieces written in the current batch, in order (stored with the batch's meta record). */
  private pendingRefs: ChunkRef[] = [];
  private lastRef: ChunkRef | null = null;
  /** Settles the reads counted by `paceReads` against the ledger (async part; called before each storage read that matters). */
  /** Concurrent store reads of one executor settle one after another, so they never race each other for the same ledger block. */
  private settleChain: Promise<void> = Promise.resolve();
  private async settleReads(): Promise<void> {
    const prev = this.settleChain; let release: () => void = () => undefined;
    this.settleChain = new Promise<void>((r) => { release = r; });
    try { await prev; await this.settleReadsNow(); } finally { release(); }
  }
  private async settleReadsNow(): Promise<void> {
    if (!this.pacing || this.pendingReads === 0) return;
    const budget = effectiveKvReadBudget(this.d.kvReadBudgetPerMinute);
    const minute = Math.floor(this.d.clock.nowMs() / 60_000);
    if (this.allowance.minute !== minute) this.allowance = { minute, left: 0, block: undefined };
    while (this.allowance.left < this.pendingReads) {
      const c = await claimReadBlock(this.rawKv, minute, budget, this.holderTag, this.allowance.block);
      if (c.granted === 0) throw new KvReadBudgetWait((minute + 1) * 60_000 + 1_000);
      this.allowance.left += c.granted; this.allowance.block = (c.block + 1) % Math.max(1, Math.floor(budget / c.granted));
    }
    this.allowance.left -= this.pendingReads; this.pendingReads = 0;
  }
  private readonly d: ExecutorDeps;
  /** The UNCACHED store: the publication's re-verification must read what is stored, never a copy this executor read earlier. */
  private readonly rawKv: ExecutorDeps['kv'];
  /** The uncached store whose every read first claims its storage units (the final check, the early result): it never serves a copy. */
  private readonly claimedRaw: ExecutorDeps['kv'];
  constructor(deps: ExecutorDeps) {
    if (!deps || !deps.kv || !deps.store || !deps.clock || !deps.chain || !deps.jira) throw new Error('EXECUTOR_DEPS_INVALID');
    this.rawKv = deps.kv;
    const claim = async (k: string): Promise<void> => { this.paceReads(this.unitHints.get(k) ?? UNIT_MAX); await this.settleReads(); };
    this.claimedRaw = { ...deps.kv, get: async (k: string) => { await claim(k); return deps.kv.get(k); }, set: ((...a: unknown[]) => Reflect.apply(deps.kv.set as never, deps.kv, a)) as never, delete: ((...a: unknown[]) => Reflect.apply(deps.kv.delete as never, deps.kv, a)) as never, list: (pfx: string, cur: string | null, lim: number) => deps.kv.list(pfx, cur, lim) } as ExecutorDeps['kv'];
    this.d = { ...deps, kv: immutableChunkReads(deps.kv, { onStoreRead: async (k: string) => { this.paceReads(this.unitHints.get(k) ?? UNIT_MAX); await this.settleReads(); } }) };   // a content-addressed chunk never changes: read it from storage once per executor (seal, interim publication, commit and verification all read the same chunks)
  }
  /**
   * Between pages: stop the batch when the time budget is spent OR an emergency stop is in force (kill-switch flag or deletion). The stop check is bounded (STOP_CHECK_TIMEOUT_MS) and FAIL-SAFE: a check that
   * throws or does not answer in time counts as "stop", so a hanging store can never keep a batch reading. A stop only ends the batch (what was read is kept; state is never invented): the runner's own
   * check before the next batch abandons the job. NOT memoised: one small storage read per page is negligible beside a Jira call, and a stop must take effect at the very next page.
   */
  private async stopNow(ctx: { budget: { softExceeded(): boolean } }): Promise<boolean> {
    if (ctx.budget.softExceeded()) return true;
    const check = this.d.emergencyStop; if (!check) return false;
    const r = await attempt('EMERGENCY_STOP_CHECK', async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), STOP_CHECK_TIMEOUT_MS); });
      try { return await Promise.race([check().then((v) => v === true), timeout]); } finally { if (timer !== undefined) clearTimeout(timer); }
    });
    return r.ok ? r.value : true;   // FAIL-SAFE: a check that throws counts as "stop"
  }
  private get page(): number { return this.d.pageSize ?? 50; }
  private get pages(): number { return this.d.pagesPerBatch ?? 4; }

  private planItem(job: JobRecord, key: ProgressKey): DatasetPlanItem {
    const p = planCollection({ contextKind: job.contextKind, collectionKind: job.collectionKind, appReadability: job.contextKind === 'ADMIN_INITIATED' ? { permissionSchemes: 'SUPPORTED', projectSchemeMapping: 'UNVERIFIED', projectRoles: 'UNVERIFIED' } : (this.d.appReadability ?? { permissionSchemes: 'SUPPORTED' }) });
    const item = p.items.find((i) => i.kind === key && i.action === 'COLLECT');
    if (!item) throw new Error(`NO_PLAN_ITEM:${key}`);
    return item;
  }

  private nextCp(cp: Checkpoint, key: ProgressKey, patch: Partial<DatasetProgress>, ctx: BatchContext, before: { calls: number; points: number; r429: number; retries: number }, drop: ReadonlyArray<keyof DatasetProgress> = []): Checkpoint {
    const s = ctx.governor.stats;
    const merged: Record<string, unknown> = { ...cp.datasets[key], ...patch };
    if (this.firstAcceptedMs !== null && merged.firstReadAtMs === undefined) merged.firstReadAtMs = this.firstAcceptedMs;   // the first accepted read of this dataset's current pass
    for (const d of drop) delete merged[d];
    const r = buildCheckpoint({
      jobId: cp.jobId, planHash: cp.planHash, batchIndex: cp.batchIndex + 1, datasets: { ...cp.datasets, [key]: merged as unknown as DatasetProgress },
      counters: { jiraCalls: cp.counters.jiraCalls + (s.requests - before.calls), pointsEstimated: cp.counters.pointsEstimated + (s.pointsCharged - before.points), retries: cp.counters.retries + (s.retries - before.retries), http429: cp.counters.http429 + (s.burst429 + s.quota429 - before.r429), batches: cp.counters.batches + 1 },
      bufferHash: null,
    });
    if (!r.ok) throw new Error(`EXECUTOR_CHECKPOINT_INVALID:${(r.errors ?? []).join(',')}`);
    return r.value;
  }

  private chunkText(datasetId: string, index: number, items: unknown[]): string { return canonicalJson({ datasetId, index, items, schemaVersion: 1 }); }

  /**
 * Writes one chunk under its CONTENT-ADDRESSED key (index + first 8 hex of the body's sha256) and returns that 8-hex. Collision-safe: the 8 hex are only 32 bits and 00000000 is the
   * marker for chunks written before content addressing, so a body whose address is the marker, or whose address is already held by a DIFFERENT body, is written again with a small `salt` field
   * (1, 2, ...), which gives it another address. The search is deterministic (a retry of the same body lands on the same key and is recognised as already written) and bounded; only when every
   * candidate is taken does it fail closed with an integrity error. A stored body is never overwritten.
   */
  private async writeChunk(datasetId: string, index: number, text: string): Promise<string> {
    const base = JSON.parse(text) as Record<string, unknown>;
    for (let salt = 0; salt < CHUNK_ADDRESS_ATTEMPTS; salt++) {
      const body = salt === 0 ? text : canonicalJson({ ...base, salt } as never);
      const sha8 = chunkSha8(sha256Hex(body));
      if (sha8 === LEGACY_SHA8) continue;   // the marker is never a real address
      if (Buffer.byteLength(body, 'utf8') > CHUNK_BYTE_BUDGET) throw new Error('CHUNK_EXCEEDS_BUDGET');
      const key = chunkKeyAddr(datasetId, index, sha8);
      try { await this.d.kv.set(key, JSON.parse(body), { ttl: ttlFor('DATASET_CHUNK'), failIfExists: true }); this.lastRef = this.refOf(index, body); return sha8; } catch (e) { if (!isAlreadyExists(e)) throw e; }
      const cur = await this.d.kv.get(key);
      if (cur !== undefined && canonicalJson(cur as never) === body) { this.lastRef = this.refOf(index, body); return sha8; }   // this very body is already there (a retry)
      // held by another body (or vanished between the two calls): try the next address
    }
    throw new EvidenceIntegrityError(`chunk ${index}: no free content address`);
  }

  private refOf(index: number, body: string): ChunkRef { return { index, byteLength: Buffer.byteLength(body, 'utf8'), sha256: sha256Hex(body), count: (JSON.parse(body).items as unknown[]).length }; }

  /** One piece entry for the checkpoint: the content address (writeChunk) plus the size in storage units (the stored body may carry a small salt field: 64 bytes of margin). */
  private async writePiece(datasetId: string, index: number, text: string): Promise<string> {
    const sha8 = await this.writeChunk(datasetId, index, text); const ref = this.lastRef as ChunkRef; this.pendingRefs.push(ref);
    return entryOf(sha8, ref.byteLength);
  }

  /**
   * The sizes and hashes of the pieces this batch wrote, stored once (create-only; the key names the END index and the last piece's address, so an equal retry is a no-op and a restarted pass cannot collide).
   * Sealing reads these small records, not the pieces: a dataset of 80 MB is sealed with a few hundred units of storage reads instead of 8,000.
   */
  private async flushMeta(datasetId: string, from: number, entries: string, failed = 0): Promise<void> {
    const refs = this.pendingRefs; this.pendingRefs = []; if (refs.length === 0) return;
    const to = from + refs.length; const key = chunkMetaKey(datasetId, to, sha8At(entries, to - 1));
    try { await this.d.kv.set(key, { v: 1, from, to, failed, refs }, { ttl: ttlFor('DATASET_CHUNK'), failIfExists: true }); } catch (e) { if (!isAlreadyExists(e)) throw e; }
  }

  /** The refs of pieces 0..count-1 from the meta records of the batches (newest first, following `from`), or null when any record is missing or inconsistent (a run written before meta records). */
  private async metaOf(datasetId: string, count: number, entries: string): Promise<{ refs: ChunkRef[]; failed: number } | null> {
    const parts: ChunkRef[][] = []; let failed = 0; let end = count; let hops = 0;
    while (end > 0) {
      if (++hops > 4096) return null;
      const key = chunkMetaKey(datasetId, end, sha8At(entries, end - 1)); this.hint(key, unitsOfBytes(2_048));
      const v = (await this.d.kv.get(key)) as { v?: number; from?: number; to?: number; failed?: number; refs?: ChunkRef[] } | undefined;
      if (!v || v.v !== 1 || v.to !== end || !Number.isInteger(v.from) || (v.from as number) < 0 || (v.from as number) >= end || !Array.isArray(v.refs) || v.refs.length !== end - (v.from as number)) return null;
      parts.unshift(v.refs); failed += Number.isInteger(v.failed) ? (v.failed as number) : 0; end = v.from as number;
    }
    const refs = parts.flat();
    if (refs.length !== count) return null;
    for (let i = 0; i < count; i++) { const r = refs[i]; if (!r || r.index !== i || typeof r.sha256 !== 'string' || !Number.isInteger(r.byteLength) || !Number.isInteger(r.count) || (sha8At(entries, i) !== LEGACY_SHA8 && chunkSha8(r.sha256) !== sha8At(entries, i))) return null; }
    return { refs, failed };
  }

  /**
   * Writes `items` as one or more chunks, each at most CHUNK_BYTE_BUDGET - 4096 bytes of canonical text (measured in UTF-8 bytes, like permissionSchemes). An item that alone does not fit is never written: it is
   * replaced by a small record of the same project with the named error PROJECT_RECORD_TOO_LARGE (kept visible in the dataset and counted as failed), so one oversized project can neither fail the dataset nor pass silently.
   */
  private async writeItemChunks(datasetId: string, written0: number, shas0: string, items: unknown[]): Promise<{ written: number; shas: string }> {
    let written = written0, shas = shas0; let cur: unknown[] = []; let failed = 0;
    const limit = CHUNK_BYTE_BUDGET - 4096; const size = (arr: unknown[]) => Buffer.byteLength(this.chunkText(datasetId, written, arr), 'utf8');
    for (const raw of items) {
      let it = raw;
      if (size([it]) > limit) { const o = it as { projectId?: unknown; key?: unknown }; it = { projectId: o.projectId, key: o.key ?? null, roles: [], error: 'PROJECT_RECORD_TOO_LARGE' }; }
      if (cur.length > 0 && size([...cur, it]) > limit) { shas += await this.writePiece(datasetId, written, this.chunkText(datasetId, written, cur)); written++; cur = []; }
      cur.push(it); if ((it as { error?: unknown }).error) failed++;
    }
    if (cur.length > 0) { shas += await this.writePiece(datasetId, written, this.chunkText(datasetId, written, cur)); written++; }
    await this.flushMeta(datasetId, written0, shas, failed);
    return { written, shas };
  }

  /** The 8-hex list of a dataset's chunks so far, padded with the legacy marker for chunks written before content addressing. */
  private shasOf(p: DatasetProgress): string { return joinEntries(p.chunkShas ?? '', p.chunkUnits, p.chunksWritten); }

  /** Chunk texts 0..count-1; `shas` gives each chunk's 8-hex (legacy marker or missing = the index key). */
  private async readChunkTexts(datasetId: string, count: number, shas?: string, budget?: { remainingHardMs(): number }): Promise<string[]> {
    const out: string[] = [];
    // storage reads are counted one by one where they reach the store (immutableChunkReads onStoreRead): a chunk served from this executor's cache costs nothing
    for (let i = 0; i < count; i += READ_CONCURRENCY) {   // bounded concurrency (R68), order preserved
      if (budget && budget.remainingHardMs() < INTERIM_MIN_REMAINING_MS) throw new InterimNoTime();
      const idx = Array.from({ length: Math.min(READ_CONCURRENCY, count - i) }, (_, k) => i + k);
      const got = await Promise.all(idx.map((n) => {
        const s8 = shas !== undefined ? sha8At(shas, n) : ''; const u = shas !== undefined ? unitsAt(shas, n) : UNIT_MAX;
        const get = (k: string) => { this.hint(k, u); return this.d.kv.get(k); };
        return s8.length === 8 && s8 !== LEGACY_SHA8 ? get(chunkKeyAddr(datasetId, n, s8)).then((v) => (v !== undefined ? v : getChunkValue(get, datasetId, n, null))) : getChunkValue(get, datasetId, n, null);
      }));
      got.forEach((v, k) => { if (v === undefined) throw new EvidenceIntegrityError(`chunk ${idx[k]} missing`); out.push(canonicalJson(v as never)); });
    }
    return out;
  }

  /** Seal one dataset: refs from the stored chunks, coverage from the facts (capped by the context ceiling), manifest written create-only/equal. */
  private async seal(job: JobRecord, key: DatasetKind, chunksWritten: number, facts: DatasetFacts, shas: string, meta?: { refs: ChunkRef[] } | null): Promise<Partial<DatasetProgress>> {
    const now = this.d.clock.nowMs();
    const rec = finalizeDatasetCoverage(this.planItem(job, key), facts, { nowMs: now, readAtMs: now }, job.contextKind);
    const datasetId = deriveDatasetId(job.jobId, key);
    // the refs come from the batches' meta records (a few hundred units at most); a run written before them is sealed by reading its pieces, as before (now claimed in units)
    const m0 = meta !== undefined ? meta : await this.metaOf(datasetId, chunksWritten, shas);
    const refs: ChunkRef[] = m0 ? m0.refs : (await this.readChunkTexts(datasetId, chunksWritten, shas)).map((t, i) => ({ index: i, byteLength: Buffer.byteLength(t, 'utf8'), sha256: sha256Hex(t), count: (JSON.parse(t).items as unknown[]).length }));
    const mInput = { dataset: { datasetId, datasetKind: key, schemaVersion: SCHEMA }, jobId: job.jobId, collectionContext: job.contextKind, coverage: { state: rec.state, reason: rec.reason, basis: readTimesBasis(rec.basis, (job.checkpoint?.datasets?.[key] as DatasetProgress | undefined)?.firstReadAtMs ?? this.firstAcceptedMs, now) }, createdAtUtc: iso(now), chunkRefs: refs };
    const m = this.attested(job, key, rec.state, mInput, now) ?? buildManifest(mInput);
    if (!m.ok) throw new Error(`MANIFEST_BUILD_FAILED:${(m.errors ?? []).join(',')}`);
    this.hint(manifestKey(datasetId), UNIT_MAX);
    const existing = await this.d.kv.get(manifestKey(datasetId));
    if (existing === undefined) {
      try { await this.d.kv.set(manifestKey(datasetId), m.value, { ttl: ttlFor('DATASET_MANIFEST'), failIfExists: true }); } catch (e) { if (!isAlreadyExists(e)) throw e; }
    }
    const stored = (await this.d.kv.get(manifestKey(datasetId))) as ChunkManifest | undefined;
    // A manifest written by an earlier attempt that read different data keeps its content hash: the checkpoint must carry the STORED manifest's hash and coverage.
    const sm = stored ? validateChunkManifest(stored) : null;
    if (!sm || !sm.ok) throw new EvidenceIntegrityError('stored manifest invalid');
    return { status: 'SEALED', sealedManifestHash: sm.value.manifestHash, coverageState: sm.value.coverage.state as CoverageState, coverageReason: sm.value.coverage.reason };
  }

  /** The version 2 manifest for a fully observed dataset, or null (then the caller writes version 1). The principal is the one the transport recorder OBSERVED executing; a disagreement with the planned identity is a fallback. */
  private attested(job: JobRecord, key: DatasetKind, state: string, input: Parameters<typeof buildManifest>[0], nowMs: number) {
    const a = this.d.attestation; if (!a || a.enabled !== true) return null;
    const span = a.recorder.finish(job.jobId, key); if (span === null || span.principals.length !== 1) return null;
    const gate = a.gate(job); if (!gate) return null;
    const planned = identityOfSealedDataset(job.contextKind, key); if (!planned) return null;
    const observed = span.principals[0] as 'USER' | 'APP';
    const intended = principalOfIdentity(planned); if (!intended) return null;
    const read = { outcome: (state === 'COMPLETE' ? 'COMPLETE' : state === 'PARTIAL' ? 'PARTIAL' : 'FAILED') as 'COMPLETE' | 'PARTIAL' | 'FAILED', pagesRead: span.okCalls, totalKnown: state === 'COMPLETE' };
    const r = buildAttestedManifestV2(input, { principal: observed, fallback: observed !== intended, read, gate: { verified: gate.verified === true, invocationDigest: gate.invocationDigest }, sealedAtUtc: iso(nowMs) }, { enabled: true, provider: a.provider });
    return r.ok ? r : null;
  }

  private park(out: Outcome, cp: Checkpoint): BatchOutcome | null {
    if (out.kind === 'WAIT_QUOTA') return { kind: 'WAIT_QUOTA', checkpoint: cp, resumeAfterMs: out.resumeAfterMs, reason: out.reason };
    if (out.kind === 'RETRY_LATER') return { kind: 'RETRY', checkpoint: cp, delayMs: out.delayMs, code: out.code };
    return null;
  }

  async runBatch(ctx: BatchContext): Promise<BatchOutcome> {
    this.pacing = true; this.firstAcceptedMs = null; this.batchReads = 0; this.pendingRefs = [];
    try { return await this.runBatchCore(ctx); }
    catch (e) {
      // A list that is too big for one step fails THAT list only (named); the datasets that completed are published, the job goes on with the others
      if (e instanceof MemoryBoundExceeded || e instanceof KvReadBudgetBatchTooLarge) return this.failOneList(ctx, e instanceof MemoryBoundExceeded ? 'MEMORY_BOUND_EXCEEDED' : 'KV_READ_BUDGET_BATCH_TOO_LARGE');
      if (e instanceof KvReadBudgetWait) return { kind: 'WAIT_QUOTA', checkpoint: ctx.checkpoint, resumeAfterMs: e.resumeAfterMs, reason: 'KV_READ_BUDGET' }; throw e; }
    finally { this.pacing = false; }
  }

  /** The dataset this batch was working on is closed as FAILED with the named code (nothing else changes); the runner continues with the next dataset and commits what is sealed as a PARTIAL run. */
  private failOneList(ctx: BatchContext, code: string): BatchOutcome {
    const { job, checkpoint: cp, governor: gov } = ctx;
    const key = nextPendingKey(cp, (this.d.firstSlice === true && job.contextKind === 'ADMIN_INITIATED' ? FIRST_SLICE_ORDER : COLLECTION_ORDER).filter((k) => job.plan.datasets.includes(k)));
    if (key === null) return { kind: 'FAIL', code };
    const before = { calls: gov.stats.requests, points: gov.stats.pointsCharged, r429: gov.stats.burst429 + gov.stats.quota429, retries: gov.stats.retries };
    return { kind: 'PROGRESS', checkpoint: this.nextCp(cp, key, { status: 'FAILED', failureCode: code }, ctx, before) };
  }

  private async runBatchCore(ctx: BatchContext): Promise<BatchOutcome> {
    const { job, checkpoint: cp, governor: gov } = ctx;
    const key = nextPendingKey(cp, (this.d.firstSlice === true && job.contextKind === 'ADMIN_INITIATED' ? FIRST_SLICE_ORDER : COLLECTION_ORDER).filter((k) => job.plan.datasets.includes(k)));
    if (key === null) throw new Error('runBatch called on a finished checkpoint');
    if (!(IMPLEMENTED[job.contextKind] as readonly string[]).includes(key) || !isCoverage(key)) return { kind: 'FAIL', code: 'DATASET_NOT_IMPLEMENTED' };
    const p = cp.datasets[key];
    if (this.d.attestation && p.chunksWritten === 0 && p.recordsCollected === 0 && (p.cursor === null || p.cursor === undefined || (p.cursor as { startAt?: number }).startAt === 0 || (p.cursor as { kind?: string }).kind !== 'OFFSET')) this.d.attestation.recorder.begin(job.jobId, key);
    const datasetId = deriveDatasetId(job.jobId, key);
    const before = { calls: gov.stats.requests, points: gov.stats.pointsCharged, r429: gov.stats.burst429 + gov.stats.quota429, retries: gov.stats.retries };
    const fail = (code: string): BatchOutcome => ({ kind: 'PROGRESS', checkpoint: this.nextCp(cp, key, { status: 'FAILED', failureCode: code }, ctx, before) });
    let startAt = p.cursor && p.cursor.kind === 'OFFSET' ? p.cursor.startAt : 0;

    if (key === 'permissionSchemes') {
      // S1: an administrator-initiated run reads the scheme list as the invoking administrator ONLY. A missing administrator port never degrades silently to the app principal (the planner declares this dataset asUser).
      if (job.contextKind === 'ADMIN_INITIATED' && !this.d.adminGrants) return fail('GRANTS_PORT_ABSENT');
      const call = job.contextKind === 'ADMIN_INITIATED' ? () => (this.d.adminGrants as AdminGrantsPort).permissionSchemes() : () => this.d.jira.permissionSchemes();
      const out = await gov.execute({ endpoint: 'permissionscheme', call });
      const parked = this.park(out, cp); if (parked) return parked;
      if (out.kind === 'HTTP_FAILURE') return fail(`HTTP_${out.status}`.slice(0, 100));
      this.markRead();
      const schemes: any[] = Array.isArray((out as { body: any }).body?.permissionSchemes) ? (out as { body: any }).body.permissionSchemes : [];
      // Stored: id, name and ONLY the grants of the two tracked permissions (the access-review surface), in the Jira shape buildProjectAccess reads. Nothing else of a scheme is kept.
      const items = schemes.map((sc) => ({ id: String(sc.id), name: typeof sc.name === 'string' ? sc.name : null, grants: Array.isArray(sc.permissions) ? sc.permissions.length : 0,
        tracked: (Array.isArray(sc.permissions) ? sc.permissions : []).filter((g: any) => g && (TRACKED as readonly string[]).includes(g.permission)).map((g: any) => ({ permission: g.permission, holder: { type: String(g.holder?.type ?? ''), ...(g.holder?.type !== 'user' && g.holder?.parameter !== undefined ? { parameter: String(g.holder.parameter) } : {}), ...(g.holder?.type !== 'user' && g.holder?.value !== undefined ? { value: String(g.holder.value) } : {}),   /* a direct USER grant carries an account identifier in parameter/value: counted by type only, never stored (D12) */ ...(g.holder?.group?.name !== undefined ? { group: { name: String(g.holder.group.name) } } : {}) } })) }));
      let written = 0, cur: unknown[] = []; let shas = '';
      for (const it of items) {
        if (cur.length > 0 && Buffer.byteLength(this.chunkText(datasetId, written, [...cur, it]), 'utf8') > CHUNK_BYTE_BUDGET - 4096) { shas += await this.writePiece(datasetId, written, this.chunkText(datasetId, written, cur)); written++; cur = []; }
        cur.push(it);
      }
      if (cur.length > 0) { shas += await this.writePiece(datasetId, written, this.chunkText(datasetId, written, cur)); written++; }
      await this.flushMeta(datasetId, 0, shas);
      const sealed = await this.seal(job, key, written, { kind: 'permissionSchemes', schemesRead: items.length, failureCode: null }, shas);
      return { kind: 'PROGRESS', checkpoint: this.nextCp(cp, key, { ...sealed, cursor: { kind: 'OFFSET', startAt: items.length }, chunksWritten: written, recordsCollected: items.length, ...(written > 0 ? splitEntries(shas) : {}) }, ctx, before) };
    }

    if (key === 'projectSchemeMapping' || key === 'projectRoles') return this.runGrantBatch(ctx, key, datasetId, before);

    const items: unknown[] = []; let anomaly: string | null = p.anomaly; let ended = false; let lastFp = p.lastChunkSha256; let collected = p.recordsCollected; let reportedProjectEnd = false; let boundary: string | null = p.boundaryFp ?? null;
    const seenInBatch = new Set<string>();
    // G1: the repeated-page fingerprint is a KEYED, job-scoped value; no unkeyed account-id or page digest is persisted by new code.
    let fpHmac: ((m: string) => string) | null = null; let fpGen = 0; let fpCheck = ''; let legacyPending: string | null = null;
    if (key === 'accounts') {
      const stored = p.lastChunkSha256; const m = stored === null ? null : KEYED_FP.exec(stored);
      if (stored !== null && m === null) { if ((this.d.legacyFingerprintPolicy ?? LEGACY_FINGERPRINT_POLICY_DEFAULT) !== 'COMPARE_ONCE') return fail('LEGACY_FINGERPRINT_UNSUPPORTED'); legacyPending = stored; }
      const rk = this.d.refKeys; if (!rk) return fail('FINGERPRINT_KEY_UNAVAILABLE');
      // a stored KEYED value needs its existing key; no stored fingerprint (first page) or a legacy one has no key to lose
      try { if (m === null) await rk.prepare(); else if (!(await rk.prepareExisting())) return fail('FINGERPRINT_KEY_UNAVAILABLE'); } catch { return fail('FINGERPRINT_KEY_UNAVAILABLE'); }
      const h = rk.keyed('collection-page-fp').hmacSha256Hex; const g = rk.generation();
      if (g === null || g > 99) return fail('FINGERPRINT_KEY_UNAVAILABLE');
      fpHmac = h; fpGen = g; fpCheck = h(`ft-fpkc:v1:${job.jobId}`).slice(0, 16);
      if (m !== null && (Number(m[1]) !== fpGen || m[2] !== fpCheck)) return fail('FINGERPRINT_KEY_MISMATCH');   // key rotated, erased or replaced since the stored fingerprint: unsupported continuation is refused, never silently weakened
    }
    for (let n = 0; n < this.pages && !ended && anomaly === null; n++) {
      if (n > 0 && await this.stopNow(ctx)) break;
      if (key === 'accounts') {
        // Overlap read: every page after the first starts ONE record earlier; its first record must be the last record already read (compared by keyed fingerprint), else the list moved under the read.
        const overlap = startAt > 0 && boundary !== null;
        const out = await gov.execute({ endpoint: 'users/search', call: () => (overlap ? this.d.jira.usersSearch(startAt - 1, this.page + 1) : this.d.jira.usersSearch(startAt, this.page)) });
        const parked = this.park(out, cp); if (parked) { if (items.length === 0) return parked; break; }   // pages already read are kept (checkpointed below): a quota window smaller than one batch must still make progress
        if (out.kind === 'HTTP_FAILURE') return fail(`HTTP_${out.status}`.slice(0, 100));
        const data = (out as { body: unknown }).body;
        if (!Array.isArray(data)) { anomaly = 'MALFORMED_PAGE'; break; }
        this.markRead();
        const idOfUser = (u: unknown): string | null => (u && typeof u === 'object' && (u as any).accountId ? String((u as any).accountId) : null);
        const boundaryOf = (id: string): string => (fpHmac as (m: string) => string)(`ft-boundary:v1:${job.jobId}:${id}`);
        let rows: unknown[] = data;
        if (overlap) {
          const first = rows.length > 0 ? idOfUser(rows[0]) : null;
          if (first === null || boundaryOf(first) !== boundary) { anomaly = 'LISTING_MOVED'; break; }   // the record that closed the previous page is gone or displaced: positions shifted
          rows = rows.slice(1);
        }
        if (rows.length === 0) { ended = true; break; }
        const ids: string[] = []; let missing = false, dup = false, boundaryDup = false;
        for (const u of rows) {
          const id = idOfUser(u);
          if (id === null) { missing = true; continue; }
          if (seenInBatch.has(id) || ids.includes(id)) dup = true;
          if (overlap && ids.length === 0 && boundaryOf(id) === boundary) boundaryDup = true;   // a record equal to the one that closed the previous page (read again right after the overlap) is a duplicate, not a new record
          ids.push(id); seenInBatch.add(id);
          items.push({ accountType: typeof (u as any).accountType === 'string' ? (u as any).accountType : 'unknown', active: (u as any).active === true });
        }
        // Page identity: HMAC over the job id and the SORTED id list (order-insensitive, as PERSONAL_DATA_INVENTORY_R76 row 12 documents: a re-ordered repeat of a page is still a repeated page). Only the keyed value is stored.
        const fp = `fp1.${fpGen}.${fpCheck}.${(fpHmac as (m: string) => string)(`ft-pagefp:v1:${job.jobId}:${canonicalJson([...ids].sort())}`)}`;
        let repeated = fp === lastFp;
        if (!repeated && legacyPending !== null) repeated = sha256Hex(canonicalJson(ids)) === legacyPending;   // COMPARE_ONCE: transient, in memory only
        legacyPending = null;
        if (missing) anomaly = 'MISSING_IDENTITY'; else if (dup) anomaly = 'DUPLICATE_RECORDS'; else if (repeated) anomaly = 'REPEATED_PAGE'; else if (boundaryDup) anomaly = 'DUPLICATE_RECORDS';
        lastFp = fp; startAt += rows.length; collected += rows.length;
        { const lastId = idOfUser(rows[rows.length - 1]); if (lastId !== null) boundary = boundaryOf(lastId); }
      } else {
        // Overlap read for projects (same rule as accounts): every page after the first starts ONE record earlier and its first record must be the last record already read (boundary = hash of job and project id).
        const pOverlap = startAt > 0 && boundary !== null;
        const out = await gov.execute({ endpoint: 'project/search', call: () => (pOverlap ? this.d.jira.projectSearch(startAt - 1, this.page + 1) : this.d.jira.projectSearch(startAt, this.page)) });
        const parked = this.park(out, cp); if (parked) { if (items.length === 0) return parked; break; }
        if (out.kind === 'HTTP_FAILURE') return fail(`HTTP_${out.status}`.slice(0, 100));
        const body = (out as { body: any }).body;
        if (!body || !Array.isArray(body.values)) { anomaly = 'MALFORMED_PAGE'; break; }
        this.markRead();
        const projBoundary = (id: string): string => sha256Hex(`ft-boundary:v1:${job.jobId}:project:${id}`);
        let pRows: any[] = body.values;
        if (pOverlap) {
          const first = pRows.length > 0 ? projectIdOf(pRows[0]) : null;
          if (first === null || projBoundary(first) !== boundary) { anomaly = 'LISTING_MOVED'; break; }   // the record that closed the previous page is gone or displaced: positions shifted
          pRows = pRows.slice(1);
        }
        let missing = false, dup = false, boundaryDup = false;
        for (const v of pRows) {
          const id = projectIdOf(v);
          if (id === null) { missing = true; continue; }
          if (seenInBatch.has(id)) dup = true;
          if (pOverlap && seenInBatch.size === 0 && projBoundary(id) === boundary) boundaryDup = true;   // same rule as accounts: the boundary record again right after the overlap is a duplicate
          seenInBatch.add(id);
          items.push({ projectId: id, key: typeof v.key === 'string' ? v.key : null, name: typeof v.name === 'string' ? v.name : null, style: typeof v.style === 'string' ? v.style : null });
        }
        const total = collected + pRows.length;
        const verdict = projectPageVerdict(total, pRows.length, body.isLast, body.total);
        if (missing) anomaly = 'MISSING_IDENTITY'; else if (dup) anomaly = 'DUPLICATE_IDENTITY'; else if (verdict.anomaly) anomaly = verdict.anomaly; else if (boundaryDup) anomaly = 'DUPLICATE_IDENTITY';
        startAt += pRows.length; collected = total;
        { const lastId = pRows.length > 0 ? projectIdOf(pRows[pRows.length - 1]) : null; if (lastId !== null) boundary = projBoundary(lastId); }
        if (verdict.next === 'END') { ended = true; reportedProjectEnd = true; }
      }
    }

    if (anomaly === 'LISTING_MOVED' && (p.listingRestarts ?? 0) < MAX_LISTING_RESTARTS) {
      // The listing moved under the read (a record before the position was added or removed): what was read in this batch is dropped and the listing starts again from the beginning, with nothing carried over except the restart count.
      // Earlier chunks stay behind unreferenced (content-addressed keys: a new pass cannot overwrite them); only the new pass is ever sealed.
      return { kind: 'PROGRESS', checkpoint: this.nextCp(cp, key, { status: 'IN_PROGRESS', cursor: { kind: 'OFFSET', startAt: 0 }, chunksWritten: 0, recordsCollected: 0, lastChunkSha256: null, anomaly: null, chunkShas: '', chunkUnits: '', listingRestarts: (p.listingRestarts ?? 0) + 1 }, ctx, before, ['boundaryFp', 'firstReadAtMs']) };
    }
    let written = p.chunksWritten; let shas = this.shasOf(p);
    if (items.length > 0) { shas += await this.writePiece(datasetId, written, this.chunkText(datasetId, written, items)); written++; }
    await this.flushMeta(datasetId, p.chunksWritten, shas);
    const patch: Partial<DatasetProgress> = { status: 'IN_PROGRESS', cursor: { kind: 'OFFSET', startAt }, chunksWritten: written, recordsCollected: collected, lastChunkSha256: lastFp, anomaly, ...(written > 0 ? splitEntries(shas) : {}), ...((key === 'accounts' || key === 'projects') && boundary !== null ? { boundaryFp: boundary } : {}) };
    if (ended || anomaly !== null) {
      if (key === 'accounts') Object.assign(patch, await this.seal(job, key, written, { kind: 'accounts', endedOnEmptyPage: ended && anomaly === null, anomaly, failureCode: null, interrupted: false }, shas));
      else {
        let comparison: Extract<DatasetFacts, { kind: 'projects' }>['adminComparison'] = null;
        if (job.contextKind === 'ADMIN_INITIATED' && this.d.adminListing && anomaly === null) {
          const ours = new Set<string>();
          for (const t of await this.readChunkTexts(datasetId, written, shas)) for (const i of JSON.parse(t).items as Array<{ projectId: string }>) ours.add(i.projectId);
          const cmp = await this.compareAdminListing(ctx, ours, `ds_${sha256Hex(`${job.jobId}|admin-compare`).slice(0, 32)}`);
          if ('parked' in cmp) return cmp.parked;
          if ('pending' in cmp) return { kind: 'PROGRESS', checkpoint: this.nextCp(cp, key, patch, ctx, before) };   // the listing is complete here, the comparison continues in the next batch
          comparison = cmp.value;
        }
        Object.assign(patch, await this.seal(job, key, written, { kind: 'projects', paginationEnded: reportedProjectEnd || ended, anomaly, failureCode: null, interrupted: false, adminComparison: comparison }, shas));
      }
    }
    return { kind: 'PROGRESS', checkpoint: this.nextCp(cp, key, patch, ctx, before) };
  }

  /** All items of a SEALED dataset of this job (the manifest is the inventory). */
  private async datasetItems(job: JobRecord, kind: DatasetKind): Promise<any[]> {
    // A sealed dataset is immutable (create-only/equal manifest, content-addressed chunks): read it once per executor, not once per batch.
    const ck = deriveDatasetId(job.jobId, kind); const hit = this.itemsCache.get(ck); if (hit) return hit.items;
    const m = validateChunkManifest(await this.d.kv.get(manifestKey(deriveDatasetId(job.jobId, kind))));
    if (!m.ok) throw new EvidenceIntegrityError(`${kind} manifest missing`);
    const bytes = refBytes(m.value.chunks);
    if (bytes > MATERIALIZE_MAX_BYTES) throw new MemoryBoundExceeded(bytes, MATERIALIZE_MAX_BYTES);
    const out: any[] = [];
    for (const t of await this.readChunkTexts(m.value.dataset.datasetId, m.value.chunkCount, entriesOfRefs(m.value.chunks))) out.push(...(JSON.parse(t).items as unknown[]));
    if (bytes <= ITEMS_CACHE_MAX_BYTES) {   // a dataset alone over the cache allowance is used once and not kept
      if (this.itemsCacheBytes + bytes > ITEMS_CACHE_MAX_BYTES) { this.itemsCache.clear(); this.itemsCacheBytes = 0; }
      this.itemsCache.set(ck, { items: out, bytes }); this.itemsCacheBytes += bytes;
    }
    return out;
  }

  /**
   * The per-project deep datasets (R68 B1), as the administrator. One batch reads up to `page` projects (resumable by the project offset): projectSchemeMapping = the scheme id of each
   * project; projectRoles = for every project role the project's scheme grants through, the role's group names and user COUNT (no account identifier is stored). A project whose read failed is
   * recorded WITH its failure code (never dropped, never an empty grant): coverage becomes PARTIAL and the reader excludes it from the findings.
   */
  private async runGrantBatch(ctx: BatchContext, key: 'projectSchemeMapping' | 'projectRoles', datasetId: string, before: { calls: number; points: number; r429: number; retries: number }): Promise<BatchOutcome> {
    const { job, checkpoint: cp, governor: gov } = ctx; const p = cp.datasets[key];
    const fail = (code: string): BatchOutcome => ({ kind: 'PROGRESS', checkpoint: this.nextCp(cp, key, { status: 'FAILED', failureCode: code }, ctx, before) });
    const grants = job.contextKind === 'ADMIN_INITIATED' ? this.d.adminGrants : this.d.appGrants; if (!grants) return fail('GRANTS_PORT_ABSENT');
    const projects: Array<{ projectId: string; key: string | null }> = await this.datasetItems(job, 'projects');
    let at = p.cursor && p.cursor.kind === 'OFFSET' ? p.cursor.startAt : 0;
    let schemes: Map<string, any[]> | null = null, mapping: Map<string, string | null> | null = null;
    if (key === 'projectRoles') {
      schemes = new Map((await this.datasetItems(job, 'permissionSchemes')).map((s: any) => [String(s.id), s.tracked as any[]]));
      mapping = new Map((await this.datasetItems(job, 'projectSchemeMapping')).map((m: any) => [String(m.projectId), m.schemeId as string | null]));
    }
    const items: unknown[] = []; const end = Math.min(projects.length, at + this.page * COLLECTION_POLICY.defaultConcurrency);
    // One project's result: an item, or a parked outcome (quota wait / retry) that stops the batch at this project. Independent projects are read up to `concurrency` at a time (the governor's own limit,
    // which steps down to 2 / 1 on near-limit and burst signals); the items stay in project order and a parked project ends the batch at the first parked index so it is read again.
    type One = { item: unknown } | { parked: BatchOutcome };
    const one = async (pr: { projectId: string; key: string | null }): Promise<One> => {
      const k = pr.key;
      if (k === null) return { item: { projectId: pr.projectId, key: null, ...(key === 'projectSchemeMapping' ? { schemeId: null } : { roles: [] }), error: 'PROJECT_KEY_MISSING' } };
      if (key === 'projectSchemeMapping') {
        const out = await gov.execute({ endpoint: 'project/{key}/permissionscheme', call: () => grants.projectScheme(k) });
        const parked = this.park(out, cp); if (parked) return { parked };
        if (out.kind !== 'HTTP_FAILURE') this.markRead();
        if (out.kind === 'HTTP_FAILURE') return { item: { projectId: pr.projectId, key: k, schemeId: null, error: `HTTP_${out.status}` } };
        const id = (out as { body: any }).body?.id;
        return { item: id === undefined || id === null ? { projectId: pr.projectId, key: k, schemeId: null, error: 'PROJECT_SCHEME_MALFORMED' } : { projectId: pr.projectId, key: k, schemeId: String(id) } };
      }
      const scheme = (schemes as Map<string, any[]>).get(String((mapping as Map<string, string | null>).get(pr.projectId) ?? ''));
      if (scheme === undefined) return { item: { projectId: pr.projectId, key: k, roles: [], error: 'SCHEME_NOT_AVAILABLE' } };
      const needed = new Set<string>(); for (const g of scheme) if (g.holder?.type === 'projectRole') needed.add(String(g.holder.parameter ?? g.holder.value ?? ''));
      if (needed.size === 0) return { item: { projectId: pr.projectId, key: k, roles: [] } };
      // Cheaper pattern (R68): the role list call is not needed. Project roles are instance-wide, so each role the scheme grants through is read directly by its id; a role Jira does not return for the project (404) is recorded as PROJECT_ROLE_MISSING for that project, never skipped silently.
      const roles: Array<{ id: string; name: string; groups: string[]; userCount: number }> = []; let error: string | null = null;
      for (const rid of [...needed].sort()) {
        const rd = await gov.execute({ endpoint: 'project/{key}/role/{id}', call: () => grants.projectRole(k, rid) });
        const pk = this.park(rd, cp); if (pk) return { parked: pk };
        if (rd.kind !== 'HTTP_FAILURE') this.markRead();
        if (rd.kind === 'HTTP_FAILURE') { error = rd.status === 404 ? 'PROJECT_ROLE_MISSING' : `HTTP_${rd.status}`; break; }
        const body = (rd as { body: any }).body; const actors: any[] = body?.actors;
        if (!Array.isArray(actors) || actors.some((a) => !a || typeof a !== 'object' || typeof a.type !== 'string')) { error = 'PROJECT_ROLE_MALFORMED'; break; }
        roles.push({ id: rid, name: String(body?.name ?? rid), groups: actors.filter((a) => a.type === 'atlassian-group-role-actor').map((a) => String(a.actorGroup?.displayName ?? a.actorGroup?.name ?? a.displayName)), userCount: actors.filter((a) => a.type === 'atlassian-user-role-actor').length });
      }
      if (error === null) for (const id of needed) if (!roles.some((r) => r.id === id)) { error = 'PROJECT_ROLE_MISSING'; break; }
      return { item: { projectId: pr.projectId, key: k, roles, ...(error ? { error } : {}) } };
    };
    let firstParked: BatchOutcome | null = null;
    while (at < end) {
      if (items.length > 0 && await this.stopNow(ctx)) break;
      const group = projects.slice(at, Math.min(end, at + Math.max(1, gov.concurrency())));
      const results = await Promise.all(group.map(one));
      let stop = false;
      for (const r of results) {
        if ('parked' in r) { if (items.length === 0) firstParked = r.parked; stop = true; break; }
        items.push(r.item); at++;
      }
      if (firstParked) return firstParked;
      if (stop) break;
    }
    let written = p.chunksWritten; let shas = this.shasOf(p);
    ({ written, shas } = await this.writeItemChunks(datasetId, written, shas, items));   // split by UTF-8 bytes: one batch of project roles can exceed one chunk (300 projects x 10 groups x long names)
    const patch: Partial<DatasetProgress> = { status: 'IN_PROGRESS', cursor: { kind: 'OFFSET', startAt: at }, chunksWritten: written, recordsCollected: at, ...(written > 0 ? splitEntries(shas) : {}) };
    if (at >= projects.length) {
      const meta = await this.metaOf(datasetId, written, shas); let failed = meta ? meta.failed : 0;
      if (!meta) for (const t of await this.readChunkTexts(datasetId, written, shas)) for (const i of JSON.parse(t).items as Array<{ error?: string }>) if (i.error) failed++;   // a run written before meta records
      Object.assign(patch, await this.seal(job, key, written, { kind: key, attempted: projects.length, read: projects.length - failed, failed, interrupted: false, failureCode: null }, shas, meta));
    }
    return { kind: 'PROGRESS', checkpoint: this.nextCp(cp, key, patch, ctx, before) };
  }

  /**
   * Administrator listing comparison, RESUMABLE (R68): the ids read so far are kept in scratch chunks (not evidence; overwritten by the single lease holder, deleted when the comparison ends), so a
   * quota wait or the time budget in the middle of a long listing continues at the same offset in the next batch instead of starting again (starting again never finishes when the listing needs more
   * than one quota window). Returns the comparison, or `pending` when progress was saved and the job must continue, or the parked outcome when not one page could be read.
   */
  private async compareAdminListing(ctx: BatchContext, ours: ReadonlySet<string>, scratchId: string): Promise<{ value: NonNullable<Extract<DatasetFacts, { kind: 'projects' }>['adminComparison']> } | { pending: true } | { parked: BatchOutcome }> {
    const admin = new Set<string>(); let chunks = 0;
    for (; chunks < 400; chunks++) { const v = await this.d.kv.get(chunkKey(scratchId, chunks)) as { items?: string[] } | undefined; if (v === undefined) break; for (const id of v.items ?? []) admin.add(id); }
    let at = admin.size; let failure: string | null = null; let anomaly: string | null = null; let ended = false; const fresh: string[] = []; let parkedOutcome: BatchOutcome | null = null;
    for (let guard = 0; guard < 400; guard++) {
      if (await this.stopNow(ctx)) break;   // out of time or stop requested: keep what was read; the next batch continues
      const r = await ctx.governor.execute({ endpoint: 'project/search', call: () => (this.d.adminListing as AdminProjectPort).projectSearch(at, this.page) });
      const parked = this.park(r, ctx.checkpoint); if (parked) { parkedOutcome = parked; break; }
      if (r.kind === 'HTTP_FAILURE') { failure = r.status === 429 ? 'RATE_LIMITED' : `HTTP_${r.status}`; ended = true; break; }
      const b = (r as { body: any }).body; const vs: any[] = Array.isArray(b?.values) ? b.values : [];
      let bad = false; for (const v of vs) { const id = projectIdOf(v); if (id === null) bad = true; else { admin.add(id); fresh.push(id); } }
      at += vs.length;
      const v2 = projectPageVerdict(admin.size, vs.length, b?.isLast, b?.total);
      if (bad) { anomaly = 'MISSING_IDENTITY'; ended = true; break; }
      if (v2.anomaly) { anomaly = v2.anomaly; ended = true; break; }
      if (v2.next === 'END') { ended = true; break; }
    }
    if (!ended) {
      if (fresh.length > 0) { const text = this.chunkText(scratchId, chunks, fresh); if (Buffer.byteLength(text, 'utf8') <= CHUNK_BYTE_BUDGET) await this.d.kv.set(chunkKey(scratchId, chunks), JSON.parse(text), { ttl: ttlFor('DATASET_CHUNK') }); else throw new Error('CHUNK_EXCEEDS_BUDGET'); return { pending: true }; }
      if (parkedOutcome) return { parked: parkedOutcome };
      return { pending: true };   // no time left before the first page: nothing to save, the next batch starts here
    }
    for (let i = 0; i <= chunks; i++) await this.d.kv.delete(chunkKey(scratchId, i));   // the scratch ids are not evidence
    const notVisible = [...admin].filter((i) => !ours.has(i)).length, appOnly = [...ours].filter((i) => !admin.has(i)).length;
    return { value: { attempted: true, failureCode: failure, anomaly, sameProjectIds: notVisible === 0 && appOnly === 0, notVisibleToAppCount: notVisible, appOnlyCount: appOnly } };
  }

  /**
   * R77 TTV: publish the datasets SEALED so far as a separate run (own run id derived from the job id and the sealed set, own dataset ids, chunks copied byte-for-byte in content, coverage copied unchanged)
   * so a verified, coverage-labelled result exists before a long quota wait. Truthfulness: only SEALED datasets are included, nothing is merged or re-labelled, a dataset not yet read is simply absent
   * (readers report it as not collected); the run is created one second BEFORE the job so the job's own final run is always the newest. Idempotent (same sealed set = same run id = replay). Default OFF.
   */
  async commitInterim(ctx: { job: JobRecord; checkpoint: Checkpoint; holder: { holderId: string; generation: number }; budget: { remainingHardMs(): number } }): Promise<{ readonly kind: 'COMMITTED' | 'SKIPPED' | 'FAILED'; readonly runId?: string; readonly code?: string; readonly datasets?: readonly string[] }> {
    try { return await this.paced(() => this.commitInterimCore(ctx)); }
    catch (e) {
      if (e instanceof InterimNoTime) return { kind: 'SKIPPED', code: 'NO_TIME' };
      if (e instanceof KvReadBudgetWait) return { kind: 'SKIPPED', code: 'KV_READ_BUDGET' };   // the early result is optional: it never takes the storage budget the run itself needs
      if (e instanceof KvReadBudgetBatchTooLarge) return { kind: 'SKIPPED', code: 'KV_READ_BUDGET_BATCH_TOO_LARGE' };
      throw e;
    }
  }

  private async commitInterimCore(ctx: { job: JobRecord; checkpoint: Checkpoint; holder: { holderId: string; generation: number }; budget: { remainingHardMs(): number } }): Promise<{ readonly kind: 'COMMITTED' | 'SKIPPED' | 'FAILED'; readonly runId?: string; readonly code?: string; readonly datasets?: readonly string[] }> {
    const { job, checkpoint, holder } = ctx;
    if (this.d.firstSlice !== true || job.contextKind !== 'ADMIN_INITIATED') return { kind: 'SKIPPED', code: 'DISABLED' };
    const kinds = Object.keys(checkpoint.datasets).filter((k) => isCoverage(k) && checkpoint.datasets[k].status === 'SEALED').sort() as DatasetKind[];
    if (kinds.length === 0) return { kind: 'SKIPPED', code: 'NOTHING_SEALED' };
    // The interim run copies every sealed chunk (read, write, existence and fence checks): when that cannot finish inside what is left of this invocation, skip it. Optional evidence must never cost a killed invocation.
    const totalChunks = kinds.reduce((n, k) => n + checkpoint.datasets[k].chunksWritten, 0);
    // the copy reads every sealed piece and the publication checks them again: more storage units than one minute allows can never fit, so it is refused BEFORE anything is read
    { const u = kinds.reduce((n, k) => { const pr = checkpoint.datasets[k]; const e = joinEntries(pr.chunkShas ?? '', pr.chunkUnits, pr.chunksWritten); let t = 0; for (let i = 0; i < pr.chunksWritten; i++) t += unitsAt(e, i); return n + t; }, 0); if (2 * u > effectiveKvReadBudget(this.d.kvReadBudgetPerMinute)) return { kind: 'SKIPPED', code: 'KV_READ_BUDGET_BATCH_TOO_LARGE' }; }
    if (ctx.budget.remainingHardMs() < totalChunks * INTERIM_MS_PER_CHUNK + 3_000) return { kind: 'SKIPPED', code: 'NO_TIME' };
    const runId = sha256Hex(`${job.jobId}|first-slice|${kinds.join(',')}`);
    const createdAtUtc = iso(job.createdAtMs - 1000);
    const datasets: Array<{ chunks: BuiltChunk[]; manifest: ChunkManifest }> = [];
    let heldInterim = 0;
    for (const kind of kinds) {
      const old = validateChunkManifest(await this.d.kv.get(manifestKey(deriveDatasetId(job.jobId, kind))));
      if (!old.ok || old.value.manifestHash !== checkpoint.datasets[kind].sealedManifestHash) return { kind: 'FAILED', code: 'INTEGRITY_FAILURE' };
      heldInterim += refBytes(old.value.chunks); if (heldInterim > MATERIALIZE_MAX_BYTES) return { kind: 'FAILED', code: 'MEMORY_BOUND_EXCEEDED' };
      const datasetId = deriveDatasetId(runId, kind);
      const texts = (await this.readChunkTexts(old.value.dataset.datasetId, old.value.chunkCount, entriesOfRefs(old.value.chunks), ctx.budget)).map((t, i) => this.chunkText(datasetId, i, JSON.parse(t).items as unknown[]));
      const refs: ChunkRef[] = texts.map((t, i) => ({ index: i, byteLength: Buffer.byteLength(t, 'utf8'), sha256: sha256Hex(t), count: (JSON.parse(t).items as unknown[]).length }));
      const m = buildManifest({ dataset: { datasetId, datasetKind: kind, schemaVersion: SCHEMA }, jobId: runId, collectionContext: job.contextKind, coverage: { state: old.value.coverage.state, reason: old.value.coverage.reason, basis: old.value.coverage.basis }, createdAtUtc: old.value.createdAtUtc, chunkRefs: refs });
      if (!m.ok) return { kind: 'FAILED', code: 'MANIFEST_BUILD_FAILED' };
      datasets.push({ manifest: m.value, chunks: texts.map((t, i) => ({ ref: refs[i], text: t })) });
    }
    const draft = startJob({ jobId: runId, createdAtUtc, expectedDatasets: kinds });
    if (!draft.ok) return { kind: 'FAILED', code: 'DRAFT_INVALID' };
    const fence = leaseFence(this.d.store, this.d.clock, job.jobId, holder);
    const r = await publishDatasets({ snapshotId: runId, job: draft.value as never, datasets }, { kv: this.claimedRaw, fence, chain: this.d.chain, clock: this.d.clock, actor: NO_ACTOR });
    if (r.status === 'COMMITTED') return { kind: 'COMMITTED', runId, datasets: kinds };
    if (r.status === 'REPLAY_COMMITTED') return { kind: 'SKIPPED', code: 'ALREADY_PUBLISHED', runId };
    if (r.status === 'RATE_LIMITED') return { kind: 'FAILED', code: 'RATE_LIMITED' };
    return { kind: 'FAILED', code: String((r as { code?: string }).code ?? 'REFUSED').slice(0, 60) };
  }

  /**
   * Seal-and-commit through the publication contract under the job's fencing token. Idempotent: a repeat after a crash replays the committed publication.
 * the final check reads every piece ONCE, in storage units claimed from the installation-wide ledger, in steps whose position is kept in the store (verifyPiecesStepwise); a step that runs out of
   * the minute's units answers WAIT and the next call continues where the check stopped. Nothing is materialised.
   */
  async commitRun(ctx: { job: JobRecord; holder: { holderId: string; generation: number } }): Promise<{ readonly kind: 'COMMITTED' } | { readonly kind: 'FAIL'; readonly code: string } | { readonly kind: 'WAIT'; readonly resumeAfterMs: number; readonly reason: string }> {
    const { job, holder } = ctx;
    const kinds = Object.keys(job.checkpoint.datasets).filter((k) => isCoverage(k) && job.checkpoint.datasets[k].status === 'SEALED').sort() as DatasetKind[];
    if (kinds.length === 0) return { kind: 'FAIL', code: 'NOTHING_SEALED' };
    // a ceiling is refused BEFORE anything is read, with its own name
    const declared = kinds.reduce((n, k) => n + job.checkpoint.datasets[k].chunksWritten, 0);
    if (declared > MAX_FINAL_CHECK_PIECES) return { kind: 'FAIL', code: 'FINAL_CHECK_TOO_LARGE' };
    // the opening reads (one manifest per dataset) are claimed at their real size bound; when even those cannot fit one minute the check ends BY NAME, before anything is read
    if (kinds.reduce((n, k) => n + manifestUnitsUpperBound(job.checkpoint.datasets[k].chunksWritten), 0) > effectiveKvReadBudget(this.d.kvReadBudgetPerMinute)) return { kind: 'FAIL', code: 'FINAL_CHECK_OPENING_TOO_LARGE' };
    try {
      return await this.paced(async () => {
        const manifests: Array<{ chunks: BuiltChunk[]; manifest: ChunkManifest }> = []; let bytes = 0;
        for (const kind of kinds) {
          const mk = manifestKey(deriveDatasetId(job.jobId, kind)); this.hint(mk, manifestUnitsUpperBound(job.checkpoint.datasets[kind].chunksWritten));
          const m = validateChunkManifest(await this.claimedRaw.get(mk));
          if (!m.ok || m.value.manifestHash !== job.checkpoint.datasets[kind].sealedManifestHash) return { kind: 'FAIL' as const, code: 'INTEGRITY_FAILURE' };
          bytes += refBytes(m.value.chunks); if (bytes > FINAL_CHECK_MAX_BYTES) return { kind: 'FAIL' as const, code: 'FINAL_CHECK_TOO_LARGE' };
          manifests.push({ manifest: m.value, chunks: [] });
        }
        const draft = startJob({ jobId: job.jobId, createdAtUtc: iso(job.createdAtMs), expectedDatasets: kinds });
        if (!draft.ok) return { kind: 'FAIL' as const, code: 'NON_RETRYABLE_ERROR' };
        const fence = leaseFence(this.d.store, this.d.clock, job.jobId, holder);
        const r = await publishDatasets({ snapshotId: job.jobId, job: draft.value as never, datasets: manifests, chunksVerifiedByCaller: true },
          { kv: this.claimedRaw, fence, chain: this.d.chain, clock: this.d.clock, actor: NO_ACTOR, verifyChunks: (ms) => this.paced(() => this.verifyPiecesStepwise(job.jobId, ms, fence), true) });
        if (r.status === 'COMMITTED' || r.status === 'REPLAY_COMMITTED') return { kind: 'COMMITTED' as const };
        if (r.status === 'RATE_LIMITED') throw Object.assign(new Error('PUBLICATION_RATE_LIMITED'), { code: 'RATE_LIMITED' });
        const code = (r as { code: string }).code;
        if (code === 'STALE_FENCE') return { kind: 'FAIL' as const, code: 'COMMIT_FENCED' };
        return { kind: 'FAIL' as const, code: code === 'VERIFICATION_FAILED' || code === 'CHUNK_CONFLICT' || code === 'MANIFEST_CONFLICT' || code === 'RUN_MANIFEST_CONFLICT' ? 'INTEGRITY_FAILURE' : 'NON_RETRYABLE_ERROR' };
      });
    } catch (e) {
      if (e instanceof KvReadBudgetWait) return { kind: 'WAIT', resumeAfterMs: e.resumeAfterMs, reason: 'KV_READ_BUDGET' };
      if (e instanceof KvReadBudgetBatchTooLarge) return { kind: 'FAIL', code: 'KV_READ_BUDGET_BATCH_TOO_LARGE' };
      throw e;
    }
  }

  /** The position the final check of this run has reached for this manifest set (pieces counted across the manifests in order), from the progress marks in the store; 0 when none. A stale listing only makes it lower, never higher than what was verified. */
  private async verifiedPosition(runId: string, set8: string): Promise<number> {
    let best = 0; let cursor: string | null = null; const prefix = verifyMarkPrefix(runId);
    do {
      this.paceReads(1); await this.settleReads();
      const page = await this.rawKv.list(prefix, cursor, 100);
      for (const k of page.keys) { const m = /:v([0-9]{10}):([0-9a-f]{8})$/.exec(k); if (m && m[2] === set8) best = Math.max(best, Number(m[1])); }
      cursor = page.nextCursor;
    } while (cursor);
    return best;
  }

  /**
   * The final check, in steps. Every piece of every manifest is read once, from the store (never a cached copy), with its storage units claimed BEFORE the read; a piece is checked against its manifest hash and size. Progress marks
   * (create-only, written only while the holder still owns the job's lease) record how far the check got, so after a park, a crash or a takeover the next worker continues there instead of starting again. A piece that is missing or
   * different ends the check at once with a non-verified result.
   */
  private async verifyPiecesStepwise(runId: string, manifests: readonly ChunkManifest[], fence: { check: () => Promise<boolean> }): Promise<VerifyResult[]> {
    const set8 = sha256Hex(manifests.map((m) => m.manifestHash).join(',')).slice(0, 8);
    const order: Array<{ mi: number; ci: number }> = []; manifests.forEach((m, mi) => m.chunks.forEach((_, ci) => order.push({ mi, ci })));
    let pos = Math.min(await this.verifiedPosition(runId, set8), order.length);
    const acc = manifests.map(() => ({ missing: [] as number[], mismatched: [] as number[], details: [] as string[] }));
    const mark = async (p: number): Promise<void> => {
      if (p <= 0 || !(await fence.check())) return;
      try { await this.rawKv.set(verifyMarkKey(runId, set8, p), { p }, { ttl: ttlFor('DATASET_CHUNK'), failIfExists: true }); } catch (e) { if (!isAlreadyExists(e)) throw e; }
    };
    let lastMarked = pos;
    try {
      while (pos < order.length) {
        const group = order.slice(pos, pos + READ_CONCURRENCY);
        const got = await Promise.all(group.map(async ({ mi, ci }) => {
          const m = manifests[mi], ref = m.chunks[ci]; const u = unitsOfBytes(ref.byteLength);
          const v = await getChunkValue((k) => { this.hint(k, u); return this.claimedRaw.get(k); }, m.dataset.datasetId, ref.index, ref.sha256);
          return v === undefined ? null : canonicalJson(v as never);
        }));
        group.forEach(({ mi, ci }, g) => checkChunk(manifests[mi], manifests[mi].chunks[ci], got[g], acc[mi]));
        if (acc.some((a) => a.missing.length > 0 || a.mismatched.length > 0)) {
          return manifests.map((m, i) => (acc[i].missing.length > 0 || acc[i].mismatched.length > 0 ? finishVerify(m, acc[i]) : { status: 'INVENTORY_INCOMPLETE' as const, manifestHash: m.manifestHash, details: ['NOT_CHECKED_AFTER_FAILURE'], missing: [], mismatched: [] }));
        }
        pos += group.length;
        if (pos - lastMarked >= FINAL_CHECK_MARK_EVERY) { await mark(pos); lastMarked = pos; }
      }
    } catch (e) { if ((e instanceof KvReadBudgetWait) && pos > lastMarked) await mark(pos); throw e; }
    return manifests.map((m, i) => finishVerify(m, acc[i]));
  }
}
