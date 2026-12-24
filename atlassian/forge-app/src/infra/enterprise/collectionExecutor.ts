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
import { canonicalJson, sha256Hex } from '../../domain/enterprise/canonical';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import { COVERAGE_DATASETS, projectIdOf, projectPageVerdict, type CoverageState } from '../../resolvers/coverage';
import { buildManifest, deriveDatasetId, startJob, validateChunkManifest, CHUNK_BYTE_BUDGET, type BuiltChunk, type ChunkManifest, type ChunkRef, type DatasetKind } from '../../domain/enterprise/shardedEvidence';
import { READ_CONCURRENCY } from '../../domain/enterprise/shardedEvidence';
import { publishDatasets } from '../../domain/enterprise/publication';
import type { ChainPort, KvStore } from '../../domain/enterprise/kvPort';
import { chunkKey, manifestKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { KEYED_FP, buildCheckpoint, nextPendingKey, COLLECTION_ORDER, type Checkpoint, type DatasetProgress, type ProgressKey } from '../../domain/enterprise/collection/checkpoint';
import { planCollection, finalizeDatasetCoverage, type AppReadability, type AppReadableKey, type DatasetFacts, type DatasetPlanItem } from '../../domain/enterprise/collection/planner';
import type { BatchContext, BatchExecutor, BatchOutcome } from '../../domain/enterprise/collection/runner';
import type { CollectionKind, JobRecord } from '../../domain/enterprise/collection/jobModel';
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import type { DatasetPlanLite } from '../../domain/enterprise/collection/admission';
import type { JobStore } from '../../domain/enterprise/collection/jobStore';
import { isAlreadyExists } from '../kvlock';
import { TRACKED } from '../../domain/enterprise/grantAnalysis';
import type { KeyedRefProvider } from './keyedRefProvider';
import type { TransportRecorder } from './transportPrincipalRecorder';
import { buildAttestedManifestV2 } from '../../domain/enterprise/collection/attestationWriterV2';
import { identityOfSealedDataset, principalOfIdentity } from '../../domain/enterprise/collection/authority';
import type { AttestationKeyProvider } from '../../domain/enterprise/collection/attestationV2';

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

export interface ExecutorDeps {
  readonly kv: KvStore;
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

type Outcome = Awaited<ReturnType<import('../../domain/enterprise/collection/quotaGovernor').QuotaGovernor['execute']>>;

export class CollectionExecutor implements BatchExecutor {
  constructor(private readonly d: ExecutorDeps) {
    if (!d || !d.kv || !d.store || !d.clock || !d.chain || !d.jira) throw new Error('EXECUTOR_DEPS_INVALID');
  }
  private get page(): number { return this.d.pageSize ?? 50; }
  private get pages(): number { return this.d.pagesPerBatch ?? 4; }

  private planItem(job: JobRecord, key: ProgressKey): DatasetPlanItem {
    const p = planCollection({ contextKind: job.contextKind, collectionKind: job.collectionKind, appReadability: job.contextKind === 'ADMIN_INITIATED' ? { permissionSchemes: 'SUPPORTED', projectSchemeMapping: 'UNVERIFIED', projectRoles: 'UNVERIFIED' } : (this.d.appReadability ?? { permissionSchemes: 'SUPPORTED' }) });
    const item = p.items.find((i) => i.kind === key && i.action === 'COLLECT');
    if (!item) throw new Error(`NO_PLAN_ITEM:${key}`);
    return item;
  }

  private nextCp(cp: Checkpoint, key: ProgressKey, patch: Partial<DatasetProgress>, ctx: BatchContext, before: { calls: number; points: number; r429: number; retries: number }): Checkpoint {
    const s = ctx.governor.stats;
    const r = buildCheckpoint({
      jobId: cp.jobId, planHash: cp.planHash, batchIndex: cp.batchIndex + 1, datasets: { ...cp.datasets, [key]: { ...cp.datasets[key], ...patch } },
      counters: { jiraCalls: cp.counters.jiraCalls + (s.requests - before.calls), pointsEstimated: cp.counters.pointsEstimated + (s.pointsCharged - before.points), retries: cp.counters.retries + (s.retries - before.retries), http429: cp.counters.http429 + (s.burst429 + s.quota429 - before.r429), batches: cp.counters.batches + 1 },
      bufferHash: null,
    });
    if (!r.ok) throw new Error(`EXECUTOR_CHECKPOINT_INVALID:${(r.errors ?? []).join(',')}`);
    return r.value;
  }

  private chunkText(datasetId: string, index: number, items: unknown[]): string { return canonicalJson({ datasetId, index, items, schemaVersion: 1 }); }

  private async writeChunk(datasetId: string, index: number, text: string): Promise<void> {
    const key = chunkKey(datasetId, index);
    const value = JSON.parse(text);
    if (Buffer.byteLength(text, 'utf8') > CHUNK_BYTE_BUDGET) throw new Error('CHUNK_EXCEEDS_BUDGET');
    try { await this.d.kv.set(key, value, { ttl: ttlFor('DATASET_CHUNK'), failIfExists: true }); return; } catch (e) { if (!isAlreadyExists(e)) throw e; }
    const cur = await this.d.kv.get(key);
    if (cur === undefined || canonicalJson(cur as never) !== text) throw new EvidenceIntegrityError(`chunk ${index} exists with a different body`);
  }

  private async readChunkTexts(datasetId: string, count: number): Promise<string[]> {
    const out: string[] = [];
    for (let i = 0; i < count; i += READ_CONCURRENCY) {   // bounded concurrency (R68), order preserved
      const idx = Array.from({ length: Math.min(READ_CONCURRENCY, count - i) }, (_, k) => i + k);
      const got = await Promise.all(idx.map((n) => this.d.kv.get(chunkKey(datasetId, n))));
      got.forEach((v, k) => { if (v === undefined) throw new EvidenceIntegrityError(`chunk ${idx[k]} missing`); out.push(canonicalJson(v as never)); });
    }
    return out;
  }

  /** Seal one dataset: refs from the stored chunks, coverage from the facts (capped by the context ceiling), manifest written create-only/equal. */
  private async seal(job: JobRecord, key: DatasetKind, chunksWritten: number, facts: DatasetFacts): Promise<Partial<DatasetProgress>> {
    const now = this.d.clock.nowMs();
    const rec = finalizeDatasetCoverage(this.planItem(job, key), facts, { nowMs: now, readAtMs: now }, job.contextKind);
    const datasetId = deriveDatasetId(job.jobId, key);
    const texts = await this.readChunkTexts(datasetId, chunksWritten);
    const refs: ChunkRef[] = texts.map((t, i) => ({ index: i, byteLength: Buffer.byteLength(t, 'utf8'), sha256: sha256Hex(t), count: (JSON.parse(t).items as unknown[]).length }));
    const mInput = { dataset: { datasetId, datasetKind: key, schemaVersion: SCHEMA }, jobId: job.jobId, collectionContext: job.contextKind, coverage: { state: rec.state, reason: rec.reason, basis: rec.basis.slice(0, 300) }, createdAtUtc: iso(now), chunkRefs: refs };
    const m = this.attested(job, key, rec.state, mInput, now) ?? buildManifest(mInput);
    if (!m.ok) throw new Error(`MANIFEST_BUILD_FAILED:${(m.errors ?? []).join(',')}`);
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
      const schemes: any[] = Array.isArray((out as { body: any }).body?.permissionSchemes) ? (out as { body: any }).body.permissionSchemes : [];
      // Stored: id, name and ONLY the grants of the two tracked permissions (the access-review surface), in the Jira shape buildProjectAccess reads. Nothing else of a scheme is kept.
      const items = schemes.map((sc) => ({ id: String(sc.id), name: typeof sc.name === 'string' ? sc.name : null, grants: Array.isArray(sc.permissions) ? sc.permissions.length : 0,
        tracked: (Array.isArray(sc.permissions) ? sc.permissions : []).filter((g: any) => g && (TRACKED as readonly string[]).includes(g.permission)).map((g: any) => ({ permission: g.permission, holder: { type: String(g.holder?.type ?? ''), ...(g.holder?.type !== 'user' && g.holder?.parameter !== undefined ? { parameter: String(g.holder.parameter) } : {}), ...(g.holder?.type !== 'user' && g.holder?.value !== undefined ? { value: String(g.holder.value) } : {}),   /* a direct USER grant carries an account identifier in parameter/value: counted by type only, never stored (D12) */ ...(g.holder?.group?.name !== undefined ? { group: { name: String(g.holder.group.name) } } : {}) } })) }));
      let written = 0, cur: unknown[] = [];
      for (const it of items) {
        if (cur.length > 0 && Buffer.byteLength(this.chunkText(datasetId, written, [...cur, it]), 'utf8') > CHUNK_BYTE_BUDGET - 4096) { await this.writeChunk(datasetId, written, this.chunkText(datasetId, written, cur)); written++; cur = []; }
        cur.push(it);
      }
      if (cur.length > 0) { await this.writeChunk(datasetId, written, this.chunkText(datasetId, written, cur)); written++; }
      const sealed = await this.seal(job, key, written, { kind: 'permissionSchemes', schemesRead: items.length, failureCode: null });
      return { kind: 'PROGRESS', checkpoint: this.nextCp(cp, key, { ...sealed, cursor: { kind: 'OFFSET', startAt: items.length }, chunksWritten: written, recordsCollected: items.length }, ctx, before) };
    }

    if (key === 'projectSchemeMapping' || key === 'projectRoles') return this.runGrantBatch(ctx, key, datasetId, before);

    const items: unknown[] = []; let anomaly: string | null = p.anomaly; let ended = false; let lastFp = p.lastChunkSha256; let collected = p.recordsCollected; let reportedProjectEnd = false;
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
      if (n > 0 && ctx.budget.softExceeded()) break;
      if (key === 'accounts') {
        const out = await gov.execute({ endpoint: 'users/search', call: () => this.d.jira.usersSearch(startAt, this.page) });
        const parked = this.park(out, cp); if (parked) { if (items.length === 0) return parked; break; }   // pages already read are kept (checkpointed below): a quota window smaller than one batch must still make progress
        if (out.kind === 'HTTP_FAILURE') return fail(`HTTP_${out.status}`.slice(0, 100));
        const data = (out as { body: unknown }).body;
        if (!Array.isArray(data)) { anomaly = 'MALFORMED_PAGE'; break; }
        if (data.length === 0) { ended = true; break; }
        const ids: string[] = []; let missing = false, dup = false;
        for (const u of data) {
          const id = u && typeof u === 'object' && (u as any).accountId ? String((u as any).accountId) : null;
          if (id === null) { missing = true; continue; }
          if (seenInBatch.has(id) || ids.includes(id)) dup = true;
          ids.push(id); seenInBatch.add(id);
          items.push({ accountType: typeof (u as any).accountType === 'string' ? (u as any).accountType : 'unknown', active: (u as any).active === true });
        }
        // Page identity: HMAC over the job id and the SORTED id list (order-insensitive, as PERSONAL_DATA_INVENTORY_R76 row 12 documents: a re-ordered repeat of a page is still a repeated page). Only the keyed value is stored.
        const fp = `fp1.${fpGen}.${fpCheck}.${(fpHmac as (m: string) => string)(`ft-pagefp:v1:${job.jobId}:${canonicalJson([...ids].sort())}`)}`;
        let repeated = fp === lastFp;
        if (!repeated && legacyPending !== null) repeated = sha256Hex(canonicalJson(ids)) === legacyPending;   // COMPARE_ONCE: transient, in memory only
        legacyPending = null;
        if (missing) anomaly = 'MISSING_IDENTITY'; else if (dup) anomaly = 'DUPLICATE_RECORDS'; else if (repeated) anomaly = 'REPEATED_PAGE';
        lastFp = fp; startAt += data.length; collected += data.length;
      } else {
        const out = await gov.execute({ endpoint: 'project/search', call: () => this.d.jira.projectSearch(startAt, this.page) });
        const parked = this.park(out, cp); if (parked) { if (items.length === 0) return parked; break; }
        if (out.kind === 'HTTP_FAILURE') return fail(`HTTP_${out.status}`.slice(0, 100));
        const body = (out as { body: any }).body;
        if (!body || !Array.isArray(body.values)) { anomaly = 'MALFORMED_PAGE'; break; }
        let missing = false, dup = false;
        for (const v of body.values) {
          const id = projectIdOf(v);
          if (id === null) { missing = true; continue; }
          if (seenInBatch.has(id)) dup = true;
          seenInBatch.add(id);
          items.push({ projectId: id, key: typeof v.key === 'string' ? v.key : null, name: typeof v.name === 'string' ? v.name : null, style: typeof v.style === 'string' ? v.style : null });
        }
        const total = collected + body.values.length;
        const verdict = projectPageVerdict(total, body.values.length, body.isLast, body.total);
        if (missing) anomaly = 'MISSING_IDENTITY'; else if (dup) anomaly = 'DUPLICATE_IDENTITY'; else if (verdict.anomaly) anomaly = verdict.anomaly;
        startAt += body.values.length; collected = total;
        if (verdict.next === 'END') { ended = true; reportedProjectEnd = true; }
      }
    }

    let written = p.chunksWritten;
    if (items.length > 0) { await this.writeChunk(datasetId, written, this.chunkText(datasetId, written, items)); written++; }
    const patch: Partial<DatasetProgress> = { status: 'IN_PROGRESS', cursor: { kind: 'OFFSET', startAt }, chunksWritten: written, recordsCollected: collected, lastChunkSha256: lastFp, anomaly };
    if (ended || anomaly !== null) {
      if (key === 'accounts') Object.assign(patch, await this.seal(job, key, written, { kind: 'accounts', endedOnEmptyPage: ended && anomaly === null, anomaly, failureCode: null, interrupted: false }));
      else {
        let comparison: Extract<DatasetFacts, { kind: 'projects' }>['adminComparison'] = null;
        if (job.contextKind === 'ADMIN_INITIATED' && this.d.adminListing && anomaly === null) {
          const ours = new Set<string>();
          for (const t of await this.readChunkTexts(datasetId, written)) for (const i of JSON.parse(t).items as Array<{ projectId: string }>) ours.add(i.projectId);
          const cmp = await this.compareAdminListing(ctx, ours, `ds_${sha256Hex(`${job.jobId}|admin-compare`).slice(0, 32)}`);
          if ('parked' in cmp) return cmp.parked;
          if ('pending' in cmp) return { kind: 'PROGRESS', checkpoint: this.nextCp(cp, key, patch, ctx, before) };   // the listing is complete here, the comparison continues in the next batch
          comparison = cmp.value;
        }
        Object.assign(patch, await this.seal(job, key, written, { kind: 'projects', paginationEnded: reportedProjectEnd || ended, anomaly, failureCode: null, interrupted: false, adminComparison: comparison }));
      }
    }
    return { kind: 'PROGRESS', checkpoint: this.nextCp(cp, key, patch, ctx, before) };
  }

  /** All items of a SEALED dataset of this job (the manifest is the inventory). */
  private async datasetItems(job: JobRecord, kind: DatasetKind): Promise<any[]> {
    const m = validateChunkManifest(await this.d.kv.get(manifestKey(deriveDatasetId(job.jobId, kind))));
    if (!m.ok) throw new EvidenceIntegrityError(`${kind} manifest missing`);
    const out: any[] = [];
    for (const t of await this.readChunkTexts(m.value.dataset.datasetId, m.value.chunkCount)) out.push(...(JSON.parse(t).items as unknown[]));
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
    const items: unknown[] = []; const end = Math.min(projects.length, at + this.page);
    for (; at < end; at++) {
      if (items.length > 0 && ctx.budget.softExceeded()) break;
      const pr = projects[at]; const k = pr.key;
      if (k === null) { items.push({ projectId: pr.projectId, key: null, ...(key === 'projectSchemeMapping' ? { schemeId: null } : { roles: [] }), error: 'PROJECT_KEY_MISSING' }); continue; }
      if (key === 'projectSchemeMapping') {
        const out = await gov.execute({ endpoint: 'project/{key}/permissionscheme', call: () => grants.projectScheme(k) });
        const parked = this.park(out, cp); if (parked) { if (items.length === 0) return parked; break; }
        if (out.kind === 'HTTP_FAILURE') { items.push({ projectId: pr.projectId, key: k, schemeId: null, error: `HTTP_${out.status}` }); continue; }
        const id = (out as { body: any }).body?.id;
        items.push(id === undefined || id === null ? { projectId: pr.projectId, key: k, schemeId: null, error: 'PROJECT_SCHEME_MALFORMED' } : { projectId: pr.projectId, key: k, schemeId: String(id) });
        continue;
      }
      const scheme = (schemes as Map<string, any[]>).get(String((mapping as Map<string, string | null>).get(pr.projectId) ?? ''));
      if (scheme === undefined) { items.push({ projectId: pr.projectId, key: k, roles: [], error: 'SCHEME_NOT_AVAILABLE' }); continue; }
      const needed = new Set<string>(); for (const g of scheme) if (g.holder?.type === 'projectRole') needed.add(String(g.holder.parameter ?? g.holder.value ?? ''));
      if (needed.size === 0) { items.push({ projectId: pr.projectId, key: k, roles: [] }); continue; }
      // Cheaper pattern (R68): the role list call is not needed. Project roles are instance-wide, so each role the scheme grants through is read directly by its id; a role Jira does not return for the project (404) is recorded as PROJECT_ROLE_MISSING for that project, never skipped silently.
      const roles: Array<{ id: string; name: string; groups: string[]; userCount: number }> = []; let error: string | null = null; let parkedRole: BatchOutcome | null = null;
      for (const rid of [...needed].sort()) {
        const rd = await gov.execute({ endpoint: 'project/{key}/role/{id}', call: () => grants.projectRole(k, rid) });
        const pk = this.park(rd, cp); if (pk) { parkedRole = pk; break; }
        if (rd.kind === 'HTTP_FAILURE') { error = rd.status === 404 ? 'PROJECT_ROLE_MISSING' : `HTTP_${rd.status}`; break; }
        const body = (rd as { body: any }).body; const actors: any[] = body?.actors;
        if (!Array.isArray(actors) || actors.some((a) => !a || typeof a !== 'object' || typeof a.type !== 'string')) { error = 'PROJECT_ROLE_MALFORMED'; break; }
        roles.push({ id: rid, name: String(body?.name ?? rid), groups: actors.filter((a) => a.type === 'atlassian-group-role-actor').map((a) => String(a.actorGroup?.displayName ?? a.actorGroup?.name ?? a.displayName)), userCount: actors.filter((a) => a.type === 'atlassian-user-role-actor').length });
      }
      if (parkedRole) { if (items.length === 0) return parkedRole; break; }
      if (error === null) for (const id of needed) if (!roles.some((r) => r.id === id)) { error = 'PROJECT_ROLE_MISSING'; break; }
      items.push({ projectId: pr.projectId, key: k, roles, ...(error ? { error } : {}) });
    }
    let written = p.chunksWritten;
    if (items.length > 0) { await this.writeChunk(datasetId, written, this.chunkText(datasetId, written, items)); written++; }
    const patch: Partial<DatasetProgress> = { status: 'IN_PROGRESS', cursor: { kind: 'OFFSET', startAt: at }, chunksWritten: written, recordsCollected: at };
    if (at >= projects.length) {
      let failed = 0; for (const t of await this.readChunkTexts(datasetId, written)) for (const i of JSON.parse(t).items as Array<{ error?: string }>) if (i.error) failed++;
      Object.assign(patch, await this.seal(job, key, written, { kind: key, attempted: projects.length, read: projects.length - failed, failed, interrupted: false, failureCode: null }));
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
      if (ctx.budget.softExceeded()) break;   // out of time: keep what was read; the next batch continues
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
    const { job, checkpoint, holder } = ctx;
    if (this.d.firstSlice !== true || job.contextKind !== 'ADMIN_INITIATED') return { kind: 'SKIPPED', code: 'DISABLED' };
    const kinds = Object.keys(checkpoint.datasets).filter((k) => isCoverage(k) && checkpoint.datasets[k].status === 'SEALED').sort() as DatasetKind[];
    if (kinds.length === 0) return { kind: 'SKIPPED', code: 'NOTHING_SEALED' };
    const runId = sha256Hex(`${job.jobId}|first-slice|${kinds.join(',')}`);
    const createdAtUtc = iso(job.createdAtMs - 1000);
    const datasets: Array<{ chunks: BuiltChunk[]; manifest: ChunkManifest }> = [];
    for (const kind of kinds) {
      const old = validateChunkManifest(await this.d.kv.get(manifestKey(deriveDatasetId(job.jobId, kind))));
      if (!old.ok || old.value.manifestHash !== checkpoint.datasets[kind].sealedManifestHash) return { kind: 'FAILED', code: 'INTEGRITY_FAILURE' };
      const datasetId = deriveDatasetId(runId, kind);
      const texts = (await this.readChunkTexts(old.value.dataset.datasetId, old.value.chunkCount)).map((t, i) => this.chunkText(datasetId, i, JSON.parse(t).items as unknown[]));
      const refs: ChunkRef[] = texts.map((t, i) => ({ index: i, byteLength: Buffer.byteLength(t, 'utf8'), sha256: sha256Hex(t), count: (JSON.parse(t).items as unknown[]).length }));
      const m = buildManifest({ dataset: { datasetId, datasetKind: kind, schemaVersion: SCHEMA }, jobId: runId, collectionContext: job.contextKind, coverage: { state: old.value.coverage.state, reason: old.value.coverage.reason, basis: old.value.coverage.basis }, createdAtUtc: old.value.createdAtUtc, chunkRefs: refs });
      if (!m.ok) return { kind: 'FAILED', code: 'MANIFEST_BUILD_FAILED' };
      datasets.push({ manifest: m.value, chunks: texts.map((t, i) => ({ ref: refs[i], text: t })) });
    }
    const draft = startJob({ jobId: runId, createdAtUtc, expectedDatasets: kinds });
    if (!draft.ok) return { kind: 'FAILED', code: 'DRAFT_INVALID' };
    const fence = { token: holder.generation, check: async (): Promise<boolean> => { const j = await this.d.store.getJob(job.jobId); return j !== null && j.state === 'RUNNING' && j.lease !== null && j.lease.generation === holder.generation; } };
    const r = await publishDatasets({ snapshotId: runId, job: draft.value as never, datasets }, { kv: this.d.kv, fence, chain: this.d.chain, clock: this.d.clock, actor: NO_ACTOR });
    if (r.status === 'COMMITTED') return { kind: 'COMMITTED', runId, datasets: kinds };
    if (r.status === 'REPLAY_COMMITTED') return { kind: 'SKIPPED', code: 'ALREADY_PUBLISHED', runId };
    if (r.status === 'RATE_LIMITED') return { kind: 'FAILED', code: 'RATE_LIMITED' };
    return { kind: 'FAILED', code: String((r as { code?: string }).code ?? 'REFUSED').slice(0, 60) };
  }

  /** Seal-and-commit through the publication contract under the job's fencing token. Idempotent: a repeat after a crash replays the committed publication. */
  async commitRun(ctx: { job: JobRecord; holder: { holderId: string; generation: number } }): Promise<{ readonly kind: 'COMMITTED' } | { readonly kind: 'FAIL'; readonly code: string }> {
    const { job, holder } = ctx;
    const kinds = Object.keys(job.checkpoint.datasets).filter((k) => isCoverage(k) && job.checkpoint.datasets[k].status === 'SEALED').sort() as DatasetKind[];
    if (kinds.length === 0) return { kind: 'FAIL', code: 'NOTHING_SEALED' };
    const datasets: Array<{ chunks: BuiltChunk[]; manifest: ChunkManifest }> = [];
    for (const kind of kinds) {
      const raw = await this.d.kv.get(manifestKey(deriveDatasetId(job.jobId, kind)));
      const m = validateChunkManifest(raw);
      if (!m.ok || m.value.manifestHash !== job.checkpoint.datasets[kind].sealedManifestHash) return { kind: 'FAIL', code: 'INTEGRITY_FAILURE' };
      const texts = await this.readChunkTexts(m.value.dataset.datasetId, m.value.chunkCount);
      datasets.push({ manifest: m.value, chunks: texts.map((t, i) => ({ ref: m.value.chunks[i], text: t })) });
    }
    const draft = startJob({ jobId: job.jobId, createdAtUtc: iso(job.createdAtMs), expectedDatasets: kinds });
    if (!draft.ok) return { kind: 'FAIL', code: 'NON_RETRYABLE_ERROR' };
    const fence = { token: holder.generation, check: async (): Promise<boolean> => { const j = await this.d.store.getJob(job.jobId); return j !== null && j.state === 'RUNNING' && j.lease !== null && j.lease.generation === holder.generation; } };
    const r = await publishDatasets({ snapshotId: job.jobId, job: draft.value as never, datasets, chunksAlreadyStored: true }, { kv: this.d.kv, fence, chain: this.d.chain, clock: this.d.clock, actor: NO_ACTOR });
    if (r.status === 'COMMITTED' || r.status === 'REPLAY_COMMITTED') return { kind: 'COMMITTED' };
    if (r.status === 'RATE_LIMITED') throw Object.assign(new Error('PUBLICATION_RATE_LIMITED'), { code: 'RATE_LIMITED' });
    const code = (r as { code: string }).code;
    if (code === 'STALE_FENCE') return { kind: 'FAIL', code: 'COMMIT_FENCED' };
    return { kind: 'FAIL', code: code === 'VERIFICATION_FAILED' || code === 'CHUNK_CONFLICT' || code === 'MANIFEST_CONFLICT' || code === 'RUN_MANIFEST_CONFLICT' ? 'INTEGRITY_FAILURE' : 'NON_RETRYABLE_ERROR' };
  }
}
