/**
 * Persistent checkpoint contract of a collection job (SCALE 1.3): per-dataset cursor, chunk progress, counters, written at the end of EVERY batch inside the
 * same conditional write as the job state. Resume reads it back; nothing about a run lives only in memory.
 *
 *  - The checkpoint carries its own sha256 (`checkpointHash`): a flipped field, a truncated record or a hand-edited cursor is detected on resume and the
 *    affected work is restarted from the last VERIFIED point, never trusted.
 *  - `checkProgression(prev, next)` is the monotonicity rule: a cursor never moves backwards, chunk and record counts never decrease, a SEALED dataset never
 *    changes, the batch index grows by exactly one. A structurally valid but regressed checkpoint (a replayed old write) is refused.
 *  - A listing whose cursor is re-validated on resume and found changed is recorded as `anomaly` and the dataset becomes UNKNOWN; it is never merged silently.
 * Personal data: counts, opaque cursors and hashes only.
 */
import { HEX64, canonicalJson, byteLength, cloneJson, compileStrict, contentHashOf, deepFreeze, fail, isJsonSafe, type Validation } from '../canonical';
import { COVERAGE_DATASETS, isCoverageState, type CoverageState } from '../../../resolvers/coverage';

export const CHECKPOINT_SCHEMA_VERSION = 1 as const;
/** Auxiliary step (global-admin group detection) is not a coverage dataset but is checkpointed like one. */
export const PROGRESS_KEYS = [...COVERAGE_DATASETS, 'globalAdminGroups'] as const;
export type ProgressKey = typeof PROGRESS_KEYS[number];
export const isProgressKey = (k: unknown): k is ProgressKey => (PROGRESS_KEYS as readonly string[]).includes(k as string);

export type DatasetStatus = 'PENDING' | 'IN_PROGRESS' | 'SEALED' | 'FAILED' | 'NOT_ATTEMPTED';
export const DATASET_STATUSES: readonly DatasetStatus[] = ['PENDING', 'IN_PROGRESS', 'SEALED', 'FAILED', 'NOT_ATTEMPTED'];
export type ProgressCursor = { readonly kind: 'OFFSET'; readonly startAt: number } | { readonly kind: 'AFTER_ID'; readonly after: string };

import { COLLECTION_POLICY } from './policy';
export interface DatasetProgress {
  readonly status: DatasetStatus;
  readonly cursor: ProgressCursor | null;
  readonly chunksWritten: number;
  readonly recordsCollected: number;
  readonly lastChunkSha256: string | null;
  /** Anomaly detected while listing (repeated page, empty page before the end, changed listing after resume). Makes the dataset UNKNOWN. */
  readonly anomaly: string | null;
  readonly failureCode: string | null;
  readonly sealedManifestHash: string | null;
  readonly coverageState: CoverageState | null;
  readonly coverageReason: string | null;
  /** Concatenated 8-hex sha of each chunk written so far, in index order ('00000000' = a legacy chunk under the index key). Absent on checkpoints written before content addressing. */
  readonly chunkShas?: string;
  /** One base-36 digit per chunk written (units of 10 KB of its size, 1..24), parallel to chunkShas. Absent on older checkpoints: a piece of unknown size counts as the maximum. */
  readonly chunkUnits?: string;
  /** Keyed HMAC of the LAST record identity read so far (accounts): the overlap read compares the first record of the next page against it. No account id is stored. */
  readonly boundaryFp?: string;
  /** How many times the listing was restarted from the beginning after the overlap read found it had moved (bounded; see MAX_LISTING_RESTARTS). Absent = 0. */
  readonly listingRestarts?: number;
  /** Clock time (ms) of the FIRST accepted read of the current pass of this dataset (a restart clears it). The result's first read time is the earliest of these; the manifest's own time is the SEAL time. */
  readonly firstReadAtMs?: number;
}
export interface CheckpointCounters { readonly jiraCalls: number; readonly pointsEstimated: number; readonly retries: number; readonly http429: number; readonly batches: number }
export interface Checkpoint {
  readonly schemaVersion: typeof CHECKPOINT_SCHEMA_VERSION;
  readonly jobId: string;
  readonly planHash: string;
  readonly batchIndex: number;
  readonly datasets: { readonly [k: string]: DatasetProgress };
  readonly counters: CheckpointCounters;
  /** sha256 of the open chunk buffer stored under its own key; null when the buffer is empty. */
  readonly bufferHash: string | null;
  readonly checkpointHash: string;
}

