/**
 * Sharded immutable evidence contracts (pure TypeScript, no I/O).
 *
 *  DatasetIdentity   stable dataset id (derived from snapshot id + kind), dataset kind (the coverage datasets), schemaVersion.
 *  ChunkRef          { index, byteLength, sha256, count } of one stored chunk text.
 *  ChunkManifest     full ordered chunk inventory, per-chunk hashes, dataset hash over the ORDERED chunk hashes, per-dataset coverage metadata
 *                    (coverage.ts vocabulary), collection context, job id, own hash. Immutable.
 *  verifyManifest    manifest + injected chunk reader -> VERIFIED | MISSING_CHUNK | HASH_MISMATCH | INVENTORY_INCOMPLETE (with details).
 *  Job state machine DRAFT -> COMMITTED | ABANDONED as pure functions. COMMITTED requires, for EVERY expected dataset, exactly one manifest of this job whose
 *                    verification result is VERIFIED for that very manifest hash. A DRAFT or ABANDONED job is never presentable as committed evidence.
 *  Write order       job draft, then ALL chunks, then the dataset manifests. A manifest is written only after its chunks and is the commit of its dataset;
 *                    the final manifest is the last write of the job. COMMITTED is derived from what is stored (effectiveJobState); it is not a later write, so
 *                    a kill at any point leaves either nothing declared (everything written is a recoverable leftover: orphanAnalysis.ts) or a complete job.
 *  LEGACY_SINGLE_VALUE  descriptor for pre-sharding single-value snapshots: the stored value and the recorded hashes are carried verbatim, never rewritten.
 * Chunk size is measured on the SERIALIZED envelope (UTF-8 bytes of canonical JSON), so JSON escape expansion cannot push a value over the KVS limit.
 */
import {
  HEX64, UTC_ISO_PATTERN, byteLength, canonicalJson, cloneJson, compileStrict, contentHashOf, deepFreeze, fail, isJsonSafe, parseUtcIso, sha256Hex, type JsonValue, type Validation,
} from './canonical';
import { COVERAGE_DATASETS, LEGACY_STATEMENT, isCoverageState, type CoverageState } from '../../resolvers/coverage';
import { COLLECTION_CONTEXTS, type CollectionContext, type DatasetName } from './evidenceRef';
import { attestationSchema, type AttestationV2 } from './collection/attestationV2';
import { getChunkValue } from './chunkAddress';
import { KVS_VALUE_BUDGET_BYTES, chunkKey, jobKey, manifestKey } from './storageKeys';

export const CHUNK_SCHEMA_VERSION = 1 as const;
export const MANIFEST_SCHEMA_VERSION = 1 as const;
/** Verifier-first: readers and the offline verifier accept @2 (a manifest that additionally carries an attestation, see collection/attestationV2.ts). No writer produces it in production. */
export const MANIFEST_SCHEMA_VERSION_2 = 2 as const;
/** Maximum SERIALIZED size of one chunk value (envelope included): 192 KiB, leaving 48 KiB under the 240 KiB value budget for storage-layer overhead. */
export const CHUNK_BYTE_BUDGET = 192 * 1024;
export const CHUNK_ENVELOPE_RESERVE_BYTES = 16 * 1024;
export const MAX_CHUNKS_PER_DATASET = 1000;

export type DatasetKind = DatasetName;
export interface DatasetIdentity { readonly datasetId: string; readonly datasetKind: DatasetKind; readonly schemaVersion: string }
export interface ChunkRef { readonly index: number; readonly byteLength: number; readonly sha256: string; readonly count: number }
export interface DatasetCoverageMeta { readonly state: CoverageState; readonly reason: string | null; readonly basis: string }
export interface ChunkManifest {
  readonly schemaVersion: typeof MANIFEST_SCHEMA_VERSION | typeof MANIFEST_SCHEMA_VERSION_2;
  readonly dataset: DatasetIdentity;
  readonly jobId: string;
  readonly collectionContext: CollectionContext;
  readonly coverage: DatasetCoverageMeta;
  readonly createdAtUtc: string;
  readonly chunkCount: number;
  readonly totalCount: number;
  readonly totalBytes: number;
  readonly chunks: readonly ChunkRef[];
  readonly datasetHash: string;
  /** Present exactly when schemaVersion is 2 (covered by manifestHash). */
  readonly attestation?: AttestationV2;
  readonly manifestHash: string;
}

