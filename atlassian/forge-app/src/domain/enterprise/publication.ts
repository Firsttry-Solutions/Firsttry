/**
 * Idempotent evidence publication (pure orchestration over injected ports: KvStore, Fence, ChainPort, Clock).
 *
 * WRITE ORDER (every write is preceded by a fence check):
 *   1. job record, DRAFT (create-only)                      declares the snapshot id and expected datasets: every key of the run is derivable from it
 *   2. every chunk (immutable; skipped when identical bytes already exist, refused when different)
 *   3. every dataset manifest
 *   4. the RUN MANIFEST                                      last DATA write
 *      -- re-verification of every dataset manifest against the stored chunks (verifyManifestAsync) --
 *   5. hash-chain registration of the run manifest hash      (ChainPort.register: idempotent)
 *   6. the COMMIT MARKER: the job record overwritten as COMMITTED   the last write of the publication
 * A job is presentable as committed evidence only when its marker exists AND the stored run manifest, dataset manifests and chunks still verify.
 *
 * WHAT AN INTERRUPTION LEAVES (tested after EVERY write index):
 *   before 6: a DRAFT job. Nothing is declared, so every ft:gov key it wrote is a flagged leftover (analyzePublicationOrphans); resumePublication finishes
 *             it when every dataset manifest is present and verifies (it rebuilds and writes a missing run manifest), otherwise sweeps and abandons it.
 *   between 5 and 6: additionally a registered chain entry. It is not orphaned: resume finds it through the idempotent register (no second entry), and if the
 *             job is abandoned instead, the abandonment record carries the chain reference (state ABANDONED_AFTER_REGISTRATION). reconcileChainRegistrations
 *             names every chain entry's state; an entry no job and no abandonment record explains is reported ORPHAN_CHAIN_ENTRY with an action.
 *   LIMITATION: the chain is append-only, so a registration can never be undone; and the current hashChain.ts accepts only snapshot payloads, so the real chain
 *             cannot take a run manifest until the G06 kind switch exists. Until then the port has no production adapter.
 */
import { canonicalJson, contentHashOf, sha256Hex } from './canonical';
import { NO_ACTOR } from './actorRef';
import { commitJob, deriveDatasetId, planCommitWrites, verifyManifestAsync, type BuiltChunk, type ChunkManifest, type JobDraft, type JobState, type VerifyResult } from './shardedEvidence';
import { buildRunManifest, runManifestKey, validateRunManifest, type RunManifest } from './runManifest';
import { chainPayloadHash, createGovernanceRecord, deriveIdempotencyKey, deriveRecordId, validateGovernanceRecord, type GovernanceRecord } from './governanceRecord';
import { getChunkValue } from './chunkAddress';
import { KEY_FAMILIES, chunkKey, familyForKey, jobKey, manifestKey, recordKey, ttlFor } from './storageKeys';
import { isRateLimited, retryAfterOf, type ChainPort, type ChainRegistration, type KvStore, type PublicationDeps } from './kvPort';
import { parseJobRecord, readJobRecord, readManifests, type PublicationJobRecord } from './jobRecord';
import { enumerateRunKeys } from './runKeys';
import type { AuditEvent } from './sharedContracts';

/** `chunksAlreadyStored` (R68): the caller just READ these chunk texts from storage (the collection executor), so the per-chunk ensure pass is skipped; the verification pass below still reads every stored chunk and checks it against its manifest hash. */
export interface PublicationInput { snapshotId: string; job: JobDraft; datasets: ReadonlyArray<{ chunks: readonly BuiltChunk[]; manifest: ChunkManifest }>; chunksAlreadyStored?: boolean;
  /** The caller verifies the stored pieces itself, in steps (deps.verifyChunks), so `datasets[].chunks` may be empty: only manifests are planned, written and registered here. */
  chunksVerifiedByCaller?: boolean }

