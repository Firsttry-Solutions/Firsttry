/**
 * REAL adapters of the reporting reader ports over the KvStore port (R66 integration E1). Read-only: this module contains no storage write.
 *
 *   createEvidenceReader      EvidenceReader over (a) the shipped legacy storage: the history index `ft:snapshot:index:v1` and the snapshot values
 *                             `ft:snapshot:governance:<ms>` and (b) committed SHARDED runs: job record + run manifest + dataset manifests (+ chunk presence).
 *   createCollectionStatusReader  CollectionStatusReader over the collection job records (`ft:gov:v1:ejob:*`, routed to the ftjob entity by the KvStore adapter)
 *                             and the installation flags record.
 *
 * Rules (tests pin each):
 *  - A legacy snapshot is described, never upgraded: its EvidenceRef carries contentHash = the recorded canonicalHash (hashKind CANONICAL_HASH) and coverage from the
 *    stored per-dataset coverage when the value has it, otherwise legacyCoverage() (UNKNOWN: completeness asserted by the earlier version, not verified). Anything
 *    that cannot form a valid EvidenceRef is left out and the result says so (`historyTruncated`): nothing is invented.
 *  - A sharded run is visible only when its job record is COMMITTED, its run manifest is valid and consistent with the dataset manifests, and the chain registration
 *    exists (the same presentability rule as publication.readPublicationState, without reading chunks). Sharded runs carry datasets, not findings: `findingsAvailable`
 *    is false for them and no finding is ever derived.
 *  - The retention state of the newest committed run is classified by retention.classifyRetention from the manifests, the chunk presence and a REAL hash
 *    verification of the present chunks (bounded to MAX_VERIFY_CHUNKS; above that the state is not computed here and null is returned, never a guess). Retained
 *    governance metadata is unknown to this adapter (the decision store is Integration D's): the default says "none", which can only move a manifest-less run
 *    from HISTORICAL_METADATA_RETAINED to RAW_EXPIRED_UNDER_POLICY, never claim more evidence than exists.
 *  - A malformed stored value of a record this adapter must read (the legacy index, a collection job record, the flags record) is REPORTED by throwing a fixed code,
 *    so the dashboard section becomes an explicit ERROR. Nothing is swallowed or defaulted.
 *  - Time comes from the injected clock.
 */
import { isSeverity } from '../../domain/enterprise/severity';
import { HEX64, parseUtcIso } from '../../domain/enterprise/canonical';
import { validateEvidenceRef, summarizeCoverage, type EvidenceRef } from '../../domain/enterprise/evidenceRef';
import { COVERAGE_DATASETS, hasCoverage, legacyCoverage, overallState, type CoverageState } from '../../resolvers/coverage';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { LEGACY_SNAPSHOT_PREFIX } from '../../domain/enterprise/runKeys';
import { KEY_FAMILIES, chunkKey, controlRecordKey } from '../../domain/enterprise/storageKeys';
import { readJobRecord, readManifests, type PublicationJobRecord } from '../../domain/enterprise/jobRecord';
import { runManifestKey, validateRunManifest, type RunManifest } from '../../domain/enterprise/runManifest';
import { verifyManifestAsync, readVerifiedItems, type ChunkManifest } from '../../domain/enterprise/shardedEvidence';
import { chunkReaderOver } from '../../domain/enterprise/publication';
import { classifyRetention, resolveRetentionPolicy, retentionInputsFromVerify, type RetentionState } from '../../domain/enterprise/retention';
import { validateJobRecord, type JobRecord } from '../../domain/enterprise/collection/jobModel';
import { DEFAULT_FLAGS } from '../../domain/enterprise/collection/controlFlags';
import { unreadableCodeOf } from '../../domain/enterprise/collection/jobStore';
import { validateControl } from '../../domain/enterprise/collection/installationControl';
import { validateFlagsRecord } from './jobEntityStore';
import { runContentHashOf } from '../../domain/enterprise/reporting/packFormat5';
import { STALE_AFTER_MS } from '../../domain/enterprise/reporting/dashboardService';
import type { CollectionHealthDto, DatasetStatusDto } from '../../domain/enterprise/reporting/viewModels';
import type { Severity } from '../../domain/enterprise/reporting/pagination';
import type { CollectionStatusReader, EvidenceReader, EvidenceSnapshotList, EvidenceSnapshotView, RetentionDisplayInput } from '../../domain/enterprise/reporting/readerPorts';

