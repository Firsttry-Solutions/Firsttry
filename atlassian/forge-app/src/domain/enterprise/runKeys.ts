/**
 * Retention and deletion enumeration (pure over an injected KvStore; no storage write happens in this module's planners).
 *
 *  enumerateRunKeys(runId, kv)           EVERY run-bound key family of an authorised run, derived from the run id and its job record (never from a caller-supplied key
 *                                        list): chunks, dataset manifests, run manifest, job record, checkpoints (+ shards), history index/pages, governance records
 *                                        that name the run, their lineage heads, the evidence reference. A legacy snapshot key enumerates the snapshot value and
 *                                        the chain entry that registers it. Deletion ORDER puts the job record (the derivation anchor) last, so an interrupted
 *                                        deletion is resumed by re-enumerating.
 *  enumerateInstallationKeys(kv)         every ft:gov key plus the legacy snapshot/chain prefixes and pointer keys (delete-all scope; includes policy versions).
 *  planDeletion(authorisedRunIds, kv)    bounded tranches with a resumable cursor (no 1,500-key cap; the real tool's cap is a property of that tool, not of this planner).
 *  deleteRuns / verifyRemoval            execute tranches through the injected fence, then PROVE removal by listing; PROVEN only when nothing is left AND no
 *                                        undeclared run-bound key remains anywhere in the namespace.
 *  planRetentionSweep                    expiry by class from an injected time: raw 90 days (chunks, checkpoints, legacy snapshots), audit period <= 365 days.
 * Legacy single-value snapshots are enumerated for deletion and retention through their existing prefixes; nothing here (or anywhere) migrates them.
 */
import { evidenceRawDays } from './evidenceTtl';
import { LEGACY_MONITORING_EXACT_KEYS } from './legacyMonitoringInventory';
import { LIST_PAGE_SIZE, isRateLimited, retryAfterOf, type Fence, type KvStore } from './kvPort';
import { RECORD_KINDS } from './governanceRecord';
import { deriveDatasetId } from './shardedEvidence';
import { readJobRecord } from './jobRecord';
import { runManifestKey } from './runManifest';
import { analyzePublicationOrphans } from './publicationOrphans';
import { sha256Hex, parseUtcIso } from './canonical';
import {
  KEY_FAMILIES, TTL_CLASSES, verifyMarkPrefix, chunkKey, evidenceRefKey, familyForKey, historyIndexKey, jobEntityKey, jobKey, lineageHeadKey, manifestKey, runCheckpointKey, ttlOrNull, type KeyFamilyId, type TtlClass,
} from './storageKeys';

const DAY_MS = 86_400_000;
const RUN_ID = /^[A-Za-z0-9._-]{8,64}$/;
const LEGACY_KEY = /^ft:snapshot:governance:(\d+)$/;
export const LEGACY_SNAPSHOT_PREFIX = 'ft:snapshot:governance:';
export const LEGACY_CHAIN_PREFIX = 'ft:chain:v2:e:';
export const LEGACY_POINTER_KEYS = ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1', 'ft:snapshot:seed:v1', 'ft:chain:v2:head', ...LEGACY_MONITORING_EXACT_KEYS] as const;
export const DEFAULT_MAX_SCAN_KEYS = 50_000;
export const MAX_TRANCHE_KEYS = 500;