export type PublicationRefusalCode =
  | 'INPUT_INVALID' | 'DATASET_ID_NOT_DERIVED' | 'JOB_CONTENT_CONFLICT' | 'JOB_ABANDONED' | 'JOB_ALREADY_COMMITTED' | 'STALE_FENCE' | 'CHUNK_CONFLICT' | 'MANIFEST_CONFLICT'
  | 'RUN_MANIFEST_CONFLICT' | 'VERIFICATION_FAILED' | 'CHAIN_REGISTRATION_MISMATCH' | 'COMMIT_REFUSED' | 'SWEEP_INCOMPLETE' | 'JOB_RECORD_UNREADABLE';

export type PublicationResult =
  | { status: 'COMMITTED' | 'REPLAY_COMMITTED'; replay: boolean; runId: string; runManifestHash: string; chain: ChainRegistration | null; audit: AuditEvent[] }
  | { status: 'REFUSED'; code: PublicationRefusalCode; details: string[] }
  | { status: 'RATE_LIMITED'; retryAfterSeconds: number | null; resumable: true };

export type ResumeResult =
  | { status: 'COMMITTED' | 'REPLAY_COMMITTED'; replay: boolean; runId: string; runManifestHash: string; chain: ChainRegistration | null; audit: AuditEvent[] }
  | { status: 'ABANDONED' | 'ALREADY_ABANDONED'; record: GovernanceRecord; sweptKeys: number; chainRegistration: ChainRegistration | null; audit: AuditEvent[] }
  | { status: 'NOT_FOUND' }
  | { status: 'REFUSED'; code: PublicationRefusalCode; details: string[] }
  | { status: 'RATE_LIMITED'; retryAfterSeconds: number | null; resumable: true };

class StaleFenceSignal extends Error { constructor() { super('STALE_FENCE'); this.name = 'StaleFenceSignal'; } }
class Refusal extends Error { constructor(readonly code: PublicationRefusalCode, readonly details: string[] = []) { super(code); this.name = 'Refusal'; } }

const RUN_ID = /^[A-Za-z0-9._-]{8,64}$/;
const iso = (ms: number): string => new Date(ms).toISOString();
const refuse = (code: PublicationRefusalCode, details: string[] = []): { status: 'REFUSED'; code: PublicationRefusalCode; details: string[] } => ({ status: 'REFUSED', code, details });
const validFence = (f: unknown): boolean => !!f && Number.isInteger((f as { token: unknown }).token) && (f as { token: number }).token >= 1 && typeof (f as { check: unknown }).check === 'function';

/** Translate the two expected non-bug outcomes; everything else (including a platform kill) propagates unchanged. */
function translate(e: unknown): { status: 'REFUSED'; code: PublicationRefusalCode; details: string[] } | { status: 'RATE_LIMITED'; retryAfterSeconds: number | null; resumable: true } {
  if (e instanceof StaleFenceSignal) return refuse('STALE_FENCE');
  if (e instanceof Refusal) return refuse(e.code, e.details);
  if (isRateLimited(e)) return { status: 'RATE_LIMITED', retryAfterSeconds: retryAfterOf(e), resumable: true };
  throw e;
}

const ttlOf = (key: string) => { const f = familyForKey(key); return f ? ttlFor(f) : { unit: 'DAYS' as const, value: 90 }; };

function guarded(deps: PublicationDeps) {
  return {
    async write(key: string, value: unknown, failIfExists = false): Promise<void> {
      if (!(await deps.fence.check())) throw new StaleFenceSignal();
      await deps.kv.set(key, value, { ttl: ttlOf(key), ...(failIfExists ? { failIfExists: true } : {}) });
    },
    async remove(key: string): Promise<void> {
      if (!(await deps.fence.check())) throw new StaleFenceSignal();
      await deps.kv.delete(key);
    },
  };
}

const auditEvent = (deps: PublicationDeps, kind: string, outcome: AuditEvent['outcome'], runId: string, hash: string | null, reason: string | null): AuditEvent => ({
  eventId: `ev_${sha256Hex(`${kind}\n${runId}\n${hash ?? ''}`).slice(0, 32)}`, occurredAtUtc: iso(deps.clock.nowMs()), kind, actor: deps.actor ?? NO_ACTOR, capability: 'COLLECT', outcome, subjectRef: runId, evidenceContentHash: hash, reasonCode: reason,
});