const isKind = (k: unknown): k is DatasetKind => (COVERAGE_DATASETS as readonly string[]).includes(k as string);

/** Stable and deterministic: ds_<32 hex of sha256(snapshotId \n kind)>. */
export function deriveDatasetId(snapshotId: string, kind: DatasetKind): string {
  if (typeof snapshotId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(snapshotId) || !isKind(kind)) throw new Error('DATASET_ID_INPUT_INVALID');
  return `ds_${sha256Hex(`${snapshotId}\n${kind}`).slice(0, 32)}`;
}

// ---- chunks --------------------------------------------------------------------------------------------------------------------------------------

export interface BuiltChunk { ref: ChunkRef; text: string }

/**
 * Pack items, in order, into chunks whose serialized envelope { schemaVersion, datasetId, index, items } is at most CHUNK_BYTE_BUDGET bytes. Deterministic.
 * An item that cannot fit alone is refused (never split or truncated).
 */
export function buildChunks(identity: DatasetIdentity, items: readonly unknown[]): { ok: true; chunks: BuiltChunk[]; errors?: undefined } | { ok: false; errors: string[]; chunks?: undefined } {
  if (!identity || !/^ds_[0-9a-f]{32}$/.test(identity.datasetId) || !isKind(identity.datasetKind)) return fail('DATASET_IDENTITY_INVALID');
  return packChunks(identity.datasetId, items);
}

/** `startIndex` lets a dataset be packed in several invocations (R68 resumable inventory): the chunk indexes continue where the previous batch ended. The kind-agnostic packer behind `buildChunks` (R68: the configuration inventory packs its own datasets with the SAME chunk format, budget and hashing, outside any run). */
export function packChunks(datasetIdIn: string, items: readonly unknown[], startIndex = 0, budgetBytes: number = CHUNK_BYTE_BUDGET): { ok: true; chunks: BuiltChunk[]; errors?: undefined } | { ok: false; errors: string[]; chunks?: undefined } {
  const identity = { datasetId: datasetIdIn };
  if (!/^ds_[0-9a-f]{32}$/.test(identity.datasetId)) return fail('DATASET_IDENTITY_INVALID');
  if (!Array.isArray(items) || !isJsonSafe(items)) return fail('ITEMS_NOT_JSON_SAFE_ARRAY');
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 1024 || budgetBytes > CHUNK_BYTE_BUDGET) return fail('CHUNK_BUDGET_INVALID');   // a caller may only TIGHTEN the budget (R77 snapshot payloads: a text stored as a string value is escaped, so its stored size can be up to twice its text size)
  const overhead = byteLength(canonicalJson({ datasetId: identity.datasetId, index: 9_999_999_999, items: [], schemaVersion: CHUNK_SCHEMA_VERSION }));
  const out: BuiltChunk[] = []; let cur: unknown[] = []; let curBytes = overhead;
  const flush = () => {
    if (cur.length === 0) return;
    const index = startIndex + out.length;
    const text = canonicalJson({ datasetId: identity.datasetId, index, items: cur, schemaVersion: CHUNK_SCHEMA_VERSION });
    out.push({ ref: { index, byteLength: byteLength(text), sha256: sha256Hex(text), count: cur.length }, text });
    cur = []; curBytes = overhead;
  };
  for (let i = 0; i < items.length; i++) {
    const size = byteLength(canonicalJson(items[i])) + 1;
    if (overhead + size > budgetBytes) return fail(`ITEM_EXCEEDS_CHUNK_BUDGET:${i}`);
    if (curBytes + size > budgetBytes) flush();
    cur.push(items[i]); curBytes += size;
  }
  flush();
  if (startIndex + out.length > MAX_CHUNKS_PER_DATASET) return fail('TOO_MANY_CHUNKS');
  return { ok: true, chunks: out };
}