/** Which planner scope reaches each family. The type forces an entry for every declared family: adding a family without deciding its scope does not compile. */
export const PLANNER_COVERAGE: Readonly<Record<KeyFamilyId, 'RUN_SCOPE' | 'INSTALLATION_SCOPE'>> = Object.freeze({
  SCHEDULE_RUN: 'RUN_SCOPE', POLICY_EVAL: 'RUN_SCOPE', CAMPAIGN: 'RUN_SCOPE', REVIEW_ITEM: 'RUN_SCOPE', DECISION: 'RUN_SCOPE', APPROVAL: 'RUN_SCOPE', EXCEPTION: 'RUN_SCOPE', REMEDIATION: 'RUN_SCOPE', VERIFICATION: 'RUN_SCOPE',
  POLICY_VERSION: 'INSTALLATION_SCOPE', EVIDENCE_REF: 'RUN_SCOPE', LINEAGE_HEAD: 'RUN_SCOPE', RUN_CHECKPOINT: 'RUN_SCOPE', DATASET_CHUNK: 'RUN_SCOPE', DATASET_MANIFEST: 'RUN_SCOPE', RUN_MANIFEST: 'RUN_SCOPE',
  JOB_STATE: 'RUN_SCOPE', HISTORY_PAGE: 'RUN_SCOPE', HISTORY_INDEX: 'RUN_SCOPE',
  // R66: templates, the (reserved) entitlement observation and the control records are installation-level; the entity job record is run-bound (job id = run id).
  TEMPLATE: 'INSTALLATION_SCOPE', ENTITLEMENT_OBSERVATION: 'INSTALLATION_SCOPE', JOB_ENTITY: 'RUN_SCOPE', CONTROL_RECORD: 'INSTALLATION_SCOPE',
  // R68 (ID-1): actor links are keyed by governance record id, not run id: installation scope (reached by delete-all and by the identity erasure path).
  ACTOR_LINK: 'INSTALLATION_SCOPE', TRANSFORM_CERT: 'INSTALLATION_SCOPE',
  // R72: the governance-by-exception ledger is one installation-level structure (buckets, manifests, outputs, human escalation records).
  EXCEPTION_LEDGER: 'INSTALLATION_SCOPE',
  REMEDIATION_LINK: 'INSTALLATION_SCOPE',
  ERASURE_JOB: 'INSTALLATION_SCOPE',
  CAMPAIGN_PRIORITY_INDEX: 'INSTALLATION_SCOPE',
  LICENCE_CACHE: 'INSTALLATION_SCOPE',
  READ_BUDGET: 'INSTALLATION_SCOPE',
  AUDIT_EVENT: 'INSTALLATION_SCOPE',
  AUDIT_RECORD: 'INSTALLATION_SCOPE',
  EXTENDED_DATASET: 'INSTALLATION_SCOPE',
  ALERTING: 'INSTALLATION_SCOPE',
  WRITE_CHANGE: 'INSTALLATION_SCOPE',
  CONFIG_SNAPSHOT: 'INSTALLATION_SCOPE', IMPORTED_SOURCE: 'INSTALLATION_SCOPE',
});

/** History id of a run's history (deterministic, within the 64-character id limit). */
export const historyIdForRun = (runId: string): string => `hr_${sha256Hex(runId).slice(0, 32)}`;

export interface EnumeratedKey { key: string; familyId: KeyFamilyId | null; role: string }
export interface RunKeyEnumeration { runId: string; layout: 'SHARDED' | 'LEGACY_SINGLE_VALUE' | 'NONE'; keys: EnumeratedKey[]; scanTruncated: boolean }
export interface InstallationEnumeration { keys: EnumeratedKey[]; scanTruncated: boolean }
export interface ScanOptions { maxScanKeys?: number }

class Scan {
  listed = 0; truncated = false;
  constructor(private readonly kv: KvStore, readonly max: number) {}
  /** Lists a prefix completely unless the shared budget is exhausted (then the result is cut and `truncated` is set: callers must not claim completeness). */
  async keys(prefix: string): Promise<string[]> {
    const out: string[] = []; let cursor: string | null = null;
    do {
      if (this.listed >= this.max) { this.truncated = true; break; }
      const p = await this.kv.list(prefix, cursor, LIST_PAGE_SIZE);
      this.listed += p.keys.length; out.push(...p.keys); cursor = p.nextCursor;
    } while (cursor);
    return out;
  }
}

const norm = (opts?: ScanOptions) => (opts?.maxScanKeys !== undefined && Number.isInteger(opts.maxScanKeys) && opts.maxScanKeys > 0 ? opts.maxScanKeys : DEFAULT_MAX_SCAN_KEYS);