const chainRequest = (runId: string, runManifestHash: string) => ({ runId, payload: { kind: 'RUN_MANIFEST', runId, runManifestHash }, snapshotKey: runManifestKey(runId) });
const chainMatches = (reg: ChainRegistration, runId: string, runManifestHash: string) => reg.snapshotHash === chainPayloadHash(chainRequest(runId, runManifestHash).payload) && reg.snapshotKey === runManifestKey(runId);

export const abandonRecordKey = (runId: string): string => recordKey('SCHEDULE_RUN', deriveRecordId('SCHEDULE_RUN', deriveIdempotencyKey('SCHEDULE_RUN', ['abandon', runId])));
export async function readAbandonRecord(kv: KvStore, runId: string): Promise<GovernanceRecord | null> {
  const v = await kv.get(abandonRecordKey(runId));
  if (v === undefined) return null;
  const r = validateGovernanceRecord(v);
  return r.ok ? r.value : null;
}

/** Reader that returns the exact canonical chunk text from the stored object (chunks are stored as objects so the value never doubles in size by string escaping). */
export const chunkReaderOver = (kv: KvStore) => ({
  readChunk: async (datasetId: string, index: number, sha256?: string): Promise<string | null> => { const v = await getChunkValue((k) => kv.get(k), datasetId, index, sha256); return v === undefined ? null : canonicalJson(v as never); },
});

async function verifyAll(kv: KvStore, manifests: readonly ChunkManifest[]): Promise<VerifyResult[]> {
  const out: VerifyResult[] = [];
  for (const m of manifests) out.push(await verifyManifestAsync(m, chunkReaderOver(kv)));
  return out;
}

/** Steps 5 and 6: chain registration then the commit marker. Shared by publish and resume. */
async function registerAndCommit(deps: PublicationDeps, g: ReturnType<typeof guarded>, rec: PublicationJobRecord, run: RunManifest, manifests: readonly ChunkManifest[], results: readonly VerifyResult[]): Promise<PublicationResult> {
  if (!(await deps.fence.check())) throw new StaleFenceSignal();
  const reg = await deps.chain.register(chainRequest(rec.runId, run.runHash));
  if (!reg || !chainMatches(reg, rec.runId, run.runHash)) throw new Refusal('CHAIN_REGISTRATION_MISMATCH');
  // The manifests and the run manifest are read once more immediately before the marker, so a deletion or change in the window since verification refuses the commit instead of marking it.
  const again = await readManifests(deps.kv, rec);
  if (again.missing.length > 0 || again.manifests.length !== manifests.length || again.manifests.some((m, i) => m.manifestHash !== manifests[i].manifestHash)) throw new Refusal('VERIFICATION_FAILED', ['MANIFEST_CHANGED_BEFORE_COMMIT']);
  const runAgain = validateRunManifest(await deps.kv.get(runManifestKey(rec.runId)));
  if (!runAgain.ok || runAgain.value.runHash !== run.runHash) throw new Refusal('VERIFICATION_FAILED', ['RUN_MANIFEST_CHANGED_BEFORE_COMMIT']);
  if (!(await deps.fence.check())) throw new StaleFenceSignal();
  const committed = commitJob(rec.job, manifests, results, iso(deps.clock.nowMs()));
  if (!committed.ok) throw new Refusal('COMMIT_REFUSED', committed.errors);
  const next: PublicationJobRecord = { ...rec, runManifestHash: run.runHash, fenceToken: Math.max(rec.fenceToken, deps.fence.token), job: committed.value as JobState, chain: reg };
  await g.write(jobKey(rec.runId), next);
  return { status: 'COMMITTED', replay: false, runId: rec.runId, runManifestHash: run.runHash, chain: reg, audit: [auditEvent(deps, 'EVIDENCE_PUBLISHED', 'ALLOWED', rec.runId, run.runHash, null)] };
}