/** Dataset hash: sha256 over the ordered chunk hashes (domain-tagged). Reordering or altering any chunk changes it. */
export const datasetHashOf = (refs: readonly ChunkRef[]): string => contentHashOf({ kind: 'ft.dataset@1', chunkHashes: refs.map(r => r.sha256) });

// ---- manifest ------------------------------------------------------------------------------------------------------------------------------------

const JOB_ID = '^[A-Za-z0-9._-]{8,64}$';
const refSchema = { type: 'object', additionalProperties: false, required: ['index', 'byteLength', 'sha256', 'count'], properties: { index: { type: 'integer', minimum: 0 }, byteLength: { type: 'integer', minimum: 1, maximum: CHUNK_BYTE_BUDGET }, sha256: { type: 'string', pattern: HEX64.source }, count: { type: 'integer', minimum: 1 } } };
const schema = {
  type: 'object', additionalProperties: false,
  required: ['schemaVersion', 'dataset', 'jobId', 'collectionContext', 'coverage', 'createdAtUtc', 'chunkCount', 'totalCount', 'totalBytes', 'chunks', 'datasetHash', 'manifestHash'],
  properties: {
    schemaVersion: { const: MANIFEST_SCHEMA_VERSION },
    dataset: { type: 'object', additionalProperties: false, required: ['datasetId', 'datasetKind', 'schemaVersion'], properties: { datasetId: { type: 'string', pattern: '^ds_[0-9a-f]{32}$' }, datasetKind: { enum: [...COVERAGE_DATASETS] }, schemaVersion: { type: 'string', pattern: '^[A-Za-z0-9._@-]{1,64}$' } } },
    jobId: { type: 'string', pattern: JOB_ID },
    collectionContext: { enum: [...COLLECTION_CONTEXTS] },
    coverage: { type: 'object', additionalProperties: false, required: ['state', 'reason', 'basis'], properties: { state: { enum: ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'] }, reason: { type: ['string', 'null'], maxLength: 200 }, basis: { type: 'string', maxLength: 300 } } },
    createdAtUtc: { type: 'string', pattern: UTC_ISO_PATTERN },
    chunkCount: { type: 'integer', minimum: 0, maximum: MAX_CHUNKS_PER_DATASET },
    totalCount: { type: 'integer', minimum: 0 },
    totalBytes: { type: 'integer', minimum: 0 },
    chunks: { type: 'array', maxItems: MAX_CHUNKS_PER_DATASET, items: refSchema },
    datasetHash: { type: 'string', pattern: HEX64.source },
    manifestHash: { type: 'string', pattern: HEX64.source },
  },
};
const checkSchema = compileStrict(schema);
const schemaV2 = { ...schema, required: [...schema.required, 'attestation'], properties: { ...schema.properties, schemaVersion: { const: MANIFEST_SCHEMA_VERSION_2 }, attestation: attestationSchema } };
const checkSchemaV2 = compileStrict(schemaV2 as never);
const manifestBody = (m: Omit<ChunkManifest, 'manifestHash'>) => ({
  schemaVersion: m.schemaVersion, dataset: m.dataset, jobId: m.jobId, collectionContext: m.collectionContext, coverage: m.coverage, createdAtUtc: m.createdAtUtc,
  chunkCount: m.chunkCount, totalCount: m.totalCount, totalBytes: m.totalBytes, chunks: m.chunks, datasetHash: m.datasetHash,
  ...(m.schemaVersion === MANIFEST_SCHEMA_VERSION_2 ? { attestation: m.attestation } : {}),   // @1 body is byte-identical to before
});

/** Validates shape AND inventory consistency: contiguous indexes from 0, counts, bytes, dataset hash, manifest hash, size under the value budget. */
export function validateChunkManifest(input: unknown): Validation<ChunkManifest> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('MANIFEST_INVALID_SHAPE');
  const errors = (input as { schemaVersion?: unknown }).schemaVersion === MANIFEST_SCHEMA_VERSION_2 ? checkSchemaV2(input) : checkSchema(input);
  if (errors.length > 0) return fail(...errors);
  const m = cloneJson(input) as ChunkManifest;
  const bad: string[] = [];
  if (parseUtcIso(m.createdAtUtc) === null) bad.push('CREATED_AT_NOT_A_UTC_TIMESTAMP');
  if (!isCoverageState(m.coverage.state)) bad.push('COVERAGE_STATE_INVALID');
  if (m.chunkCount !== m.chunks.length) bad.push('CHUNK_COUNT_MISMATCH');
  if (m.chunks.some((c, i) => c.index !== i)) bad.push('CHUNK_INDEX_NOT_CONTIGUOUS');
  if (m.totalCount !== m.chunks.reduce((a, c) => a + c.count, 0)) bad.push('TOTAL_COUNT_MISMATCH');
  if (m.totalBytes !== m.chunks.reduce((a, c) => a + c.byteLength, 0)) bad.push('TOTAL_BYTES_MISMATCH');
  if (bad.length > 0) return fail(...bad);
  if (m.datasetHash !== datasetHashOf(m.chunks)) return fail('DATASET_HASH_MISMATCH');
  if (m.manifestHash !== contentHashOf(manifestBody(m))) return fail('MANIFEST_HASH_MISMATCH');
  if (byteLength(canonicalJson(m)) > KVS_VALUE_BUDGET_BYTES) return fail('MANIFEST_TOO_LARGE');
  return { ok: true, value: deepFreeze(m) };
}

export interface NewManifestInput { dataset: DatasetIdentity; jobId: string; collectionContext: CollectionContext; coverage: DatasetCoverageMeta; createdAtUtc: string; chunkRefs: readonly ChunkRef[] }
export function buildManifest(i: NewManifestInput): Validation<ChunkManifest> {
  if (!i || !Array.isArray(i.chunkRefs) || !i.dataset) return fail('MANIFEST_INPUT_INVALID');
  const chunks = cloneJson(i.chunkRefs);
  const body = {
    schemaVersion: MANIFEST_SCHEMA_VERSION, dataset: cloneJson(i.dataset), jobId: i.jobId, collectionContext: i.collectionContext, coverage: cloneJson(i.coverage), createdAtUtc: i.createdAtUtc,
    chunkCount: chunks.length, totalCount: chunks.reduce((a, c) => a + (Number.isInteger(c?.count) ? c.count : 0), 0), totalBytes: chunks.reduce((a, c) => a + (Number.isInteger(c?.byteLength) ? c.byteLength : 0), 0),
    chunks, datasetHash: datasetHashOf(chunks.map(c => ({ ...c, sha256: String(c?.sha256) }))),
  };
  if (!isJsonSafe(body)) return fail('MANIFEST_INPUT_NOT_JSON_SAFE');
  return validateChunkManifest({ ...body, manifestHash: contentHashOf(body) });
}

// ---- verifier ------------------------------------------------------------------------------------------------------------------------------------

export type VerifyStatus = 'VERIFIED' | 'MISSING_CHUNK' | 'HASH_MISMATCH' | 'INVENTORY_INCOMPLETE';
export interface VerifyResult { status: VerifyStatus; manifestHash: string | null; details: string[]; missing: number[]; mismatched: number[] }
export interface ChunkReader { readChunk(datasetId: string, index: number, sha256?: string): string | null }
export interface AsyncChunkReader { readChunk(datasetId: string, index: number, sha256?: string): Promise<string | null> }

const inventoryFailure = (details: string[]): VerifyResult => ({ status: 'INVENTORY_INCOMPLETE', manifestHash: null, details, missing: [], mismatched: [] });

/** Parses a chunk envelope; a text that is not a JSON object is reported as null (the caller records a mismatch), never thrown away silently. */
function parseEnvelope(text: string): { datasetId?: unknown; index?: unknown; items?: unknown } | null {
  let v: unknown = null;
  try { v = JSON.parse(text); } catch (e) { return null; }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as { datasetId?: unknown; index?: unknown; items?: unknown }) : null;
}

export function checkChunk(m: ChunkManifest, ref: ChunkRef, text: string | null, acc: { missing: number[]; mismatched: number[]; details: string[] }): void {
  if (text === null || text === undefined) { acc.missing.push(ref.index); return; }
  if (typeof text !== 'string' || byteLength(text) !== ref.byteLength) { acc.mismatched.push(ref.index); acc.details.push(`BYTE_LENGTH_MISMATCH:${ref.index}`); return; }
  if (sha256Hex(text) !== ref.sha256) { acc.mismatched.push(ref.index); acc.details.push(`SHA256_MISMATCH:${ref.index}`); return; }
  // The hash matches the manifest; the envelope must still be bound to this dataset and index, and the item count must agree.
  const env = parseEnvelope(text);
  if (env === null) { acc.mismatched.push(ref.index); acc.details.push(`ENVELOPE_NOT_JSON:${ref.index}`); return; }
  if (env.datasetId !== m.dataset.datasetId || env.index !== ref.index) { acc.mismatched.push(ref.index); acc.details.push(`ENVELOPE_MISMATCH:${ref.index}`); return; }
  if (!Array.isArray(env.items) || env.items.length !== ref.count) { acc.mismatched.push(ref.index); acc.details.push(`COUNT_MISMATCH:${ref.index}`); }
}
export function finishVerify(m: ChunkManifest, acc: { missing: number[]; mismatched: number[]; details: string[] }): VerifyResult {
  const status: VerifyStatus = acc.mismatched.length > 0 ? 'HASH_MISMATCH' : acc.missing.length > 0 ? 'MISSING_CHUNK' : 'VERIFIED';
  return { status, manifestHash: m.manifestHash, details: [...acc.details].sort(), missing: [...acc.missing].sort((a, b) => a - b), mismatched: [...new Set(acc.mismatched)].sort((a, b) => a - b) };
}

/** Verify a manifest against stored chunks. The manifest's own inventory is validated first; no chunk is read for an inconsistent manifest. A throwing reader propagates. */
export function verifyManifest(manifest: unknown, reader: ChunkReader): VerifyResult {
  const v = validateChunkManifest(manifest);
  if (!v.ok) return inventoryFailure(v.errors);
  const acc = { missing: [] as number[], mismatched: [] as number[], details: [] as string[] };
  for (const ref of v.value.chunks) checkChunk(v.value, ref, reader.readChunk(v.value.dataset.datasetId, ref.index, ref.sha256), acc);
  return finishVerify(v.value, acc);
}
export const READ_CONCURRENCY = 8;
export async function verifyManifestAsync(manifest: unknown, reader: AsyncChunkReader): Promise<VerifyResult> {
  const v = validateChunkManifest(manifest);
  if (!v.ok) return inventoryFailure(v.errors);
  const acc = { missing: [] as number[], mismatched: [] as number[], details: [] as string[] };
  // R68: bounded read concurrency (READ_CONCURRENCY at a time, results checked in index order): a verification of a large run no longer costs one storage round trip per chunk in series.
  const refs = v.value.chunks;
  for (let i = 0; i < refs.length; i += READ_CONCURRENCY) {
    const batch = refs.slice(i, i + READ_CONCURRENCY);
    const got = await Promise.all(batch.map(ref => reader.readChunk(v.value.dataset.datasetId, ref.index, ref.sha256)));
    batch.forEach((ref, j) => checkChunk(v.value, ref, got[j], acc));
  }
  return finishVerify(v.value, acc);
}

// ---- commit-state machine ------------------------------------------------------------------------------------------------------------------------

/** States of an evidence-store publication job (renamed from JobStateName in R66: `JobStateName` in sharedContracts is the nine collection job states). */
export type EvidenceJobState = 'DRAFT' | 'COMMITTED' | 'ABANDONED';
export interface JobState {
  readonly jobId: string;
  readonly state: EvidenceJobState;
  readonly createdAtUtc: string;
  readonly expectedDatasets: readonly DatasetKind[];
  readonly decidedAtUtc: string | null;
  readonly reason: string | null;
  readonly committedManifests: ReadonlyArray<{ datasetKind: DatasetKind; manifestHash: string }> | null;
}
/** The persisted shape of a job that has not been committed (what the first write stores). */
export type JobDraft = JobState & { state: 'DRAFT' };

export function startJob(i: { jobId: string; createdAtUtc: string; expectedDatasets: readonly DatasetKind[] }): Validation<JobDraft> {
  if (!i || typeof i.jobId !== 'string' || !new RegExp(JOB_ID).test(i.jobId)) return fail('JOB_ID_INVALID');
  if (parseUtcIso(i.createdAtUtc) === null) return fail('CREATED_AT_NOT_A_UTC_TIMESTAMP');
  if (!Array.isArray(i.expectedDatasets) || i.expectedDatasets.length === 0 || !i.expectedDatasets.every(isKind) || new Set(i.expectedDatasets).size !== i.expectedDatasets.length) return fail('EXPECTED_DATASETS_INVALID');
  return { ok: true, value: deepFreeze({ jobId: i.jobId, state: 'DRAFT' as const, createdAtUtc: i.createdAtUtc, expectedDatasets: [...i.expectedDatasets].sort(), decidedAtUtc: null, reason: null, committedManifests: null }) };
}

/** Commit: only a DRAFT, only when every expected dataset has exactly one manifest of this job, VERIFIED for that manifest hash. Returns a new JobState; the input is untouched. */
export function commitJob(job: JobState, manifests: readonly unknown[], results: readonly VerifyResult[], atUtc: string): Validation<JobState> {
  if (!job || job.state !== 'DRAFT') return fail('JOB_NOT_DRAFT');
  const at = parseUtcIso(atUtc), start = parseUtcIso(job.createdAtUtc);
  if (at === null || start === null || at < start) return fail('COMMIT_TIME_INVALID');
  if (!Array.isArray(manifests) || !Array.isArray(results) || manifests.length !== results.length) return fail('MANIFESTS_AND_RESULTS_MISMATCH');
  const errors: string[] = []; const byKind = new Map<DatasetKind, ChunkManifest>();
  manifests.forEach((raw, i) => {
    const v = validateChunkManifest(raw);
    if (!v.ok) { errors.push('MANIFEST_INVALID'); return; }
    const m = v.value;
    if (m.jobId !== job.jobId) errors.push('MANIFEST_JOB_MISMATCH');
    if (byKind.has(m.dataset.datasetKind)) errors.push(`DUPLICATE_DATASET_MANIFEST:${m.dataset.datasetKind}`);
    byKind.set(m.dataset.datasetKind, m);
    const r = results[i];
    if (!r || r.manifestHash !== m.manifestHash) errors.push('VERIFICATION_FOR_OTHER_MANIFEST');
    else if (r.status !== 'VERIFIED') errors.push('VERIFICATION_NOT_VERIFIED');
  });
  for (const k of job.expectedDatasets) if (!byKind.has(k)) errors.push(`EXPECTED_DATASET_MISSING:${k}`);
  for (const k of byKind.keys()) if (!job.expectedDatasets.includes(k)) errors.push(`UNEXPECTED_DATASET:${k}`);
  if (errors.length > 0) return fail(...[...new Set(errors)].sort());
  const committedManifests = [...byKind.values()].map(m => ({ datasetKind: m.dataset.datasetKind, manifestHash: m.manifestHash })).sort((a, b) => (a.datasetKind < b.datasetKind ? -1 : 1));
  return { ok: true, value: deepFreeze({ ...job, state: 'COMMITTED' as const, decidedAtUtc: atUtc, reason: null, committedManifests }) };
}

export function abandonJob(job: JobState, atUtc: string, reason: string): Validation<JobState> {
  if (!job || job.state !== 'DRAFT') return fail('JOB_NOT_DRAFT');
  if (typeof reason !== 'string' || !/^[A-Z0-9_]{3,64}$/.test(reason)) return fail('REASON_INVALID');
  const at = parseUtcIso(atUtc), start = parseUtcIso(job.createdAtUtc);
  if (at === null || start === null || at < start) return fail('ABANDON_TIME_INVALID');
  return { ok: true, value: deepFreeze({ ...job, state: 'ABANDONED' as const, decidedAtUtc: atUtc, reason, committedManifests: null }) };
}

/** Only a COMMITTED job with its verified manifest set may be presented as committed governance evidence. DRAFT and ABANDONED never. */
export const isPresentableAsCommittedEvidence = (job: JobState): boolean => !!job && job.state === 'COMMITTED' && Array.isArray(job.committedManifests) && job.committedManifests.length === job.expectedDatasets.length && job.committedManifests.length > 0;

/** State derived from storage: COMMITTED only when the stored manifests (re-verified) satisfy the commit gate; otherwise DRAFT. (ABANDONED leaves nothing stored.) */
export function effectiveJobState(draft: JobState, manifests: readonly unknown[], results: readonly VerifyResult[]): EvidenceJobState {
  return commitJob({ ...draft, state: 'DRAFT' } as JobState, manifests, results, draft.createdAtUtc).ok ? 'COMMITTED' : 'DRAFT';
}

// ---- write plan ----------------------------------------------------------------------------------------------------------------------------------

export interface PlannedWrite { key: string; role: 'JOB_DRAFT' | 'CHUNK' | 'MANIFEST'; value: string }

/** Ordered writes: job draft, every chunk, then manifests. Refuses a plan that does not match the job, the manifests or the chunk hashes. */
export function planCommitWrites(job: JobDraft, datasets: ReadonlyArray<{ chunks: readonly BuiltChunk[]; manifest: ChunkManifest }>, opts: { chunksVerifiedByCaller?: boolean } = {}): { ok: true; writes: PlannedWrite[]; errors?: undefined } | { ok: false; errors: string[]; writes?: undefined } {
  if (!job || job.state !== 'DRAFT' || !Array.isArray(datasets)) return fail('PLAN_INPUT_INVALID');
  const errors: string[] = []; const kinds: DatasetKind[] = [];
  for (const d of datasets) {
    const v = validateChunkManifest(d?.manifest);
    if (!v.ok) { errors.push('MANIFEST_INVALID'); continue; }
    const m = v.value; kinds.push(m.dataset.datasetKind);
    if (m.jobId !== job.jobId) errors.push('MANIFEST_JOB_MISMATCH');
    if (opts.chunksVerifiedByCaller !== true && (d.chunks.length !== m.chunkCount || d.chunks.some((c, i) => c.ref.index !== i || c.ref.sha256 !== m.chunks[i].sha256 || sha256Hex(c.text) !== m.chunks[i].sha256))) errors.push(`CHUNKS_DO_NOT_MATCH_MANIFEST:${m.dataset.datasetKind}`);
  }
  if ([...kinds].sort().join() !== [...job.expectedDatasets].sort().join()) errors.push('DATASETS_DO_NOT_MATCH_JOB');
  if (errors.length > 0) return fail(...[...new Set(errors)].sort());
  const writes: PlannedWrite[] = [{ key: jobKey(job.jobId), role: 'JOB_DRAFT', value: canonicalJson(job) }];
  if (opts.chunksVerifiedByCaller !== true) for (const d of datasets) for (const c of d.chunks) writes.push({ key: chunkKey(d.manifest.dataset.datasetId, c.ref.index), role: 'CHUNK', value: c.text });
  for (const d of datasets) writes.push({ key: manifestKey(d.manifest.dataset.datasetId), role: 'MANIFEST', value: canonicalJson(d.manifest) });
  return { ok: true, writes };
}

// ---- legacy single-value snapshots ---------------------------------------------------------------------------------------------------------------

export type DatasetLayout = 'SHARDED_MANIFEST' | 'LEGACY_SINGLE_VALUE' | 'UNKNOWN';
export interface LegacySingleValueDescriptor {
  readonly layout: 'LEGACY_SINGLE_VALUE';
  readonly snapshotKey: string;
  /** Recorded hashes are copied verbatim from the pointer / chain entry; nothing here recomputes or replaces them. */
  readonly recordedCanonicalHash: string | null;
  readonly recordedChainSnapshotHash: string | null;
  /** Digest of the value as read now (canonical JSON), for tamper comparison by a later reader. It is NOT the recorded hash. */
  readonly valueDigest: string;
  readonly legacy: true;
  readonly sufficientForDecisions: false;
  readonly statement: string;
}
const LEGACY_KEY = /^ft:snapshot:governance:\d+$/;

export function describeLegacySingleValue(i: { snapshotKey: string; value: unknown; recordedCanonicalHash: string | null; recordedChainSnapshotHash: string | null }): LegacySingleValueDescriptor {
  if (!i || !LEGACY_KEY.test(String(i.snapshotKey))) throw new Error('LEGACY_SNAPSHOT_KEY_INVALID');
  for (const h of [i.recordedCanonicalHash, i.recordedChainSnapshotHash]) if (h !== null && !HEX64.test(String(h))) throw new Error('LEGACY_HASH_INVALID');
  return Object.freeze({
    layout: 'LEGACY_SINGLE_VALUE' as const, snapshotKey: i.snapshotKey, recordedCanonicalHash: i.recordedCanonicalHash, recordedChainSnapshotHash: i.recordedChainSnapshotHash,
    valueDigest: contentHashOf(i.value), legacy: true as const, sufficientForDecisions: false as const, statement: LEGACY_STATEMENT,
  });
}

export function classifyStoredDataset(value: unknown): DatasetLayout {
  if (validateChunkManifest(value).ok) return 'SHARDED_MANIFEST';
  if (value && typeof value === 'object' && !Array.isArray(value) && (value as { snapshotKind?: unknown }).snapshotKind === 'GOVERNANCE') return 'LEGACY_SINGLE_VALUE';
  return 'UNKNOWN';
}

// ---- one way to read a stored piece, always compared with its manifest ---------------------------------------------------------------
/** A stored piece is missing or differs from what its manifest declares (size, hash, envelope, count). Never a pause: a storage-read pause is a different, retryable error and is passed on unchanged. */
export class ChunkIntegrityError extends Error { readonly code: 'CHUNK_MISSING' | 'CHUNK_HASH_MISMATCH'; constructor(code: 'CHUNK_MISSING' | 'CHUNK_HASH_MISMATCH', readonly datasetId: string, readonly index: number) { super(code); this.name = 'ChunkIntegrityError'; this.code = code; } }
/** Reads piece `index` of `m` through `get`, checks it against the manifest (byte length, sha256, envelope, count) and returns its items. Throws ChunkIntegrityError; any other error (a pause, a ceiling) is the reader's own and propagates. */
export async function readVerifiedItems(get: (key: string) => Promise<unknown>, m: ChunkManifest, index: number): Promise<unknown[]> {
  const ref = m.chunks[index];
  if (!ref) throw new ChunkIntegrityError('CHUNK_MISSING', m.dataset.datasetId, index);
  const v = await getChunkValue(get, m.dataset.datasetId, index, ref.sha256);
  const acc = { missing: [] as number[], mismatched: [] as number[], details: [] as string[] };
  checkChunk(m, ref, v === undefined ? null : canonicalJson(v as never), acc);
  if (acc.missing.length > 0) throw new ChunkIntegrityError('CHUNK_MISSING', m.dataset.datasetId, index);
  if (acc.mismatched.length > 0) throw new ChunkIntegrityError('CHUNK_HASH_MISMATCH', m.dataset.datasetId, index);
  return (v as { items: unknown[] }).items;
}