/** Ordered for deletion: governance records and heads, history, checkpoints, chunks, dataset manifests, run manifest, evidence reference, job record LAST. */
export async function enumerateRunKeys(runId: string, kv: KvStore, opts?: ScanOptions): Promise<RunKeyEnumeration> {
  if (typeof runId !== 'string' || !(RUN_ID.test(runId) || LEGACY_KEY.test(runId))) throw new Error('RUN_ID_INVALID');
  const scan = new Scan(kv, norm(opts));
  if (LEGACY_KEY.test(runId)) {
    const keys: EnumeratedKey[] = [];
    for (const k of await scan.keys(LEGACY_CHAIN_PREFIX)) { const e = (await kv.get(k)) as { snapshotKey?: unknown } | undefined; if (e && e.snapshotKey === runId) keys.push({ key: k, familyId: null, role: 'LEGACY_CHAIN_ENTRY' }); }
    if ((await kv.get(runId)) !== undefined) keys.push({ key: runId, familyId: null, role: 'LEGACY_SNAPSHOT' });
    return { runId, layout: keys.length > 0 ? 'LEGACY_SINGLE_VALUE' : 'NONE', keys, scanTruncated: scan.truncated };
  }
  const out: EnumeratedKey[] = []; const seen = new Set<string>();
  const add = (key: string, familyId: KeyFamilyId | null, role: string) => { if (!seen.has(key)) { seen.add(key); out.push({ key, familyId, role }); } };
  const exists = async (k: string) => (await kv.get(k)) !== undefined;
  const rec = await readJobRecord(kv, runId);
  // governance records that name this run, and the lineage head of each
  for (const kind of RECORD_KINDS) {
    const prefix = KEY_FAMILIES[kind].prefix;
    for (const k of await scan.keys(prefix)) {
      const v = (await kv.get(k)) as { payload?: { runId?: unknown; evidenceRunId?: unknown } } | undefined;
      if (v?.payload?.runId === runId || v?.payload?.evidenceRunId === runId) {
        add(k, kind, 'GOVERNANCE_RECORD');
        const head = lineageHeadKey(kind, k.slice(prefix.length));
        if (await exists(head)) add(head, 'LINEAGE_HEAD', 'LINEAGE_HEAD');
      }
    }
  }
  for (const k of await scan.keys(verifyMarkPrefix(runId))) add(k, 'DATASET_CHUNK', 'CHUNK_VERIFY_MARK');   // The final check's progress marks
  const hid = historyIdForRun(runId);
  for (const k of await scan.keys(`${KEY_FAMILIES.HISTORY_PAGE.prefix}${hid}:`)) add(k, 'HISTORY_PAGE', 'HISTORY_PAGE');
  if (await exists(historyIndexKey(hid))) add(historyIndexKey(hid), 'HISTORY_INDEX', 'HISTORY_INDEX');
  if (await exists(runCheckpointKey(runId))) add(runCheckpointKey(runId), 'RUN_CHECKPOINT', 'CHECKPOINT');
  for (const k of await scan.keys(`${runCheckpointKey(runId)}:`)) add(k, 'RUN_CHECKPOINT', 'CHECKPOINT_SHARD');
  if (rec) {
    const ids = rec.job.expectedDatasets.map(kind => deriveDatasetId(rec.snapshotId, kind));
    for (const id of ids) for (const k of await scan.keys(`${KEY_FAMILIES.DATASET_CHUNK.prefix}${id}:`)) add(k, 'DATASET_CHUNK', 'CHUNK');
    for (const id of ids) if (await exists(manifestKey(id))) add(manifestKey(id), 'DATASET_MANIFEST', 'DATASET_MANIFEST');
    if (await exists(runManifestKey(runId))) add(runManifestKey(runId), 'RUN_MANIFEST', 'RUN_MANIFEST');
    if (await exists(evidenceRefKey(rec.snapshotId))) add(evidenceRefKey(rec.snapshotId), 'EVIDENCE_REF', 'EVIDENCE_REF');
  } else if (await exists(runManifestKey(runId))) add(runManifestKey(runId), 'RUN_MANIFEST', 'RUN_MANIFEST');
  if (await exists(jobEntityKey(runId))) add(jobEntityKey(runId), 'JOB_ENTITY', 'JOB_ENTITY');
  if (await exists(jobKey(runId))) add(jobKey(runId), 'JOB_STATE', 'JOB');
  return { runId, layout: out.length > 0 ? 'SHARDED' : 'NONE', keys: out, scanTruncated: scan.truncated };
}

/** Delete-all scope: every ft:gov key (including policy versions), the legacy snapshot and chain-entry prefixes, and the legacy pointer keys that exist. */
export async function enumerateInstallationKeys(kv: KvStore, opts?: ScanOptions): Promise<InstallationEnumeration> {
  const scan = new Scan(kv, norm(opts)); const keys: EnumeratedKey[] = [];
  for (const k of await scan.keys('ft:gov:v1:')) keys.push({ key: k, familyId: familyForKey(k), role: 'GOVERNANCE' });
  for (const k of await scan.keys(LEGACY_SNAPSHOT_PREFIX)) keys.push({ key: k, familyId: null, role: 'LEGACY_SNAPSHOT' });
  for (const k of await scan.keys(LEGACY_CHAIN_PREFIX)) keys.push({ key: k, familyId: null, role: 'LEGACY_CHAIN_ENTRY' });
  for (const k of LEGACY_POINTER_KEYS) if ((await kv.get(k)) !== undefined) keys.push({ key: k, familyId: null, role: 'LEGACY_POINTER' });
  return { keys, scanTruncated: scan.truncated };
}

