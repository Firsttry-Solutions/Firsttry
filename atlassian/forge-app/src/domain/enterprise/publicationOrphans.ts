/**
 * Declared-versus-stored analysis over the whole ft:gov namespace (see publication.ts for the declaration rule). Kept apart from publication.ts so the deletion
 * proof (runKeys.ts) can use it without a dependency cycle.
 */
import { validateChunkManifest } from './shardedEvidence';
import { analyzeOrphans, declaredKeysForJob, resolveChunkKeys, type OrphanReport } from './orphanAnalysis';
import { validateHistoryIndex, declaredKeysOfHistoryIndex } from './historyPages';
import { listAllKeys, type KvStore } from './kvPort';
import { parseJobRecord, readManifests, type PublicationJobRecord } from './jobRecord';
import { KEY_FAMILIES, familyForKey } from './storageKeys';
import { runManifestKey } from './runManifest';

const SELF_DECLARING = new Set(['SCHEDULE_RUN', 'POLICY_EVAL', 'CAMPAIGN', 'REVIEW_ITEM', 'DECISION', 'APPROVAL', 'EXCEPTION', 'REMEDIATION', 'VERIFICATION', 'POLICY_VERSION', 'EVIDENCE_REF', 'LINEAGE_HEAD', 'HISTORY_INDEX']);

/**
 * A job declares its keys only once COMMITTED (its manifest set complete and consistent); every other run-bound key of an uncommitted job is an undeclared
 * leftover that recovery may delete. Record-like families are self-declaring; history pages are declared by a valid index; checkpoints by an existing job.
 */
export async function analyzePublicationOrphans(kv: KvStore, maxKeys = 100_000): Promise<OrphanReport> {
  const stored = await listAllKeys(kv, 'ft:gov:v1:', maxKeys);
  const declared = new Set<string>();
  const jobs = new Set<string>();
  for (const k of stored) {
    const fam = familyForKey(k);
    if (fam === 'JOB_STATE') {
      const rec: PublicationJobRecord | null = parseJobRecord(await kv.get(k), k.slice(KEY_FAMILIES.JOB_STATE.prefix.length));
      if (rec) {
        jobs.add(rec.runId);
        if (rec.job.state === 'COMMITTED') { const { manifests } = await readManifests(kv, rec); { const dk = declaredKeysForJob(rec.job, manifests); dk.forEach(x => declared.add(x)); const sset = new Set(stored); for (const raw of manifests) { const v = validateChunkManifest(raw); if (!v.ok) continue; const r = resolveChunkKeys(v.value, sset); r.declare.forEach(x => declared.add(x)); r.drop.forEach(x => { if (!sset.has(x)) declared.delete(x); }); } } declared.add(runManifestKey(rec.runId)); }
      }
    } else if (fam && SELF_DECLARING.has(fam)) declared.add(k);
    if (fam === 'HISTORY_INDEX') { const idx = validateHistoryIndex(await kv.get(k)); if (idx.ok) declaredKeysOfHistoryIndex(idx.value).forEach(x => declared.add(x)); }
  }
  for (const k of stored) if (familyForKey(k) === 'RUN_CHECKPOINT' && jobs.has(k.slice(KEY_FAMILIES.RUN_CHECKPOINT.prefix.length).split(':s:')[0])) declared.add(k);
  return analyzeOrphans(declared, stored);
}
