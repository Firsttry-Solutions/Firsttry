/**
 * Run manifest: the inventory of the dataset manifests of ONE publication job. It is the last DATA write of a publication; the commit marker (job record
 * overwritten as COMMITTED) is the only write after it. It records manifest hashes only (no evidence, no identifiers) and is immutable once written.
 */
import { HEX64, UTC_ISO_PATTERN, cloneJson, compileStrict, contentHashOf, deepFreeze, fail, parseUtcIso, type Validation } from './canonical';
import { COLLECTION_CONTEXTS, type CollectionContext } from './evidenceRef';
import { COVERAGE_DATASETS, isCoverageState, type CoverageState } from '../../resolvers/coverage';
import { KEY_FAMILIES } from './storageKeys';
import { validateChunkManifest, type ChunkManifest, type DatasetKind } from './shardedEvidence';

export const RUN_MANIFEST_SCHEMA_VERSION = 1 as const;
export interface RunManifestDataset { readonly datasetKind: DatasetKind; readonly datasetId: string; readonly manifestHash: string; readonly datasetHash: string; readonly coverageState: CoverageState; readonly totalCount: number }
export interface RunManifest {
  readonly schemaVersion: typeof RUN_MANIFEST_SCHEMA_VERSION;
  readonly runId: string;
  readonly snapshotId: string;
  readonly createdAtUtc: string;
  readonly collectionContext: CollectionContext;
  readonly datasets: readonly RunManifestDataset[];
  readonly runHash: string;
}

const RUN_ID = /^[A-Za-z0-9._-]{8,64}$/;
export const runManifestKey = (runId: string): string => {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw new Error('KEY_PART_INVALID');
  return `${KEY_FAMILIES.RUN_MANIFEST.prefix}${runId}`;
};

const checkSchema = compileStrict({
  type: 'object', additionalProperties: false, required: ['schemaVersion', 'runId', 'snapshotId', 'createdAtUtc', 'collectionContext', 'datasets', 'runHash'],
  properties: {
    schemaVersion: { const: RUN_MANIFEST_SCHEMA_VERSION },
    runId: { type: 'string', pattern: RUN_ID.source },
    snapshotId: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$' },
    createdAtUtc: { type: 'string', pattern: UTC_ISO_PATTERN },
    collectionContext: { enum: [...COLLECTION_CONTEXTS] },
    datasets: { type: 'array', minItems: 1, maxItems: COVERAGE_DATASETS.length, items: { type: 'object', additionalProperties: false, required: ['datasetKind', 'datasetId', 'manifestHash', 'datasetHash', 'coverageState', 'totalCount'], properties: { datasetKind: { enum: [...COVERAGE_DATASETS] }, datasetId: { type: 'string', pattern: '^ds_[0-9a-f]{32}$' }, manifestHash: { type: 'string', pattern: HEX64.source }, datasetHash: { type: 'string', pattern: HEX64.source }, coverageState: { enum: ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'] }, totalCount: { type: 'integer', minimum: 0 } } } },
    runHash: { type: 'string', pattern: HEX64.source },
  },
});
const body = (m: Omit<RunManifest, 'runHash'>) => ({ schemaVersion: m.schemaVersion, runId: m.runId, snapshotId: m.snapshotId, createdAtUtc: m.createdAtUtc, collectionContext: m.collectionContext, datasets: m.datasets });

export function validateRunManifest(input: unknown): Validation<RunManifest> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('RUN_MANIFEST_INVALID_SHAPE');
  const e = checkSchema(input);
  if (e.length > 0) return fail(...e);
  const m = cloneJson(input) as RunManifest;
  const bad: string[] = [];
  if (parseUtcIso(m.createdAtUtc) === null) bad.push('CREATED_AT_NOT_A_UTC_TIMESTAMP');
  const kinds = m.datasets.map(d => d.datasetKind);
  if (new Set(kinds).size !== kinds.length) bad.push('DUPLICATE_DATASET_KIND');
  if (kinds.some((k, i) => i > 0 && kinds[i - 1] > k)) bad.push('DATASETS_NOT_SORTED');
  if (m.datasets.some(d => !isCoverageState(d.coverageState))) bad.push('COVERAGE_STATE_INVALID');
  if (bad.length > 0) return fail(...bad);
  if (m.runHash !== contentHashOf(body(m))) return fail('RUN_HASH_MISMATCH');
  return { ok: true, value: deepFreeze(m) };
}

/** Build from validated dataset manifests (all of one job, one per kind, one collection context). Deterministic. */
export function buildRunManifest(i: { runId: string; snapshotId: string; createdAtUtc: string; manifests: readonly ChunkManifest[] }): Validation<RunManifest> {
  if (!i || !Array.isArray(i.manifests) || i.manifests.length === 0) return fail('RUN_MANIFEST_INPUT_INVALID');
  const ms: ChunkManifest[] = [];
  for (const raw of i.manifests) { const v = validateChunkManifest(raw); if (!v.ok) return fail('DATASET_MANIFEST_INVALID'); ms.push(v.value); }
  if (new Set(ms.map(m => m.collectionContext)).size !== 1) return fail('COLLECTION_CONTEXT_MIXED');
  if (ms.some(m => m.jobId !== i.runId)) return fail('MANIFEST_JOB_MISMATCH');
  const datasets = ms.map(m => ({ datasetKind: m.dataset.datasetKind, datasetId: m.dataset.datasetId, manifestHash: m.manifestHash, datasetHash: m.datasetHash, coverageState: m.coverage.state, totalCount: m.totalCount }))
    .sort((a, b) => (a.datasetKind < b.datasetKind ? -1 : a.datasetKind > b.datasetKind ? 1 : 0));
  const b = { schemaVersion: RUN_MANIFEST_SCHEMA_VERSION, runId: i.runId, snapshotId: i.snapshotId, createdAtUtc: i.createdAtUtc, collectionContext: ms[0].collectionContext, datasets };
  return validateRunManifest({ ...b, runHash: contentHashOf(b) });
}