const replayOf = (deps: PublicationDeps, rec: PublicationJobRecord): PublicationResult => ({ status: 'REPLAY_COMMITTED', replay: true, runId: rec.runId, runManifestHash: rec.runManifestHash as string, chain: rec.chain, audit: [auditEvent(deps, 'EVIDENCE_PUBLISH_REPLAYED', 'ALLOWED', rec.runId, rec.runManifestHash ?? null, null)] });

async function ensureSame(deps: PublicationDeps, g: ReturnType<typeof guarded>, key: string, value: unknown, conflict: PublicationRefusalCode): Promise<void> {
  const cur = await deps.kv.get(key);
  if (cur !== undefined) { if (canonicalJson(cur) !== canonicalJson(value)) throw new Refusal(conflict, [key]); return; }
  await g.write(key, value);
}

export async function publishDatasets(input: PublicationInput, deps: PublicationDeps): Promise<PublicationResult> {
  if (!deps || !validFence(deps.fence) || !deps.kv || !deps.chain || !deps.clock) return refuse('INPUT_INVALID', ['DEPS_INVALID']);
  if (!input || typeof input !== 'object' || typeof input.snapshotId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.snapshotId) || !Array.isArray(input.datasets)) return refuse('INPUT_INVALID');
  const plan = planCommitWrites(input.job, input.datasets as never, { chunksVerifiedByCaller: input.chunksVerifiedByCaller === true });
  if (!plan.ok) return refuse('INPUT_INVALID', plan.errors);
  const manifests = input.datasets.map(d => d.manifest);
  if (manifests.some(m => m.dataset.datasetId !== deriveDatasetId(input.snapshotId, m.dataset.datasetKind))) return refuse('DATASET_ID_NOT_DERIVED');
  const runId = input.job.jobId;
  const runB = buildRunManifest({ runId, snapshotId: input.snapshotId, createdAtUtc: input.job.createdAtUtc, manifests });
  if (!runB.ok) return refuse('INPUT_INVALID', runB.errors);
  const run = runB.value;
  const runContentHash = contentHashOf({ runId, snapshotId: input.snapshotId, runHash: run.runHash });
  const g = guarded(deps);
  try {
    if (!(await deps.fence.check())) throw new StaleFenceSignal();
    if (await readAbandonRecord(deps.kv, runId)) return refuse('JOB_ABANDONED');
    let rec = await readJobRecord(deps.kv, runId);
    if (!rec && (await deps.kv.get(jobKey(runId))) !== undefined) return refuse('JOB_RECORD_UNREADABLE');
    if (rec) {
      if (rec.runContentHash !== runContentHash) return refuse('JOB_CONTENT_CONFLICT');
      if (rec.fenceToken > deps.fence.token) return refuse('STALE_FENCE');
      if (rec.job.state === 'COMMITTED') return replayOf(deps, rec);
    } else {
      const draft: PublicationJobRecord = { schemaVersion: 1, runId, snapshotId: input.snapshotId, runContentHash, runManifestHash: run.runHash, fenceToken: deps.fence.token, job: input.job, chain: null };
      try { await g.write(jobKey(runId), draft, true); } catch (e) {
        if (!isAlreadyExists(e)) throw e;
        rec = await readJobRecord(deps.kv, runId);   // lost a create race: the winner's record decides
        if (!rec || rec.runContentHash !== runContentHash) return refuse('JOB_CONTENT_CONFLICT');
        if (rec.fenceToken > deps.fence.token) return refuse('STALE_FENCE');
      }
      rec = rec ?? draft;
      if (rec.job.state === 'COMMITTED') return replayOf(deps, rec);
    }
    if (input.chunksAlreadyStored !== true) for (const d of input.datasets) for (const c of d.chunks) await ensureSame(deps, g, chunkKey(d.manifest.dataset.datasetId, c.ref.index), JSON.parse(c.text), 'CHUNK_CONFLICT');
    for (const d of input.datasets) await ensureSame(deps, g, manifestKey(d.manifest.dataset.datasetId), d.manifest, 'MANIFEST_CONFLICT');
    await ensureSame(deps, g, runManifestKey(runId), run, 'RUN_MANIFEST_CONFLICT');
    // re-verify what is actually stored (not what we think we wrote) before anything is registered or committed
    const stored = await readManifests(deps.kv, rec);
    if (stored.missing.length > 0) return refuse('VERIFICATION_FAILED', stored.missing.map(k => `MANIFEST_MISSING:${k}`));
    const results = input.chunksVerifiedByCaller === true && deps.verifyChunks ? await deps.verifyChunks(stored.manifests) : await verifyAll(deps.kv, stored.manifests);
    const bad = results.filter(r => r.status !== 'VERIFIED');
    if (bad.length > 0) return refuse('VERIFICATION_FAILED', bad.map(r => `${r.status}:${[...r.missing, ...r.mismatched].join(',')}`));
    const storedRun = validateRunManifest(await deps.kv.get(runManifestKey(runId)));
    if (!storedRun.ok || storedRun.value.runHash !== run.runHash) return refuse('VERIFICATION_FAILED', ['RUN_MANIFEST_NOT_STORED_AS_EXPECTED']);
    return await registerAndCommit(deps, g, rec, run, stored.manifests, results);
  } catch (e) { return translate(e); }
}