const DAY_MS = 86_400_000;
export const LEGACY_INDEX_KEY = 'ft:snapshot:index:v1';
export const MAX_RUN_KEYS = 400;
export const MAX_IDENTITY_CHUNKS = 16;
export const MAX_VERIFY_CHUNKS = 120;
export const MAX_JOB_KEYS = 200;
export const RECENT_RUNS_SHOWN = 5;
export const LEGACY_SCHEMA_VERSION = 'firsttry-snapshot@legacy';
/**
 * S1b: the EvidenceRef schema requires a collection context, and a legacy snapshot has none on record. This is a SCHEMA PLACEHOLDER (the enum cannot be changed without a schema
 * change): it is never read as authority. Authority of such a ref is derived by `authorityOfRef` (CANONICAL_HASH / legacy schema version => LEGACY_UNKNOWN).
 */
export const LEGACY_CONTEXT_PLACEHOLDER = 'ADMIN_INITIATED' as const;
const LEGACY_KEY = /^ft:snapshot:governance:(\d+)$/;
/** Severities that are risks in this view (INFO is informational and excluded by design). */
const isRiskSeverity = (s: unknown): boolean => isSeverity(s) && s !== 'INFO';

export interface ReaderDeps {
  readonly kv: KvStore;
  readonly clock: Clock;
  /** True when retained governance metadata (decision, exception, remediation, verification records) still cites the run. Default: none (see the module header). */
  readonly retainedMetadata?: (runId: string) => Promise<boolean>;
  /** Override of MAX_VERIFY_CHUNKS (tests; a smaller value only makes the adapter refuse to classify earlier). */
  readonly maxVerifyChunks?: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const iso = (ms: number): string => new Date(ms).toISOString();

// ---- paged listing, bounded -------------------------------------------------------------------------------------------------------------------------

async function listBounded(kv: KvStore, prefix: string, max: number): Promise<{ keys: string[]; truncated: boolean }> {
  const keys: string[] = []; let cursor: string | null = null;
  do {
    const p = await kv.list(prefix, cursor, 50);
    for (const k of p.keys) { if (keys.length >= max) return { keys, truncated: true }; keys.push(k); }
    cursor = p.nextCursor;
  } while (cursor);
  return { keys, truncated: false };
}

// ---- sharded run probe (shared with exportSource) ----------------------------------------------------------------------------------------------------

export type RunProbe =
  | { status: 'OK'; rec: PublicationJobRecord; run: RunManifest; manifests: ChunkManifest[] }
  | { status: 'NO_JOB' }
  | { status: 'NOT_COMMITTED'; rec: PublicationJobRecord }
  | { status: 'MANIFESTS_MISSING'; rec: PublicationJobRecord; missing: string[] }
  | { status: 'RUN_MANIFEST_INVALID'; rec: PublicationJobRecord };

/** Reads the job record, the dataset manifests and the run manifest of a run. No chunk is read. `OK` means presentable as committed (marker, run manifest, manifests, chain). */
export async function probeCommittedRun(kv: KvStore, runId: string): Promise<RunProbe> {
  const rec = await readJobRecord(kv, runId);
  if (!rec) return { status: 'NO_JOB' };
  if (rec.job.state !== 'COMMITTED' || rec.job.committedManifests === null || !rec.chain) return { status: 'NOT_COMMITTED', rec };
  const { manifests, missing } = await readManifests(kv, rec);
  if (missing.length > 0) return { status: 'MANIFESTS_MISSING', rec, missing };
  const run = validateRunManifest(await kv.get(runManifestKey(runId)));
  const consistent = run.ok && (rec.runManifestHash === undefined || run.value.runHash === rec.runManifestHash) && manifests.every(m => run.value.datasets.some(d => d.manifestHash === m.manifestHash));
  if (!run.ok || !consistent) return { status: 'RUN_MANIFEST_INVALID', rec };
  return { status: 'OK', rec, run: run.value, manifests };
}

/** Number of chunk keys present for a dataset (a key listing: no chunk value is read). */
export async function presentChunkIndexes(kv: KvStore, datasetId: string): Promise<Set<number>> {
  const prefix = chunkKey(datasetId, 0).slice(0, -10);
  const out = new Set<number>(); let cursor: string | null = null;
  do {
    const p = await kv.list(prefix, cursor, 50);
    for (const k of p.keys) { const n = Number(k.slice(prefix.length).split(':')[0]); if (Number.isInteger(n) && n >= 0) out.add(n); }
    cursor = p.nextCursor;
  } while (cursor);
  return out;
}

/** `exhaustive` also probes the runs older than the `limit` newest readable ones, only to report `truncated` (an unreadable run anywhere in the history); the user-facing history needs that disclosure, the idle pump and the single-run readers do not. */
/** True when the run holds the three permission datasets (a full collection); a light (SHALLOW) one does not. */
export const hasPermissionDatasets = (p: { manifests: ReadonlyArray<{ dataset: { datasetKind: string } }> }): boolean => { const k = new Set(p.manifests.map((m) => m.dataset.datasetKind)); return k.has('permissionSchemes') && k.has('projectSchemeMapping') && k.has('projectRoles'); };
/** `match`: only runs that satisfy it count toward `limit` (the scan is still bounded by MAX_RUN_KEYS); a readable run that does not match is returned in `dropped` with `noMatchReason` (never cut off before the filter, so a full run behind many light ones is still found). */
export async function newestCommittedRuns(kv: KvStore, limit: number, opts: { exhaustive?: boolean; match?: (p: Extract<RunProbe, { status: 'OK' }>) => boolean; noMatchReason?: 'NO_DEEP_DATASETS' | 'NO_MATCH' } = {}): Promise<{ probes: Array<Extract<RunProbe, { status: 'OK' }>>; truncated: boolean; dropped: DroppedRun[] }> {
  const { keys, truncated } = await listBounded(kv, KEY_FAMILIES.JOB_STATE.prefix, MAX_RUN_KEYS);
  // The job records are read once and ordered newest first; only as many runs as `limit` needs are probed (manifests and run manifest), instead of every committed run (R68 idle-pump budget).
  const committed: Array<{ runId: string; createdAtUtc: string }> = [];
  for (const k of keys) {
    const runId = k.slice(KEY_FAMILIES.JOB_STATE.prefix.length);
    const rec = await readJobRecord(kv, runId);
    if (!rec || rec.job.state !== 'COMMITTED') continue;     // a DRAFT is not evidence; its leftovers are the publication service's concern
    committed.push({ runId, createdAtUtc: rec.job.createdAtUtc });
  }
  committed.sort((x, y) => (x.createdAtUtc < y.createdAtUtc ? 1 : x.createdAtUtc > y.createdAtUtc ? -1 : x.runId < y.runId ? 1 : -1));
  const probes: Array<Extract<RunProbe, { status: 'OK' }>> = []; const dropped: DroppedRun[] = [];
  let incomplete = truncated;
  for (const c of committed) {
    const full = probes.length >= limit;
    if (full && opts.exhaustive !== true) break;
    const p = await probeCommittedRun(kv, c.runId);
    if (p.status === 'OK' && opts.match && !opts.match(p)) { dropped.push({ runId: c.runId, createdAtUtc: c.createdAtUtc, reason: opts.noMatchReason ?? 'NO_MATCH' }); continue; }
    if (p.status === 'OK') { if (!full) probes.push(p); } else { incomplete = true; if (p.status !== 'NO_JOB') dropped.push({ runId: c.runId, createdAtUtc: c.createdAtUtc, reason: p.status }); }
  }
  probes.sort((a, b) => (a.run.createdAtUtc < b.run.createdAtUtc ? 1 : a.run.createdAtUtc > b.run.createdAtUtc ? -1 : a.rec.runId < b.rec.runId ? 1 : -1));
  return { probes: probes.slice(0, limit), truncated: incomplete, dropped };
}

/**
 * The committed runs that are NEWER than the run a screen used and were passed over, with the reason: a run whose own records are missing or invalid is dropped by `newestCommittedRuns` before any screen sees it,
 * so it is named here. `extra` carries the screen's own reasons for the readable newer runs it skipped (for example no permission data).
 */
export function passedOver(res: { probes: ReadonlyArray<{ rec: { runId: string; job: { createdAtUtc: string } } }>; dropped: readonly DroppedRun[] }, shownRunId: string | null, extra: ReadonlyMap<string, string> = new Map()): Array<{ runId: string; reason: string }> {
  const all: Array<{ runId: string; createdAtUtc: string; reason: string }> = [...res.dropped];
  for (const p of res.probes) if (extra.has(p.rec.runId)) all.push({ runId: p.rec.runId, createdAtUtc: p.rec.job.createdAtUtc, reason: extra.get(p.rec.runId)! });
  const shown = shownRunId === null ? null : (res.probes.find((p) => p.rec.runId === shownRunId)?.rec.job.createdAtUtc ?? null);
  return all.filter((x) => shown === null || x.createdAtUtc > shown).sort((a, b) => (a.createdAtUtc < b.createdAtUtc ? 1 : a.createdAtUtc > b.createdAtUtc ? -1 : a.runId < b.runId ? 1 : -1)).map((x) => ({ runId: x.runId, reason: x.reason }));
}
/** The store-level facts of "the newest usable committed collection": which one it is and which more recent committed ones were passed over (their own records missing or invalid). */
export async function newestRunFacts(kv: KvStore): Promise<{ runId: string | null; collectedAtUtc: string | null; skipped: Array<{ runId: string; reason: string }> }> {
  const res = await newestCommittedRuns(kv, 1); const shown = res.probes[0] ?? null;
  return { runId: shown ? shown.rec.runId : null, collectedAtUtc: shown ? shown.run.createdAtUtc : null, skipped: passedOver(res, shown ? shown.rec.runId : null) };
}
export interface DroppedRun { readonly runId: string; readonly createdAtUtc: string; readonly reason: 'NOT_COMMITTED' | 'MANIFESTS_MISSING' | 'RUN_MANIFEST_INVALID' | 'NO_DEEP_DATASETS' | 'NO_MATCH' }

// ---- legacy snapshots -------------------------------------------------------------------------------------------------------------------------------

function legacyView(entry: Record<string, unknown>, payload: unknown): EvidenceSnapshotView | null {
  const snapshotId = entry.snapshotId as string;
  const p = isObj(payload) ? payload : null;
  const cov = p && hasCoverage(p.collection) ? ((p.collection as { coverage: Record<string, { state: CoverageState; reason?: unknown }> }).coverage) : null;
  const inventory = p && Array.isArray(p.projectInventory) ? (p.projectInventory as Array<Record<string, unknown>>) : null;
  const identityPresent = inventory !== null && inventory.every(x => isObj(x) && x.id !== undefined && x.id !== null && String(x.id) !== '');
  const coverage = summarizeCoverage((cov ? { ...cov, overall: (p!.collection as { coverage: { overall: CoverageState } }).coverage.overall } : legacyCoverage()) as never, { historyTruncated: entry.findingKeysTruncated === true, projectIdentityPresent: identityPresent });
  const ref = { snapshotId, contentHash: entry.canonicalHash as string, hashKind: 'CANONICAL_HASH' as const, evidenceSchemaVersion: LEGACY_SCHEMA_VERSION, collectionContext: LEGACY_CONTEXT_PLACEHOLDER, collectedAtUtc: entry.createdAtUtc as string, coverage };
  const valid = validateEvidenceRef(ref);
  if (!valid.ok) return null;
  const datasets: DatasetStatusDto[] = COVERAGE_DATASETS.map(kind => ({
    kind, coverage: cov ? cov[kind].state : 'UNKNOWN', reason: cov ? (typeof cov[kind].reason === 'string' ? (cov[kind].reason as string) : null) : 'LEGACY_ASSERTED_NOT_VERIFIED',
    collectedAtUtc: ref.collectedAtUtc, maxAgeMs: STALE_AFTER_MS, evidence: valid.value as EvidenceRef,
  }));
  // Findings: from the stored snapshot (complete), only when the grants were evaluated; a finding whose project has no Jira project ID has no identity and is left out (flagged).
  let findings: EvidenceSnapshotView['findings'] = []; let findingsAvailable = false; let findingsTruncated = false;
  const grants = p && isObj(p.accessGrants) ? p.accessGrants : null;
  if (grants && grants.status === 'EVALUATED' && Array.isArray(grants.findings)) {
    findingsAvailable = true;
    const idByKey = new Map<string, string>();
    for (const x of inventory ?? []) if (isObj(x) && x.id !== undefined && x.id !== null && String(x.id) !== '') idByKey.set(String(x.key), String(x.id));
    const fromIndex = isObj(entry.findingProjectIds) ? (entry.findingProjectIds as Record<string, unknown>) : {};
    for (const [k, v] of Object.entries(fromIndex)) if (typeof v === 'string' && v !== '' && !idByKey.has(k)) idByKey.set(k, v);
    const out: Array<{ findingId: string; projectId: string; severity: Severity }> = [];
    for (const f of grants.findings as Array<Record<string, unknown>>) {
      if (!isObj(f) || typeof f.id !== 'string' || !Array.isArray(f.appliesTo)) { findingsTruncated = true; continue; }   // a malformed row is a data-quality gap: counts become lower bounds (never silently complete)
      if (f.severity === 'INFO') continue;                                                                           // INFO is informational, not a risk here
      if (!isRiskSeverity(f.severity)) { findingsTruncated = true; continue; }                                        // R76c: an UNKNOWN severity is never dropped silently or read as INFO: the list is flagged incomplete
      for (const key of f.appliesTo) {
        const projectId = idByKey.get(String(key));
        if (projectId === undefined) { findingsTruncated = true; continue; }
        out.push({ findingId: f.id, projectId, severity: f.severity as Severity });   // validated by isRiskSeverity above
      }
    }
    findings = out;
  }
  return { runId: snapshotId, layout: 'LEGACY_SINGLE_VALUE', ref: valid.value as EvidenceRef, datasets, findings, findingsTruncated, findingsAvailable };
}

async function legacySnapshots(deps: ReaderDeps, limit: number): Promise<{ views: EvidenceSnapshotView[]; incomplete: boolean }> {
  const idx = await deps.kv.get(LEGACY_INDEX_KEY);
  if (idx === undefined) return { views: [], incomplete: false };
  if (!isObj(idx) || !Array.isArray(idx.entries)) throw new Error('LEGACY_INDEX_MALFORMED');
  const policy = resolveRetentionPolicy(); if (!policy.ok) throw new Error('RETENTION_POLICY_INVALID');
  const now = deps.clock.nowMs();
  const views: EvidenceSnapshotView[] = []; let incomplete = false;
  for (const e of idx.entries as unknown[]) {
    if (views.length >= limit) break;
    if (!isObj(e) || typeof e.snapshotId !== 'string' || !LEGACY_KEY.test(e.snapshotId) || typeof e.canonicalHash !== 'string' || !HEX64.test(e.canonicalHash) || parseUtcIso(e.createdAtUtc) === null) { incomplete = true; continue; }
    const createdMs = Number((LEGACY_KEY.exec(e.snapshotId) as RegExpExecArray)[1]);
    if (Number.isSafeInteger(createdMs) && now - createdMs >= policy.value.rawDays * DAY_MS) continue;   // past the 90-day class: the shipped readLive rule
    const v = legacyView(e, await deps.kv.get(e.snapshotId));
    if (v) views.push(v); else incomplete = true;
  }
  return { views, incomplete };
}

// ---- sharded snapshots ------------------------------------------------------------------------------------------------------------------------------

async function projectIdentityPresent(kv: KvStore, manifests: readonly ChunkManifest[]): Promise<boolean> {
  const projects = manifests.find(m => m.dataset.datasetKind === 'projects');
  if (!projects || projects.chunkCount > MAX_IDENTITY_CHUNKS) return false;
  for (const ref of projects.chunks) {
    const its = await readVerifiedItems((k) => kv.get(k), projects, ref.index);   // Compared with the manifest (a damaged piece throws ChunkIntegrityError; a pause propagates)
    if (!its.every(x => isObj(x) && typeof x.projectId === 'string' && x.projectId !== '')) return false;
  }
  return true;
}

async function shardedView(kv: KvStore, p: Extract<RunProbe, { status: 'OK' }>): Promise<EvidenceSnapshotView | null> {
  const byKind = new Map(p.manifests.map(m => [m.dataset.datasetKind, m]));
  const part = (k: typeof COVERAGE_DATASETS[number]) => { const m = byKind.get(k); return m ? { state: m.coverage.state, reason: m.coverage.reason, basis: m.coverage.basis } : { state: 'UNKNOWN' as CoverageState, reason: 'DATASET_NOT_COLLECTED', basis: 'NOT_COLLECTED' }; };
  const parts = { accounts: part('accounts'), projects: part('projects'), projectSchemeMapping: part('projectSchemeMapping'), projectRoles: part('projectRoles'), permissionSchemes: part('permissionSchemes') };
  const identity = await projectIdentityPresent(kv, p.manifests);
  const ref = {
    snapshotId: p.rec.snapshotId, contentHash: runContentHashOf(p.manifests.map(m => ({ kind: m.dataset.datasetKind, datasetHash: m.datasetHash }))), hashKind: 'CONTENT_HASH' as const,
    evidenceSchemaVersion: p.manifests[0].dataset.schemaVersion, collectionContext: p.run.collectionContext, collectedAtUtc: p.run.createdAtUtc,
    coverage: summarizeCoverage({ ...parts, overall: overallState(parts) } as never, { historyTruncated: false, projectIdentityPresent: identity }),
  };
  const valid = validateEvidenceRef(ref);
  if (!valid.ok) return null;
  const datasets: DatasetStatusDto[] = COVERAGE_DATASETS.map(kind => ({ kind, coverage: parts[kind].state, reason: parts[kind].reason, collectedAtUtc: byKind.has(kind) ? (byKind.get(kind) as ChunkManifest).createdAtUtc : null, maxAgeMs: STALE_AFTER_MS, evidence: valid.value as EvidenceRef }));
  return { runId: p.rec.runId, layout: 'SHARDED_COMMITTED', ref: valid.value as EvidenceRef, datasets, findings: [], findingsTruncated: false, findingsAvailable: false };
}

// ---- retention --------------------------------------------------------------------------------------------------------------------------------------

const STATE_RANK: Readonly<Record<RetentionState, number>> = { COMPLETE_EVIDENCE_AVAILABLE: 0, HISTORICAL_METADATA_RETAINED: 1, RAW_EXPIRED_UNDER_POLICY: 2, UNEXPECTED_MISSING_EVIDENCE: 3, INTEGRITY_VERIFICATION_FAILED: 4 };

/** Classifies a committed run: each dataset by classifyRetention, the run as the least favourable dataset. Null when the run has more chunks than MAX_VERIFY_CHUNKS. */
export async function classifyRun(deps: ReaderDeps, p: Extract<RunProbe, { status: 'OK' }>): Promise<{ state: RetentionState; evidenceAsOfUtc: string | null; ageDays: number | null; reasons: string[] } | null> {
  const policy = resolveRetentionPolicy(); if (!policy.ok) throw new Error('RETENTION_POLICY_INVALID');
  if (p.manifests.reduce((a, m) => a + m.chunkCount, 0) > (deps.maxVerifyChunks ?? MAX_VERIFY_CHUNKS)) return null;
  const retained = deps.retainedMetadata ? await deps.retainedMetadata(p.rec.runId) : false;
  let worst: { state: RetentionState; evidenceAsOfUtc: string | null; ageDays: number | null; reasons: string[] } | null = null;
  for (const m of p.manifests) {
    const v = await verifyManifestAsync(m, chunkReaderOver(deps.kv));
    const inputs = retentionInputsFromVerify(v, m.chunkCount);
    const a = classifyRetention({ manifest: m, chunkPresence: inputs.chunkPresence, hashVerification: inputs.hashVerification, nowMs: deps.clock.nowMs(), policy: policy.value, retainedMetadataPresent: retained, evidenceCreatedAtUtc: m.createdAtUtc });
    if (!a.ok) throw new Error(`RETENTION_CLASSIFICATION_FAILED:${a.errors[0]}`);
    if (worst === null || STATE_RANK[a.value.state] > STATE_RANK[worst.state]) worst = { state: a.value.state, evidenceAsOfUtc: a.value.evidenceAsOfUtc, ageDays: a.value.ageDays, reasons: [...a.value.reasons] };
  }
  return worst;
}

// ---- the evidence reader ----------------------------------------------------------------------------------------------------------------------------

export function createEvidenceReader(deps: ReaderDeps): EvidenceReader {
  if (!deps || !deps.kv || !deps.clock) throw new Error('READER_DEPS_INVALID');
  return {
    async recentSnapshots(limit: number): Promise<EvidenceSnapshotList> {
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('SNAPSHOT_LIMIT_INVALID');
      const legacy = await legacySnapshots(deps, limit);
      const sharded = await newestCommittedRuns(deps.kv, limit, { exhaustive: true });
      const shardedViews: EvidenceSnapshotView[] = []; let incomplete = legacy.incomplete || sharded.truncated;
      for (const p of sharded.probes) { const v = await shardedView(deps.kv, p); if (v) shardedViews.push(v); else incomplete = true; }
      const all = [...legacy.views, ...shardedViews].sort((a, b) => (a.ref.collectedAtUtc < b.ref.collectedAtUtc ? -1 : a.ref.collectedAtUtc > b.ref.collectedAtUtc ? 1 : a.runId < b.runId ? -1 : 1));
      return { snapshots: all.slice(Math.max(0, all.length - limit)), historyTruncated: incomplete };
    },
    async retentionOfLatestRun(): Promise<RetentionDisplayInput | null> {
      const { probes } = await newestCommittedRuns(deps.kv, 1);
      if (probes.length === 0) return null;
      const c = await classifyRun(deps, probes[0]);
      return c ? { runId: probes[0].rec.runId, state: c.state, evidenceAsOfUtc: c.evidenceAsOfUtc, ageDays: c.ageDays, reasons: c.reasons } : null;
    },
    async latestExportableRun(): Promise<string | null> {
      const { probes } = await newestCommittedRuns(deps.kv, 1);
      if (probes.length === 0) return null;
      const p = probes[0];
      for (const m of p.manifests) {
        const present = await presentChunkIndexes(deps.kv, m.dataset.datasetId);
        if (m.chunks.some(c => !present.has(c.index))) return null;   // chunks gone: the enterprise pack cannot be built, so it is not offered
      }
      return p.rec.runId;
    },
  };
}

// ---- collection status ------------------------------------------------------------------------------------------------------------------------------

/** The production KvStore adapter returns an `ftjob` entity ROW (index projection + `record`), the EntityJobStore layout; a plain KVS/test value is the record itself. Hosted defect D10: the reader validated the ROW as if it were the record. */
const recordOfRow = (raw: unknown): unknown => (isObj(raw) && 'record' in raw && 'seq' in raw && typeof (raw as { role?: unknown }).role === 'string' ? (raw as { record: unknown }).record : raw);

export function createCollectionStatusReader(deps: Pick<ReaderDeps, 'kv' | 'clock'>): CollectionStatusReader {
  if (!deps || !deps.kv || !deps.clock) throw new Error('READER_DEPS_INVALID');
  return {
    async health(): Promise<CollectionHealthDto | null> {
      const flagsRaw = recordOfRow(await deps.kv.get(controlRecordKey('flags')));
      const unreadable = { jobs: 0, records: [] as string[], codes: [] as string[] };
      // REL-24: the SAME checks as the collection itself: while either single record cannot be read no collection starts, so the page must never say "current" without a word.
      const flagErrors = flagsRaw === undefined ? [] : ((v) => (v.ok ? [] : v.errors))(validateFlagsRecord(flagsRaw) as { ok: boolean; errors: string[] });
      const flagsUnreadable = flagErrors.length > 0;
      if (flagsUnreadable) { unreadable.records.push('FLAGS'); unreadable.codes.push(flagErrors[0] === 'FLAGS_SCHEMA_VERSION' ? 'HIGHER_VERSION' : flagErrors[0] === 'SCHEMA_VERSION_INVALID' ? 'INVALID_VERSION' : flagErrors.every((e) => e === 'FLAGS_UNKNOWN_FIELDS') ? 'UNKNOWN_FIELD' : 'DAMAGED'); }
      const controlRaw = recordOfRow(await deps.kv.get(controlRecordKey('installation')));
      const control = controlRaw === undefined ? null : validateControl(controlRaw);
      if (control && !control.ok) { unreadable.records.push('CONTROL'); unreadable.codes.push(unreadableCodeOf(control.errors ?? [])); }
      const scheduleEnabled = flagsRaw === undefined || flagsUnreadable ? DEFAULT_FLAGS.scheduleEnabled : (flagsRaw as { scheduleEnabled: boolean }).scheduleEnabled;
      const { keys, truncated } = await listBounded(deps.kv, KEY_FAMILIES.JOB_ENTITY.prefix, MAX_JOB_KEYS);
      if (truncated) throw new Error('COLLECTION_JOB_LIST_TRUNCATED');   // the newest job could be among the unread: no partial status is presented as the status
      const jobs: JobRecord[] = [];
      for (const k of keys) {
        const raw = recordOfRow(await deps.kv.get(k));
        if (raw === undefined) continue;
        const v = validateJobRecord(raw);
        if (!v.ok) { unreadable.jobs++; unreadable.codes.push(unreadableCodeOf(v.errors ?? [])); continue; }   // one unreadable record never hides the others
        jobs.push(v.value);
      }
      if (jobs.length === 0 && flagsRaw === undefined && unreadable.jobs === 0 && unreadable.records.length === 0) return null;
      jobs.sort((a, b) => b.createdAtMs - a.createdAtMs || (a.jobId < b.jobId ? -1 : 1));
      const done = jobs.filter(j => j.state === 'COMMITTED' || j.state === 'PARTIAL' || j.state === 'FAILED');
      const lastOk = jobs.find(j => j.state === 'COMMITTED');
      const lastFail = jobs.find(j => j.state === 'FAILED');
      let consecutive = 0;
      for (const j of done) { if (j.state === 'FAILED') consecutive++; else break; }
      return {
        scheduleEnabled, expectedIntervalMs: null,
        lastSuccessAtUtc: lastOk ? iso(lastOk.updatedAtMs) : null, lastFailureAtUtc: lastFail ? iso(lastFail.updatedAtMs) : null,
        lastFailureCode: lastFail ? (lastFail.terminalReason ?? lastFail.lastErrorCode ?? null) : null, consecutiveFailures: consecutive,
        recentRuns: jobs.slice(0, RECENT_RUNS_SHOWN).map(j => ({ state: j.state, startedAtUtc: iso(j.createdAtMs) })), evidence: null,
        ...(unreadable.jobs > 0 || unreadable.records.length > 0 ? { unreadable: { jobs: unreadable.jobs, records: unreadable.records, codes: [...new Set(unreadable.codes)].sort() } } : {}),
      };
    },
  };
}