// ---- deletion planning -----------------------------------------------------------------------------------------------------------------------------

export interface DeletionTarget { runId: string; key: string; familyId: KeyFamilyId | null }
export type DeletionPlan =
  | { status: 'OK'; tranche: DeletionTarget[]; nextCursor: string | null; hasMore: boolean; scanTruncated: boolean }
  | { status: 'REFUSED'; code: 'INPUT_INVALID' | 'CURSOR_INVALID'; details: string[] };

const validRunIds = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.length >= 1 && ids.length <= 1000 && ids.every(i => typeof i === 'string' && (RUN_ID.test(i) || LEGACY_KEY.test(i))) && new Set(ids).size === ids.length;

/** A bounded tranche of the keys of the AUTHORISED runs, from `cursor` (the index of the first unfinished run). Re-planning after executing a tranche continues where it stopped. */
export async function planDeletion(authorisedRunIds: readonly string[], kv: KvStore, opts: { maxKeys?: number; cursor?: string | null; maxScanKeys?: number } = {}): Promise<DeletionPlan> {
  if (!validRunIds(authorisedRunIds)) return { status: 'REFUSED', code: 'INPUT_INVALID', details: ['RUN_IDS_INVALID'] };
  const maxKeys = opts.maxKeys ?? 100;
  if (!Number.isInteger(maxKeys) || maxKeys < 1 || maxKeys > MAX_TRANCHE_KEYS) return { status: 'REFUSED', code: 'INPUT_INVALID', details: ['MAX_KEYS_INVALID'] };
  const start = opts.cursor === undefined || opts.cursor === null ? 0 : /^\d{1,6}$/.test(opts.cursor) ? Number(opts.cursor) : -1;
  if (start < 0 || start > authorisedRunIds.length) return { status: 'REFUSED', code: 'CURSOR_INVALID', details: [] };
  const tranche: DeletionTarget[] = []; let truncated = false;
  for (let i = start; i < authorisedRunIds.length; i++) {
    const e = await enumerateRunKeys(authorisedRunIds[i], kv, { maxScanKeys: opts.maxScanKeys });
    truncated = truncated || e.scanTruncated;
    const room = maxKeys - tranche.length;
    if (e.keys.length === 0) continue;
    for (const k of e.keys.slice(0, room)) tranche.push({ runId: e.runId, key: k.key, familyId: k.familyId });
    if (e.keys.length > room) return { status: 'OK', tranche, nextCursor: String(i), hasMore: true, scanTruncated: truncated };
    if (tranche.length === maxKeys) return { status: 'OK', tranche, nextCursor: i + 1 < authorisedRunIds.length ? String(i + 1) : null, hasMore: i + 1 < authorisedRunIds.length, scanTruncated: truncated };
  }
  return { status: 'OK', tranche, nextCursor: null, hasMore: false, scanTruncated: truncated };
}

export type RemovalVerdict = { status: 'DELETED_PROVEN' | 'REMAINING' | 'UNPROVEN'; remaining: string[]; scanTruncated: boolean };

const RUN_BOUND_FAMILIES = new Set<KeyFamilyId>(['DATASET_CHUNK', 'DATASET_MANIFEST', 'RUN_MANIFEST', 'JOB_STATE', 'RUN_CHECKPOINT', 'JOB_ENTITY']);

/**
 * DELETED_PROVEN only when (1) re-enumeration of every authorised run lists nothing, and (2) no UNDECLARED run-bound key (chunk, manifest, run manifest, job,
 * checkpoint) remains anywhere in the namespace, which would be a leftover this run's anchor can no longer attribute. UNPROVEN when a scan budget cut a listing short.
 */