export const isAlreadyExists = (e: unknown): boolean => {
  const status = (e as { responseDetails?: { status?: number } })?.responseDetails?.status;
  return /already.?exist|key.?exist|conflict/i.test(`${(e as { code?: unknown })?.code ?? ''} ${(e as { message?: unknown })?.message ?? ''}`) || status === 409 || status === 412;
};

// ---- state inspection -----------------------------------------------------------------------------------------------------------------------------

export type PublicationPhase = 'NO_JOB' | 'ABANDONED' | 'DRAFT_INCOMPLETE' | 'DATA_COMPLETE' | 'COMMITTED';
export interface PublicationState { phase: PublicationPhase; presentable: boolean; verification: 'VERIFIED' | 'MISSING_CHUNK' | 'HASH_MISMATCH' | 'INVENTORY_INCOMPLETE' | null; record: PublicationJobRecord | null }

/** Where a run stands, from storage alone. `presentable` is true ONLY for a COMMITTED job whose marker is consistent with the stored run manifest and whose chunks still verify. */
export async function readPublicationState(runId: string, kv: KvStore, opts: { maxReadUnits?: number } = {}): Promise<PublicationState> {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw new Error('RUN_ID_INVALID');
  const rec = await readJobRecord(kv, runId);
  if (!rec) return { phase: (await readAbandonRecord(kv, runId)) ? 'ABANDONED' : 'NO_JOB', presentable: false, verification: null, record: null };
  const { manifests, missing } = await readManifests(kv, rec);
  let verification: PublicationState['verification'] = missing.length > 0 ? 'INVENTORY_INCOMPLETE' : null;
  if (missing.length === 0) {
    // A caller that can read only so many storage units in one step (a page, an export) is refused BEFORE the first piece is read, with the name below
    if (opts.maxReadUnits !== undefined) { const need = manifests.reduce((n, m) => n + m.chunks.reduce((a, c) => a + Math.max(1, Math.ceil(c.byteLength / 10_240)), 0), 0); if (need > opts.maxReadUnits) throw Object.assign(new Error('PRESENTATION_READ_TOO_LARGE'), { code: 'PRESENTATION_READ_TOO_LARGE', units: need, budget: opts.maxReadUnits }); }
    const results = await verifyAll(kv, manifests);
    verification = results.find(r => r.status !== 'VERIFIED')?.status ?? 'VERIFIED';
  }
  const run = validateRunManifest(await kv.get(runManifestKey(runId)));
  const runOk = run.ok && (rec.runManifestHash === undefined || run.value.runHash === rec.runManifestHash) && manifests.every(m => run.value.datasets.some(d => d.manifestHash === m.manifestHash));
  if (rec.job.state === 'COMMITTED') return { phase: 'COMMITTED', presentable: verification === 'VERIFIED' && runOk && !!rec.chain && rec.job.committedManifests !== null, verification, record: rec };
  return { phase: verification === 'VERIFIED' ? 'DATA_COMPLETE' : 'DRAFT_INCOMPLETE', presentable: false, verification, record: rec };
}
export const inspectPublication = readPublicationState;

