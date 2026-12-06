/**
 * The stored job record of a publication (key `ft:gov:v1:job:<runId>`). It is written first as DRAFT (naming the snapshot and the expected datasets, so every key of
 * the run can be derived from it alone) and overwritten once, as COMMITTED, by the commit marker (the last write). Parsing is deliberately tolerant of OPTIONAL
 * fields (a reader must work on records written by a smaller earlier shape) but strict on the fields that drive derivation and presentation.
 */
import { COVERAGE_DATASETS } from '../../resolvers/coverage';
import { deriveDatasetId, validateChunkManifest, type ChunkManifest, type JobState } from './shardedEvidence';
import type { ChainRegistration, KvStore } from './kvPort';
import { jobKey, manifestKey } from './storageKeys';

export interface PublicationJobRecord {
  schemaVersion: 1;
  runId: string;
  snapshotId: string;
  runContentHash: string;
  runManifestHash?: string;
  fenceToken: number;
  job: JobState;
  chain: ChainRegistration | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Returns the record when it has the fields derivation needs, null otherwise (absent or malformed: callers treat it as "no usable job"). */
export function parseJobRecord(v: unknown, runId: string): PublicationJobRecord | null {
  if (!isObj(v) || v.schemaVersion !== 1 || v.runId !== runId || typeof v.snapshotId !== 'string' || !isObj(v.job)) return null;
  const j = v.job;
  if ((j.state !== 'DRAFT' && j.state !== 'COMMITTED') || j.jobId !== runId || !Array.isArray(j.expectedDatasets)) return null;
  if (!j.expectedDatasets.every((k) => (COVERAGE_DATASETS as readonly string[]).includes(k as string))) return null;
  return v as unknown as PublicationJobRecord;
}

export async function readJobRecord(kv: KvStore, runId: string): Promise<PublicationJobRecord | null> {
  return parseJobRecord(await kv.get(jobKey(runId)), runId);
}

/** The dataset manifests of a job as stored (derived from the record alone); `missing` names the expected kinds that are absent, invalid or foreign. */
export async function readManifests(kv: KvStore, rec: PublicationJobRecord): Promise<{ manifests: ChunkManifest[]; missing: string[] }> {
  const manifests: ChunkManifest[] = []; const missing: string[] = [];
  for (const kind of rec.job.expectedDatasets) {
    const id = deriveDatasetId(rec.snapshotId, kind);
    const raw = await kv.get(manifestKey(id));
    const v = raw === undefined ? null : validateChunkManifest(raw);
    if (v && v.ok && v.value.jobId === rec.runId && v.value.dataset.datasetId === id) manifests.push(v.value); else missing.push(kind);
  }
  return { manifests, missing };
}