export async function verifyRemoval(authorisedRunIds: readonly string[], kv: KvStore, opts: ScanOptions = {}): Promise<RemovalVerdict> {
  if (!validRunIds(authorisedRunIds)) throw new Error('RUN_IDS_INVALID');
  const remaining: string[] = []; let truncated = false;
  for (const id of authorisedRunIds) { const e = await enumerateRunKeys(id, kv, opts); truncated = truncated || e.scanTruncated; remaining.push(...e.keys.map(k => k.key)); }
  if (!truncated) {
    const orphans = await analyzePublicationOrphans(kv, norm(opts)).catch((e: unknown) => { if (e instanceof Error && e.message === 'LIST_BUDGET_EXCEEDED') { truncated = true; return null; } throw e; });
    if (orphans) for (const k of orphans.undeclared) { const f = familyForKey(k); if (f && RUN_BOUND_FAMILIES.has(f)) remaining.push(k); }
  }
  const unique = [...new Set(remaining)].sort();
  return { status: unique.length > 0 ? 'REMAINING' : truncated ? 'UNPROVEN' : 'DELETED_PROVEN', remaining: unique, scanTruncated: truncated };
}

export type DeleteResult =
  | { status: 'DELETED_PROVEN'; deleted: number; runs: number }
  | { status: 'PARTIAL'; deleted: number; remaining: string[] }
  | { status: 'REFUSED'; code: 'INPUT_INVALID' | 'STALE_FENCE'; details: string[] }
  | { status: 'RATE_LIMITED'; deleted: number; retryAfterSeconds: number | null; resumable: true };

/**
 * Executes tranches until the plan is empty, then proves removal. Every delete is preceded by a fence check. A platform kill propagates; calling again resumes
 * (the job record is deleted last, so the run is still derivable). A key the platform refuses to delete propagates as the platform's error.
 */
export async function deleteRuns(authorisedRunIds: readonly string[], kv: KvStore, deps: { fence: Fence }, opts: { maxKeys?: number; maxScanKeys?: number; maxTranches?: number } = {}): Promise<DeleteResult> {
  if (!validRunIds(authorisedRunIds) || !deps?.fence || !Number.isInteger(deps.fence.token) || deps.fence.token < 1) return { status: 'REFUSED', code: 'INPUT_INVALID', details: [] };
  let deleted = 0;
  try {
    if (!(await deps.fence.check())) return { status: 'REFUSED', code: 'STALE_FENCE', details: [] };
    const maxTranches = opts.maxTranches ?? 100_000;
    let cursor: string | null = null;
    for (let t = 0; t < maxTranches; t++) {
      const plan: DeletionPlan = await planDeletion(authorisedRunIds, kv, { maxKeys: opts.maxKeys, cursor, maxScanKeys: opts.maxScanKeys });
      if (plan.status !== 'OK') return { status: 'REFUSED', code: 'INPUT_INVALID', details: plan.details };
      for (const target of plan.tranche) {
        if (!(await deps.fence.check())) return { status: 'REFUSED', code: 'STALE_FENCE', details: [] };
        await kv.delete(target.key); deleted++;
      }
      if (!plan.hasMore) break;
      cursor = plan.nextCursor;
    }
  } catch (e) {
    if (isRateLimited(e)) return { status: 'RATE_LIMITED', deleted, retryAfterSeconds: retryAfterOf(e), resumable: true };
    throw e;
  }
  const v = await verifyRemoval(authorisedRunIds, kv, { maxScanKeys: opts.maxScanKeys });
  return v.status === 'DELETED_PROVEN' ? { status: 'DELETED_PROVEN', deleted, runs: authorisedRunIds.length } : { status: 'PARTIAL', deleted, remaining: v.remaining };
}

// ---- TTL class and retention -----------------------------------------------------------------------------------------------------------------------

export interface TtlAssignment { familyId: KeyFamilyId | null; ttlClass: TtlClass; /** null: the family never expires (control records). */ ttl: { unit: 'DAYS'; value: number } | null }

/** The TTL class every stored key must be written with: registered families by their declared class; legacy snapshot, chain entry and pointer keys are raw evidence (90 days); anything else has none. */
export function ttlAssignment(key: string): TtlAssignment | null {
  const f = familyForKey(key);
  if (f) return { familyId: f, ttlClass: KEY_FAMILIES[f].ttlClass, ttl: ttlOrNull(f) };
  if (LEGACY_KEY.test(key) || key.startsWith(LEGACY_CHAIN_PREFIX) || (LEGACY_POINTER_KEYS as readonly string[]).includes(key)) return { familyId: null, ttlClass: 'RAW_90D', ttl: TTL_CLASSES.RAW_90D };
  return null;
}

