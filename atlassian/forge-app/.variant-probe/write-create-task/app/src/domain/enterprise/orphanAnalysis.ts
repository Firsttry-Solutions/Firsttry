/**
 * Orphan analysis (pure): which stored keys no committed structure declares (undeclared orphans, i.e. leftovers of an interrupted write that recovery may
 * delete) and which declared keys are not stored (missing, e.g. storage loss or TTL expiry). Stored keys outside every registered family are reported as
 * `foreign` and never flagged: this slice owns only the `ft:gov:v1:` families.
 *
 * Declaration rule: a job declares its keys (job record, every manifest and every chunk) ONLY when it is complete: valid manifests of this job, exactly one per
 * expected dataset. A partial job declares nothing, so every key it wrote is a leftover. Because manifests are written last, any interruption before the final
 * manifest leaves the whole job undeclared (and therefore enumerable and deletable), never a half-visible dataset.
 */
import { validateChunkManifest, type ChunkManifest, type JobState } from './shardedEvidence';
import { chunkKey, familyForKey, jobKey, manifestKey } from './storageKeys';

export interface OrphanReport { undeclared: string[]; missing: string[]; foreign: string[] }

const toSet = (v: unknown, what: string): Set<string> => {
  if (v === null || v === undefined || typeof (v as Iterable<string>)[Symbol.iterator] !== 'function') throw new Error(`ORPHAN_INPUT_NOT_ITERABLE:${what}`);
  return new Set(v as Iterable<string>);
};

export function analyzeOrphans(declared: Iterable<string>, stored: Iterable<string>): OrphanReport {
  const d = toSet(declared, 'declared'), s = toSet(stored, 'stored');
  for (const k of d) if (familyForKey(k) === null) throw new Error('ORPHAN_DECLARED_KEY_NOT_REGISTERED');
  const sort = (a: Iterable<string>) => [...a].sort();
  const undeclared: string[] = [], foreign: string[] = [];
  for (const k of s) { if (familyForKey(k) === null) foreign.push(k); else if (!d.has(k)) undeclared.push(k); }
  return { undeclared: sort(undeclared), missing: sort([...d].filter(k => !s.has(k))), foreign: sort(foreign) };
}

/** The keys one manifest declares: its own key, its job record, and every chunk it inventories. */
export function declaredKeysOfManifest(m: ChunkManifest): string[] {
  return [...new Set([manifestKey(m.dataset.datasetId), jobKey(m.jobId), ...m.chunks.map(c => chunkKey(m.dataset.datasetId, c.index))])].sort();
}

/** Keys declared by a job: all of them when its manifest set is complete and consistent, none otherwise. */
export function declaredKeysForJob(job: Pick<JobState, 'jobId' | 'expectedDatasets'>, manifests: readonly unknown[]): string[] {
  const ok: ChunkManifest[] = [];
  for (const raw of manifests) { const v = validateChunkManifest(raw); if (!v.ok || v.value.jobId !== job.jobId) return []; ok.push(v.value); }
  const kinds = ok.map(m => m.dataset.datasetKind).sort();
  if (kinds.join() !== [...job.expectedDatasets].sort().join() || new Set(kinds).size !== kinds.length) return [];
  return [...new Set([jobKey(job.jobId), ...ok.flatMap(declaredKeysOfManifest)])].sort();
}