// ---- recovery ------------------------------------------------------------------------------------------------------------------------------------

/**
 * Finish or abandon a job from storage alone. A DRAFT whose dataset manifests are all present and verify is completed (a missing run manifest is rebuilt from
 * them, then chain registration and the commit marker follow). Otherwise (or with forceAbandon) the job is abandoned: an ABANDONED governance record is written
 * FIRST (durable, idempotent, returned as data), then every key of the run is deleted with the job record LAST, so an interrupted sweep is resumed by the same
 * call. A COMMITTED job is never abandoned.
 */
export async function resumePublication(runId: string, deps: PublicationDeps, opts: { forceAbandon?: boolean } = {}): Promise<ResumeResult> {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) return refuse('INPUT_INVALID', ['RUN_ID_INVALID']);
  if (!deps || !validFence(deps.fence) || !deps.kv || !deps.chain || !deps.clock) return refuse('INPUT_INVALID', ['DEPS_INVALID']);
  const g = guarded(deps);
  try {
    if (!(await deps.fence.check())) throw new StaleFenceSignal();
    const raw = await deps.kv.get(jobKey(runId));
    const rec = parseJobRecord(raw, runId);
    const abandoned = await readAbandonRecord(deps.kv, runId);
    if (raw !== undefined && !rec) return refuse('JOB_RECORD_UNREADABLE');
    if (!rec) return abandoned ? { status: 'ALREADY_ABANDONED', record: abandoned, sweptKeys: 0, chainRegistration: null, audit: [] } : { status: 'NOT_FOUND' };
    if (rec.fenceToken > deps.fence.token) return refuse('STALE_FENCE');
    if (rec.job.state === 'COMMITTED') return opts.forceAbandon ? refuse('JOB_ALREADY_COMMITTED') : replayOf(deps, rec);
    if (!abandoned && !opts.forceAbandon) {
      const done = await tryFinish(deps, g, rec);
      if (done) return done;
    }
    return await abandonAndSweep(deps, g, rec, abandoned, opts.forceAbandon ? 'ABANDONED_BY_REQUEST' : 'DATA_INCOMPLETE');
  } catch (e) { return translate(e); }
}

async function tryFinish(deps: PublicationDeps, g: ReturnType<typeof guarded>, rec: PublicationJobRecord): Promise<PublicationResult | null> {
  const { manifests, missing } = await readManifests(deps.kv, rec);
  if (missing.length > 0) return null;
  const results = await verifyAll(deps.kv, manifests);
  if (results.some(r => r.status !== 'VERIFIED')) return null;
  const built = buildRunManifest({ runId: rec.runId, snapshotId: rec.snapshotId, createdAtUtc: rec.job.createdAtUtc, manifests });
  if (!built.ok || (rec.runManifestHash !== undefined && built.value.runHash !== rec.runManifestHash)) return null;
  await ensureSame(deps, g, runManifestKey(rec.runId), built.value, 'RUN_MANIFEST_CONFLICT');
  return registerAndCommit(deps, g, rec, built.value, manifests, results);
}