export interface RetentionPolicy { auditDays?: number }
export type RetentionSweepPlan =
  | { status: 'OK'; nowMs: number; auditDays: number; runs: Array<{ runId: string; expired: 'RAW' | 'AUDIT'; keys: string[] }>; records: Array<{ key: string; familyId: KeyFamilyId; ageDays: number }>; legacy: Array<{ key: string; ageDays: number }>; scanTruncated: boolean }
  | { status: 'REFUSED'; code: 'INPUT_INVALID' | 'AUDIT_DAYS_EXCEEDS_KVS_TTL'; details: string[] };

/**
 * What a retention sweep would delete at `nowMs` (injected clock): raw evidence (chunks, checkpoints) of runs older than 90 days; whole runs and standalone
 * governance records older than the audit period (default and ceiling 365 days: the KVS TTL cannot exceed one year); legacy snapshots older than 90 days by
 * the timestamp in their key. Planning only: nothing is deleted or rewritten.
 */
export async function planRetentionSweep(kv: KvStore, nowMs: number, policy: RetentionPolicy = {}, opts: ScanOptions = {}): Promise<RetentionSweepPlan> {
  if (!Number.isFinite(nowMs)) return { status: 'REFUSED', code: 'INPUT_INVALID', details: ['NOW_INVALID'] };
  const auditDays = policy.auditDays ?? TTL_CLASSES.AUDIT_PERIOD_MAX_365D.value;
  if (!Number.isInteger(auditDays) || auditDays < 1) return { status: 'REFUSED', code: 'INPUT_INVALID', details: ['AUDIT_DAYS_INVALID'] };
  if (auditDays > TTL_CLASSES.AUDIT_PERIOD_MAX_365D.value) return { status: 'REFUSED', code: 'AUDIT_DAYS_EXCEEDS_KVS_TTL', details: [] };
  const rawDays = evidenceRawDays();
  const scan = new Scan(kv, norm(opts));
  const runs: Array<{ runId: string; expired: 'RAW' | 'AUDIT'; keys: string[] }> = []; const covered = new Set<string>();
  for (const jk of await scan.keys(KEY_FAMILIES.JOB_STATE.prefix)) {
    const runId = jk.slice(KEY_FAMILIES.JOB_STATE.prefix.length);
    const rec = RUN_ID.test(runId) ? await readJobRecord(kv, runId) : null;
    const created = rec ? parseUtcIso(rec.job.createdAtUtc) : null;
    if (!rec || created === null) continue;
    const age = Math.floor((nowMs - created) / DAY_MS);
    if (age < rawDays) continue;
    const e = await enumerateRunKeys(runId, kv, opts);
    if (age >= auditDays) { runs.push({ runId, expired: 'AUDIT', keys: e.keys.map(k => k.key) }); e.keys.forEach(k => covered.add(k.key)); }
    else { const raw = e.keys.filter(k => k.familyId === 'DATASET_CHUNK' || k.familyId === 'RUN_CHECKPOINT').map(k => k.key); if (raw.length > 0) runs.push({ runId, expired: 'RAW', keys: raw }); }
  }
  const records: Array<{ key: string; familyId: KeyFamilyId; ageDays: number }> = [];
  for (const kind of RECORD_KINDS) for (const k of await scan.keys(KEY_FAMILIES[kind].prefix)) {
    if (covered.has(k)) continue;
    const v = (await kv.get(k)) as { createdAtUtc?: unknown } | undefined;
    const t = parseUtcIso(v?.createdAtUtc);
    if (t !== null && Math.floor((nowMs - t) / DAY_MS) >= auditDays) records.push({ key: k, familyId: kind, ageDays: Math.floor((nowMs - t) / DAY_MS) });
  }
  const legacy: Array<{ key: string; ageDays: number }> = [];
  for (const k of await scan.keys(LEGACY_SNAPSHOT_PREFIX)) {
    const m = LEGACY_KEY.exec(k); const ms = m ? Number(m[1]) : NaN;
    if (Number.isSafeInteger(ms) && Math.floor((nowMs - ms) / DAY_MS) >= rawDays) legacy.push({ key: k, ageDays: Math.floor((nowMs - ms) / DAY_MS) });
  }
  return { status: 'OK', nowMs, auditDays, runs, records, legacy, scanTruncated: scan.truncated };
}