const CURSOR = { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['kind', 'startAt'], properties: { kind: { const: 'OFFSET' }, startAt: { type: 'integer', minimum: 0, maximum: 1_000_000_000 } } }, { type: 'object', additionalProperties: false, required: ['kind', 'after'], properties: { kind: { const: 'AFTER_ID' }, after: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9._:-]+$' } } }] };
const CODE = { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[A-Z0-9_:]{1,100}$' }] };
/** G1: `lastChunkSha256` of the accounts dataset holds either a LEGACY unkeyed 64-hex digest (written before G1; never written by new code) or a KEYED page fingerprint `fp1.<keyGeneration>.<keyCheck16>.<hmac64>`. */
export const KEYED_FP = /^fp1\.([0-9]{1,2})\.([0-9a-f]{16})\.([0-9a-f]{64})$/;
const FP_OR_NULL = { anyOf: [{ type: 'null' }, { type: 'string', pattern: `${HEX64.source}|${KEYED_FP.source}` }] };
const HASH_OR_NULL = { anyOf: [{ type: 'null' }, { type: 'string', pattern: HEX64.source }] };
const progressSchema = {
  type: 'object', additionalProperties: false,
  required: ['status', 'cursor', 'chunksWritten', 'recordsCollected', 'lastChunkSha256', 'anomaly', 'failureCode', 'sealedManifestHash', 'coverageState', 'coverageReason'],
  properties: {
    status: { enum: [...DATASET_STATUSES] }, cursor: CURSOR,
    chunksWritten: { type: 'integer', minimum: 0, maximum: 1_000_000 }, recordsCollected: { type: 'integer', minimum: 0, maximum: 1_000_000_000 },
    lastChunkSha256: FP_OR_NULL, anomaly: CODE, failureCode: CODE, sealedManifestHash: HASH_OR_NULL,
    coverageState: { anyOf: [{ type: 'null' }, { enum: ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'] }] }, coverageReason: CODE,
    chunkShas: { type: 'string', pattern: '^([0-9a-f]{8})*$', maxLength: 16_000 },
    chunkUnits: { type: 'string', pattern: '^[1-9a-o]*$', maxLength: 2_000 },
    boundaryFp: { type: 'string', pattern: '^[0-9a-f]{64}$' },
    listingRestarts: { type: 'integer', minimum: 0, maximum: 10 },
    firstReadAtMs: { type: 'integer', minimum: 0, maximum: 9_007_199_254_740_991 },
  },
};
const schema = {
  type: 'object', additionalProperties: false,
  required: ['schemaVersion', 'jobId', 'planHash', 'batchIndex', 'datasets', 'counters', 'bufferHash', 'checkpointHash'],
  properties: {
    schemaVersion: { const: CHECKPOINT_SCHEMA_VERSION },
    jobId: { type: 'string', pattern: '^[A-Za-z0-9._-]{8,64}$' }, planHash: { type: 'string', pattern: HEX64.source },
    batchIndex: { type: 'integer', minimum: 0, maximum: 10_000_000 },
    datasets: { type: 'object', additionalProperties: false, properties: Object.fromEntries(PROGRESS_KEYS.map(k => [k, progressSchema])) },
    counters: { type: 'object', additionalProperties: false, required: ['jiraCalls', 'pointsEstimated', 'retries', 'http429', 'batches'], properties: Object.fromEntries(['jiraCalls', 'pointsEstimated', 'retries', 'http429', 'batches'].map(k => [k, { type: 'integer', minimum: 0 }])) },
    bufferHash: HASH_OR_NULL, checkpointHash: { type: 'string', pattern: HEX64.source },
  },
};
const checkSchema = compileStrict(schema);

const body = (c: Omit<Checkpoint, 'checkpointHash'>) => ({ schemaVersion: c.schemaVersion, jobId: c.jobId, planHash: c.planHash, batchIndex: c.batchIndex, datasets: c.datasets, counters: c.counters, bufferHash: c.bufferHash });
export const checkpointHashOf = (c: Omit<Checkpoint, 'checkpointHash'>): string => contentHashOf(body(c));

export const emptyProgress = (status: DatasetStatus = 'PENDING'): DatasetProgress => Object.freeze({
  status, cursor: null, chunksWritten: 0, recordsCollected: 0, lastChunkSha256: null, anomaly: null, failureCode: null, sealedManifestHash: null, coverageState: null, coverageReason: null,
});
export const ZERO_COUNTERS: CheckpointCounters = Object.freeze({ jiraCalls: 0, pointsEstimated: 0, retries: 0, http429: 0, batches: 0 });

/** Seal a checkpoint: computes the hash and validates exactly as a stored one would be. */
export function buildCheckpoint(i: Omit<Checkpoint, 'checkpointHash' | 'schemaVersion'>): Validation<Checkpoint> {
  if (!i || typeof i !== 'object' || !isJsonSafe(i)) return fail('CHECKPOINT_INPUT_NOT_JSON_SAFE');
  const base = { schemaVersion: CHECKPOINT_SCHEMA_VERSION, jobId: i.jobId, planHash: i.planHash, batchIndex: i.batchIndex, datasets: cloneJson(i.datasets), counters: cloneJson(i.counters), bufferHash: i.bufferHash };
  return validateCheckpoint({ ...base, checkpointHash: checkpointHashOf(base as Omit<Checkpoint, 'checkpointHash'>) });
}

/** The first checkpoint of a job: every planned dataset PENDING, every unplanned one absent. `notAttempted` datasets are recorded as such with their reason. */
export function initialCheckpoint(jobId: string, planHash: string, plan: { collect: readonly ProgressKey[]; notAttempted: ReadonlyArray<{ kind: ProgressKey; reason: string }> }): Validation<Checkpoint> {
  const datasets: Record<string, DatasetProgress> = {};
  for (const k of plan.collect) datasets[k] = emptyProgress('PENDING');
  for (const n of plan.notAttempted) datasets[n.kind] = { ...emptyProgress('NOT_ATTEMPTED'), failureCode: n.reason };
  return buildCheckpoint({ jobId, planHash, batchIndex: 0, datasets, counters: ZERO_COUNTERS, bufferHash: null });
}

/** Strict validation: shape, consistency per status, and the hash. Fail closed on anything else; the rejected value is never echoed. */
export function validateCheckpoint(input: unknown): Validation<Checkpoint> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('CHECKPOINT_INVALID_SHAPE');
  const errors = checkSchema(input);
  if (errors.length > 0) return fail(...errors);
  const c = cloneJson(input) as Checkpoint;
  const bad: string[] = [];
  for (const [k, p] of Object.entries(c.datasets)) {
    if (p.coverageState !== null && !isCoverageState(p.coverageState)) bad.push(`COVERAGE_STATE_INVALID:${k}`);
    if (p.status === 'SEALED' && (p.sealedManifestHash === null || p.coverageState === null)) bad.push(`SEALED_WITHOUT_MANIFEST_OR_COVERAGE:${k}`);
    if (p.status !== 'SEALED' && p.sealedManifestHash !== null) bad.push(`MANIFEST_ON_UNSEALED_DATASET:${k}`);
    if (p.status === 'SEALED' && p.anomaly !== null && p.coverageState === 'COMPLETE') bad.push(`COMPLETE_WITH_ANOMALY:${k}`);
    if (p.status === 'FAILED' && p.failureCode === null) bad.push(`FAILED_WITHOUT_CODE:${k}`);
    if (p.chunkShas !== undefined && p.chunkShas.length !== p.chunksWritten * 8) bad.push(`CHUNK_SHAS_LENGTH_MISMATCH:${k}`);
    if (p.chunkUnits !== undefined && p.chunkUnits.length !== p.chunksWritten) bad.push(`CHUNK_UNITS_LENGTH_MISMATCH:${k}`);
    if (p.status === 'PENDING' && (p.chunksWritten !== 0 || p.recordsCollected !== 0 || p.cursor !== null)) bad.push(`PENDING_WITH_PROGRESS:${k}`);
  }
  if (c.counters.batches > c.batchIndex) bad.push('BATCH_COUNTER_AHEAD_OF_INDEX');
  if (bad.length > 0) return fail(...bad);
  if (c.checkpointHash !== checkpointHashOf(c)) return fail('CHECKPOINT_HASH_MISMATCH');
  if (byteLength(canonicalJson(c)) > 12 * 1024) return fail('CHECKPOINT_TOO_LARGE');
  return { ok: true, value: deepFreeze(c) };
}

/**
 * THE NAMED RESTART STEP (). A listing that moved under the read is read again from the beginning. This is the ONLY way a dataset's chunk count, record count or cursor may go back, and only when
 * ALL hold: the dataset is unsealed (PENDING or IN_PROGRESS before, IN_PROGRESS after), its `listingRestarts` rises by exactly one and stays within the maximum, and everything the first pass produced is reset
 * (cursor 0, no chunks, no records, no fingerprint, no anomaly, no boundary, no manifest, no failure). Every other dataset must be byte-for-byte unchanged (checked by the caller).
 */
export function isListingRestartStep(a: DatasetProgress, b: DatasetProgress): boolean {
  const ra = a.listingRestarts ?? 0, rb = b.listingRestarts ?? 0;
  return (a.status === 'IN_PROGRESS' || a.status === 'PENDING') && b.status === 'IN_PROGRESS' && rb === ra + 1 && rb <= COLLECTION_POLICY.listingRestartsMax
    && b.cursor !== null && b.cursor.kind === 'OFFSET' && b.cursor.startAt === 0 && b.chunksWritten === 0 && b.recordsCollected === 0 && b.lastChunkSha256 === null && b.anomaly === null
    && b.boundaryFp === undefined && b.firstReadAtMs === undefined && b.sealedManifestHash === null && b.failureCode === null && b.coverageState === null && (b.chunkShas === undefined || b.chunkShas === '') && (b.chunkUnits === undefined || b.chunkUnits === '');
}

const cursorKey = (c: ProgressCursor | null): number => (c === null ? -1 : c.kind === 'OFFSET' ? c.startAt : Number.NaN);

/** Monotonicity between two VALID checkpoints of the same job and plan. Returns problem codes (empty = acceptable progression). */
export function checkProgression(prev: Checkpoint | null, next: Checkpoint): string[] {
  const problems: string[] = [];
  if (prev === null) { if (next.batchIndex !== 0 && next.batchIndex !== 1) problems.push('FIRST_CHECKPOINT_BATCH_INDEX_INVALID'); return problems; }
  if (prev.jobId !== next.jobId) problems.push('JOB_ID_CHANGED');
  if (prev.planHash !== next.planHash) problems.push('PLAN_CHANGED');
  if (next.batchIndex !== prev.batchIndex + 1) problems.push('BATCH_INDEX_NOT_ADJACENT');
  const restarted = Object.keys(prev.datasets).filter((k) => next.datasets[k] && JSON.stringify(prev.datasets[k]) !== JSON.stringify(next.datasets[k]) && isListingRestartStep(prev.datasets[k], next.datasets[k]) && (prev.datasets[k].chunksWritten > 0 || prev.datasets[k].recordsCollected > 0 || (prev.datasets[k].cursor !== null && cursorKey(prev.datasets[k].cursor) > 0)));
  if (restarted.length > 1) problems.push('RESTART_OF_MORE_THAN_ONE_DATASET');
  if (restarted.length === 1) for (const k of Object.keys(prev.datasets)) if (k !== restarted[0] && next.datasets[k] && JSON.stringify(prev.datasets[k]) !== JSON.stringify(next.datasets[k])) problems.push(`RESTART_WITH_OTHER_CHANGE:${k}`);
  for (const k of Object.keys(prev.datasets)) {
    const a = prev.datasets[k], b = next.datasets[k];
    if (!b) { problems.push(`DATASET_DISAPPEARED:${k}`); continue; }
    if ((b.listingRestarts ?? 0) < (a.listingRestarts ?? 0)) problems.push(`LISTING_RESTARTS_DECREASED:${k}`);
    if ((b.listingRestarts ?? 0) > (a.listingRestarts ?? 0) && !isListingRestartStep(a, b)) problems.push(`LISTING_RESTART_INVALID_STEP:${k}`);
    if (restarted.length === 1 && restarted[0] === k) continue;   // the named restart step: the regressions below are the restart itself
    if (a.status === 'SEALED' && JSON.stringify(a) !== JSON.stringify(b)) problems.push(`SEALED_DATASET_CHANGED:${k}`);
    if (a.status === 'FAILED' && b.status !== 'FAILED') problems.push(`FAILED_DATASET_REVIVED:${k}`);
    if (a.status === 'NOT_ATTEMPTED' && b.status !== 'NOT_ATTEMPTED') problems.push(`NOT_ATTEMPTED_CHANGED:${k}`);
    if (b.chunksWritten < a.chunksWritten) problems.push(`CHUNKS_WRITTEN_REGRESSED:${k}`);
    if (b.recordsCollected < a.recordsCollected) problems.push(`RECORDS_REGRESSED:${k}`);
    const ca = cursorKey(a.cursor), cb = cursorKey(b.cursor);
    if (a.cursor && b.cursor && a.cursor.kind !== b.cursor.kind) problems.push(`CURSOR_KIND_CHANGED:${k}`);
    else if (Number.isFinite(ca) && Number.isFinite(cb) && cb < ca) problems.push(`CURSOR_REGRESSED:${k}`);
    if (a.cursor !== null && b.cursor === null && b.status === 'IN_PROGRESS') problems.push(`CURSOR_LOST:${k}`);
    if (a.anomaly !== null && b.anomaly === null && b.status !== 'PENDING') problems.push(`ANOMALY_CLEARED:${k}`);
  }
  for (const k of Object.keys(next.datasets)) if (!prev.datasets[k]) problems.push(`DATASET_APPEARED:${k}`);
  for (const k of ['jiraCalls', 'pointsEstimated', 'retries', 'http429', 'batches'] as const) if (next.counters[k] < prev.counters[k]) problems.push(`COUNTER_REGRESSED:${k}`);
  return [...new Set(problems)].sort();
}

/** Closes every dataset that is not final as FAILED with the given code (never SEALED, never COMPLETE), so a run holding only sealed datasets can be committed as PARTIAL. Pure. */
export function closeUnfinished(c: Checkpoint, code: string): Validation<Checkpoint> {
  const datasets: { [k: string]: DatasetProgress } = {};
  for (const [k, p] of Object.entries(c.datasets)) datasets[k] = p.status === 'PENDING' || p.status === 'IN_PROGRESS' ? { ...p, status: 'FAILED', failureCode: code, coverageState: null, coverageReason: null } : p;
  return buildCheckpoint({ jobId: c.jobId, planHash: c.planHash, batchIndex: c.batchIndex + 1, datasets, counters: c.counters, bufferHash: null });
}
/** Datasets that are SEALED (durable) in a checkpoint. */
export const sealedKeys = (c: Checkpoint | null): ProgressKey[] => (c ? (Object.keys(c.datasets) as ProgressKey[]).filter(k => c.datasets[k].status === 'SEALED').sort() : []);
/** True when every dataset is in a final status (SEALED, FAILED or NOT_ATTEMPTED): nothing is left to collect. */
export const checkpointFinished = (c: Checkpoint): boolean => Object.values(c.datasets).every(p => p.status === 'SEALED' || p.status === 'FAILED' || p.status === 'NOT_ATTEMPTED');
/** The next dataset to work on, in plan order; null when finished. */
export const nextPendingKey = (c: Checkpoint, order: readonly ProgressKey[]): ProgressKey | null => order.find(k => c.datasets[k] && (c.datasets[k].status === 'PENDING' || c.datasets[k].status === 'IN_PROGRESS')) ?? null;

/** Order in which datasets are collected (SCALE 1.3: accounts, projects, permission schemes, project scheme mapping, project roles, global-admin detection). */
export const COLLECTION_ORDER: readonly ProgressKey[] = ['accounts', 'projects', 'permissionSchemes', 'projectSchemeMapping', 'projectRoles', 'globalAdminGroups'];