async function abandonAndSweep(deps: PublicationDeps, g: ReturnType<typeof guarded>, rec: PublicationJobRecord, existing: GovernanceRecord | null, reason: string): Promise<ResumeResult> {
  let reg: ChainRegistration | null = rec.chain;
  if (!reg && rec.runManifestHash) reg = await deps.chain.lookup(chainRequest(rec.runId, rec.runManifestHash));
  let record = existing;
  if (!record) {
    const created = createGovernanceRecord({
      kind: 'SCHEDULE_RUN', idempotencyKey: deriveIdempotencyKey('SCHEDULE_RUN', ['abandon', rec.runId]), createdAtUtc: iso(deps.clock.nowMs()), actor: deps.actor ?? NO_ACTOR,
      payload: { event: 'PUBLICATION_ABANDONED', runId: rec.runId, reason, chainRegistration: reg ? { chainIndex: reg.chainIndex, chainHash: reg.chainHash, snapshotHash: reg.snapshotHash } : null },
    });
    if (!created.ok) throw new Refusal('COMMIT_REFUSED', created.errors);
    await g.write(abandonRecordKey(rec.runId), created.value);
    record = created.value;
  }
  const keep = abandonRecordKey(rec.runId);
  const enumeration = await enumerateRunKeys(rec.runId, deps.kv);
  let swept = 0;
  for (const k of enumeration.keys.map(x => x.key).filter(x => x !== keep)) { await g.remove(k); swept++; }
  const left = (await enumerateRunKeys(rec.runId, deps.kv)).keys.map(x => x.key).filter(x => x !== keep);
  if (left.length > 0 || enumeration.scanTruncated) throw new Refusal('SWEEP_INCOMPLETE', left.slice(0, 20));
  return { status: 'ABANDONED', record, sweptKeys: swept, chainRegistration: reg, audit: [auditEvent(deps, 'EVIDENCE_PUBLICATION_ABANDONED', 'ALLOWED', rec.runId, rec.runManifestHash ?? null, reason)] };
}

// ---- orphans and chain reconciliation -------------------------------------------------------------------------------------------------------------

export { analyzePublicationOrphans } from './publicationOrphans';

export type ChainEntryState = 'CONSISTENT' | 'REGISTERED_PENDING_COMMIT' | 'ABANDONED_AFTER_REGISTRATION' | 'ORPHAN_CHAIN_ENTRY' | 'CHAIN_MISMATCH' | 'NOT_A_RUN_REGISTRATION';
export interface ChainEntryReport { chainIndex: number; runId: string | null; state: ChainEntryState; action: 'NONE' | 'RESUME_PUBLICATION' | 'WRITE_ABANDONMENT_RECORD' | 'INVESTIGATE' }

/** Names the state of every registered chain entry against the stored jobs and abandonment records. Nothing is left unexplained: `undetected` lists malformed listings only. */
export async function reconcileChainRegistrations(kv: KvStore, chain: ChainPort): Promise<{ entries: ChainEntryReport[]; undetected: unknown[] }> {
  const entries: ChainEntryReport[] = []; const undetected: unknown[] = [];
  for (const reg of await chain.listRegistrations()) {
    if (!reg || !Number.isInteger(reg.chainIndex) || typeof reg.snapshotKey !== 'string' || typeof reg.snapshotHash !== 'string') { undetected.push(reg); continue; }
    if (!reg.snapshotKey.startsWith(KEY_FAMILIES.RUN_MANIFEST.prefix)) { entries.push({ chainIndex: reg.chainIndex, runId: null, state: 'NOT_A_RUN_REGISTRATION', action: 'NONE' }); continue; }
    const runId = reg.snapshotKey.slice(KEY_FAMILIES.RUN_MANIFEST.prefix.length);
    const rec = RUN_ID.test(runId) ? await readJobRecord(kv, runId) : null;
    const abandon = RUN_ID.test(runId) ? await readAbandonRecord(kv, runId) : null;
    let state: ChainEntryState; let action: ChainEntryReport['action'];
    if (rec && rec.job.state === 'COMMITTED') { state = rec.chain && rec.chain.snapshotHash === reg.snapshotHash ? 'CONSISTENT' : 'CHAIN_MISMATCH'; action = state === 'CONSISTENT' ? 'NONE' : 'INVESTIGATE'; }
    else if (rec) { state = 'REGISTERED_PENDING_COMMIT'; action = 'RESUME_PUBLICATION'; }
    else if (abandon && (abandon.payload as { chainRegistration?: { snapshotHash?: string } | null }).chainRegistration?.snapshotHash === reg.snapshotHash) { state = 'ABANDONED_AFTER_REGISTRATION'; action = 'NONE'; }
    else { state = 'ORPHAN_CHAIN_ENTRY'; action = 'WRITE_ABANDONMENT_RECORD'; }
    entries.push({ chainIndex: reg.chainIndex, runId, state, action });
  }
  return { entries, undetected };
}
