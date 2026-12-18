/**
 * Shared deterministic fixtures for the Lane 2 tests (.mts: never collected as a test file; imported explicitly).
 * No Date.now, no Math.random: every time and every id is a constant or derived.
 */
import { createJobRecord, type JobRecord, type JobTrigger } from '../../../../../src/domain/enterprise/collection/jobModel';
import { buildCheckpoint, initialCheckpoint, emptyProgress, ZERO_COUNTERS, type Checkpoint, type ProgressKey } from '../../../../../src/domain/enterprise/collection/checkpoint';
import { transitionJob, type HolderRef, type JobCommand } from '../../../../../src/domain/enterprise/collection/jobStateMachine';

export const T0 = Date.UTC(2026, 11, 5, 10, 0, 0);
export const SLOT = 'inst-slot-A';
export const MANUAL_ID = 'req-0000001';
export const DATASETS: ProgressKey[] = ['accounts', 'projects', 'permissionSchemes'];

export function newJob(over: { trigger?: JobTrigger; datasets?: ProgressKey[]; notAttempted?: Array<{ kind: ProgressKey; reason: string }>; nowMs?: number; collectionKind?: 'SHALLOW' | 'FULL'; startAfterMs?: number } = {}): JobRecord {
  const datasets = over.datasets ?? DATASETS;
  const notAttempted = over.notAttempted ?? [];
  const r = createJobRecord({
    tenantSlot: SLOT, trigger: over.trigger ?? { kind: 'MANUAL', clientRequestId: MANUAL_ID }, collectionKind: over.collectionKind ?? 'FULL', nowMs: over.nowMs ?? T0,
    plan: { datasets, notAttempted }, checkpoint: (jobId, planHash) => initialCheckpoint(jobId, planHash, { collect: datasets, notAttempted }), startAfterMs: over.startAfterMs,
  });
  if (!r.ok) throw new Error(`fixture job invalid: ${(r.errors ?? []).join(',')}`);
  return r.value;
}

export function apply(job: JobRecord, cmd: JobCommand): JobRecord {
  const r = transitionJob(job, cmd);
  if (r.status !== 'APPLIED') throw new Error(`transition not applied: ${r.status} ${r.status === 'REFUSED' ? r.code : ''} (${cmd.type})`);
  return r.job;
}

export const acquire = (job: JobRecord, nowMs: number, holderId = 'holder-1'): { job: JobRecord; holder: HolderRef } => {
  const j = apply(job, { type: 'ACQUIRE', holderId, nowMs, expectedSeq: job.seq });
  return { job: j, holder: { holderId, generation: (j.lease as { generation: number }).generation } };
};

/** Next checkpoint after one batch: dataset `key` advanced by `n` records, optionally sealed. */
export function advance(cp: Checkpoint, key: ProgressKey, n: number, opts: { seal?: { state: 'COMPLETE' | 'PARTIAL' | 'UNKNOWN' | 'FAILED'; manifest?: string } } = {}): Checkpoint {
  const cur = cp.datasets[key] ?? emptyProgress('PENDING');
  const startAt = (cur.cursor && cur.cursor.kind === 'OFFSET' ? cur.cursor.startAt : 0) + n;
  const progress = opts.seal
    ? { ...cur, status: 'SEALED' as const, cursor: { kind: 'OFFSET' as const, startAt }, chunksWritten: cur.chunksWritten + 1, recordsCollected: cur.recordsCollected + n, lastChunkSha256: 'a'.repeat(64), sealedManifestHash: (opts.seal.manifest ?? 'b'.repeat(64)), coverageState: opts.seal.state, coverageReason: opts.seal.state === 'COMPLETE' ? null : 'X_REASON' }
    : { ...cur, status: 'IN_PROGRESS' as const, cursor: { kind: 'OFFSET' as const, startAt }, chunksWritten: cur.chunksWritten + 1, recordsCollected: cur.recordsCollected + n, lastChunkSha256: 'a'.repeat(64) };
  const r = buildCheckpoint({ jobId: cp.jobId, planHash: cp.planHash, batchIndex: cp.batchIndex + 1, datasets: { ...cp.datasets, [key]: progress }, counters: { ...cp.counters, batches: cp.counters.batches + 1, jiraCalls: cp.counters.jiraCalls + 1 }, bufferHash: null });
  if (!r.ok) throw new Error(`fixture checkpoint invalid: ${(r.errors ?? []).join(',')}`);
  return r.value;
}
export { ZERO_COUNTERS };
