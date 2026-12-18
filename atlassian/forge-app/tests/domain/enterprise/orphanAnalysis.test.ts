/**
 * Lane 1 / orphan analysis and write-order safety. The write order is: job draft, ALL chunks, then dataset manifests (the manifest write is the commit and
 * the LAST write of its dataset; the final manifest is the last write of the job). The test kills the sequence after every write k (including k = 0 and
 * k = N) against an in-memory KV and requires that the analysis either finds nothing to clean (complete) or flags EXACTLY the leftovers.
 */
import { describe, it, expect } from 'vitest';
import {
  deriveDatasetId, buildChunks, buildManifest, startJob, planCommitWrites, verifyManifest, effectiveJobState, isPresentableAsCommittedEvidence, commitJob, validateChunkManifest,
  type ChunkManifest, type JobDraft,
} from '../../../src/domain/enterprise/shardedEvidence';
import { analyzeOrphans, declaredKeysOfManifest, declaredKeysForJob } from '../../../src/domain/enterprise/orphanAnalysis';
import { KEY_FAMILIES, DELETION_COVERAGE, chunkKey, manifestKey, jobKey, historyPageKey, historyIndexKey, runCheckpointKey, familyForKey, type KeyFamilyId } from '../../../src/domain/enterprise/storageKeys';
import { MemoryKv } from '../../__mocks__/memory-kv';

const T0 = '2026-12-01T10:00:00.000Z', T1 = '2026-12-01T10:05:00.000Z';
const SNAP = '1764583200000', JOB = 'job_abc12345';
const kinds = ['accounts', 'projects'] as const;
const cov = { state: 'COMPLETE', reason: null, basis: 'B' } as any;

function plan(kindsUsed: readonly string[] = kinds, itemsPer = 150) {
  const datasets = kindsUsed.map(k => {
    const identity = { datasetId: deriveDatasetId(SNAP, k as any), datasetKind: k, schemaVersion: 'ecl.dataset@1' } as any;
    const items = Array.from({ length: itemsPer }, (_, i) => ({ id: String(i), pad: 'y'.repeat(3000) }));
    const b = buildChunks(identity, items); if (!b.ok) throw new Error(b.errors.join());
    const m = buildManifest({ dataset: identity, collectionContext: 'ADMIN_INITIATED', coverage: cov, jobId: JOB, createdAtUtc: T0, chunkRefs: b.chunks.map(c => c.ref) }); if (!m.ok) throw new Error(m.errors.join());
    return { chunks: b.chunks, manifest: m.value };
  });
  const j = startJob({ jobId: JOB, createdAtUtc: T0, expectedDatasets: [...kindsUsed] as any }); if (!j.ok) throw new Error(j.errors.join());
  const writes = planCommitWrites(j.value, datasets);
  if (!writes.ok) throw new Error(writes.errors.join());
  return { datasets, job: j.value, writes: writes.writes };
}

/** What a recovery process can see: stored keys, and the manifests/job drafts that were actually written (parsed back from storage). */
function observe(kv: MemoryKv) {
  const stored = kv.keys();
  const manifests: ChunkManifest[] = [];
  for (const k of kv.listByPrefix(KEY_FAMILIES.DATASET_MANIFEST.prefix)) { const v = validateChunkManifest(JSON.parse(kv.get(k) as string)); if (v.ok) manifests.push(v.value); }
  const drafts: JobDraft[] = kv.listByPrefix(KEY_FAMILIES.JOB_STATE.prefix).map(k => JSON.parse(kv.get(k) as string));
  const declared = drafts.flatMap(d => declaredKeysForJob(d, manifests.filter(m => m.jobId === d.jobId)));
  return { stored, manifests, drafts, declared };
}

describe('write order', () => {
  it('job draft first, every chunk before any manifest, manifests last', () => {
    const { writes, datasets } = plan();
    expect(writes[0].role).toBe('JOB_DRAFT');
    const roles = writes.map(w => w.role);
    const firstManifest = roles.indexOf('MANIFEST');
    expect(roles.slice(firstManifest).every(r => r === 'MANIFEST')).toBe(true);
    expect(roles.slice(1, firstManifest).every(r => r === 'CHUNK')).toBe(true);
    expect(roles[roles.length - 1]).toBe('MANIFEST');
    expect(writes.filter(w => w.role === 'CHUNK').length).toBe(datasets.reduce((a, d) => a + d.chunks.length, 0));
    expect(new Set(writes.map(w => w.key)).size).toBe(writes.length);
  });
  it('every written key belongs to a registered family and every value is within the KVS value budget', () => {
    for (const w of plan().writes) { expect(familyForKey(w.key), w.key).not.toBeNull(); expect(Buffer.byteLength(w.value, 'utf8')).toBeLessThanOrEqual(240 * 1024); }
  });
  it('refuses a plan whose datasets do not match the job (missing, extra, wrong job id)', () => {
    const p = plan();
    expect(planCommitWrites(p.job, [p.datasets[0]])).toMatchObject({ ok: false });
    const other = plan(['accounts', 'projects']); const bad = { ...other.datasets[1].manifest, jobId: 'job_zzzzzzzz9' };
    expect(planCommitWrites(p.job, [p.datasets[0], { chunks: p.datasets[1].chunks, manifest: bad as any }])).toMatchObject({ ok: false });
  });
});

describe('kill after every write: orphan analysis finds nothing or exactly the leftovers', () => {
  const p = plan();
  const N = p.writes.length;
  it('the sequence is long enough to be meaningful', () => expect(N).toBeGreaterThan(8));

  for (let k = 0; k <= N; k++) {
    it(`killed after write ${k}/${N}`, () => {
      const kv = new MemoryKv();
      for (const w of p.writes.slice(0, k)) kv.set(w.key, w.value);
      const o = observe(kv);
      const a = analyzeOrphans(o.declared, o.stored);
      const written = p.writes.slice(0, k).map(w => w.key).sort();
      if (k < N) {
        // not committed: nothing is declared, every key written so far is a leftover, and nothing is reported missing
        expect(a.undeclared).toEqual(written);
        expect(a.missing).toEqual([]);
        const effective = o.drafts.length === 0 ? 'DRAFT' : effectiveJobState(o.drafts[0] as any, o.manifests, o.manifests.map(m => verifyManifest(m, { readChunk: (id, i) => kv.get(chunkKey(id, i)) })));
        expect(effective).toBe('DRAFT');
        // recovery: deleting exactly the flagged keys leaves an empty store
        for (const key of a.undeclared) kv.delete(key);
        expect(kv.size).toBe(0);
        expect(analyzeOrphans(observe(kv).declared, observe(kv).stored)).toEqual({ undeclared: [], missing: [], foreign: [] });
      } else {
        expect(a).toEqual({ undeclared: [], missing: [], foreign: [] });
        const vs = o.manifests.map(m => verifyManifest(m, { readChunk: (id, i) => kv.get(chunkKey(id, i)) }));
        expect(vs.every(v => v.status === 'VERIFIED')).toBe(true);
        const c = commitJob(p.job, o.manifests, vs, T1);
        expect(c.ok && isPresentableAsCommittedEvidence(c.value)).toBe(true);
      }
    });
  }

  it('a job is never presentable as committed evidence at any kill point before the final write', () => {
    for (let k = 0; k < N; k++) {
      const kv = new MemoryKv(); for (const w of p.writes.slice(0, k)) kv.set(w.key, w.value);
      const o = observe(kv);
      const vs = o.manifests.map(m => verifyManifest(m, { readChunk: (id, i) => kv.get(chunkKey(id, i)) }));
      const c = commitJob(p.job, o.manifests, vs, T1);
      expect(c.ok, `k=${k}`).toBe(false);
    }
  });
  it('also holds for a single-dataset job', () => {
    const q = plan(['projects'], 60);
    for (let k = 0; k <= q.writes.length; k++) {
      const kv = new MemoryKv(); for (const w of q.writes.slice(0, k)) kv.set(w.key, w.value);
      const o = observe(kv); const a = analyzeOrphans(o.declared, o.stored);
      if (k < q.writes.length) expect(a.undeclared).toEqual(q.writes.slice(0, k).map(w => w.key).sort());
      else expect(a).toEqual({ undeclared: [], missing: [], foreign: [] });
    }
  });
  it('after a committed job, losing a chunk (storage loss / TTL) is reported as MISSING, never as an orphan', () => {
    const kv = new MemoryKv(); for (const w of p.writes) kv.set(w.key, w.value);
    const lost = p.writes.find(w => w.role === 'CHUNK')!.key; kv.delete(lost);
    const o = observe(kv); const a = analyzeOrphans(o.declared, o.stored);
    expect(a.missing).toEqual([lost]); expect(a.undeclared).toEqual([]);
  });
  it('a second, unrelated committed job is not disturbed when the first one is abandoned and purged', () => {
    const kv = new MemoryKv(); for (const w of p.writes) kv.set(w.key, w.value);
    const half = plan(['projects'], 20); const other = { ...half, writes: half.writes.map(w => w) };
    // simulate an interrupted second job with a different job id by writing only its chunks
    const sid = deriveDatasetId('999', 'accounts' as any);
    const b = buildChunks({ datasetId: sid, datasetKind: 'accounts', schemaVersion: 's' } as any, [{ a: 1 }]); if (!b.ok) throw new Error();
    kv.set(chunkKey(sid, 0), b.chunks[0].text);
    const o = observe(kv); const a = analyzeOrphans(o.declared, o.stored);
    expect(a.undeclared).toEqual([chunkKey(sid, 0)]);
    for (const k of a.undeclared) kv.delete(k);
    expect(analyzeOrphans(observe(kv).declared, observe(kv).stored)).toEqual({ undeclared: [], missing: [], foreign: [] });
    expect(other.writes.length).toBeGreaterThan(0);
  });
});

describe('analyzeOrphans (pure)', () => {
  const A = chunkKey(deriveDatasetId(SNAP, 'accounts' as any), 0), B = chunkKey(deriveDatasetId(SNAP, 'accounts' as any), 1);
  it('undeclared = stored governance keys nobody declares; missing = declared but not stored; foreign keys are reported apart and never flagged', () => {
    const r = analyzeOrphans([A], [B, 'ft:snapshot:governance:123', 'something-else']);
    expect(r).toEqual({ undeclared: [B], missing: [A], foreign: ['ft:snapshot:governance:123', 'something-else'] });
  });
  it('is deterministic, order-independent and de-duplicating', () => {
    expect(analyzeOrphans([B, A, A], [A, B, B])).toEqual({ undeclared: [], missing: [], foreign: [] });
    expect(analyzeOrphans([], [B, A])).toEqual(analyzeOrphans([], [A, B]));
    expect(analyzeOrphans([], [B, A]).undeclared).toEqual([A, B]);
  });
  it('accepts iterables and refuses non-iterable input', () => {
    expect(analyzeOrphans(new Set([A]), new Set([A]))).toEqual({ undeclared: [], missing: [], foreign: [] });
    expect(() => analyzeOrphans(null as any, [])).toThrow();
  });
  it('a declared key that is not a registered key is refused rather than ignored', () => {
    expect(() => analyzeOrphans(['not-a-governance-key'], [])).toThrow();
  });
  it('declaredKeysForJob declares nothing for an incomplete manifest set, a wrong job, or a tampered manifest', () => {
    const p = plan();
    const draft = p.job as any;
    expect(declaredKeysForJob(draft, [p.datasets[0].manifest]).length).toBe(0);
    expect(declaredKeysForJob(draft, p.datasets.map(d => ({ ...d.manifest, jobId: 'job_zzzzzzzz9' } as any))).length).toBe(0);
    const t = JSON.parse(JSON.stringify(p.datasets[1].manifest)); t.totalCount += 1;
    expect(declaredKeysForJob(draft, [p.datasets[0].manifest, t]).length).toBe(0);
    expect(declaredKeysForJob(draft, p.datasets.map(d => d.manifest)).length).toBe(p.writes.length);
  });
  it('declaredKeysOfManifest lists manifest, job and every chunk key exactly once', () => {
    const p = plan(); const m = p.datasets[0].manifest;
    const keys = declaredKeysOfManifest(m);
    expect(keys).toContain(manifestKey(m.dataset.datasetId));
    expect(keys).toContain(jobKey(m.jobId));
    expect(keys.filter(k => k.includes(':chunk:')).length).toBe(m.chunkCount);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('every new key family is enumerable by the deletion tool', () => {
  const NEW: KeyFamilyId[] = ['DATASET_CHUNK', 'DATASET_MANIFEST', 'JOB_STATE', 'RUN_CHECKPOINT', 'HISTORY_PAGE', 'HISTORY_INDEX'];
  it('each has a family, a deletion-coverage row, a distinct non-nested prefix, and prefix listing returns exactly its keys', () => {
    const kv = new MemoryKv();
    const sid = deriveDatasetId(SNAP, 'projects' as any);
    const samples: Record<string, string> = {
      DATASET_CHUNK: chunkKey(sid, 3), DATASET_MANIFEST: manifestKey(sid), JOB_STATE: jobKey(JOB), RUN_CHECKPOINT: runCheckpointKey('run-abc123'),
      HISTORY_PAGE: historyPageKey('hist-1', 2), HISTORY_INDEX: historyIndexKey('hist-1'),
    };
    for (const v of Object.values(samples)) kv.set(v, '{}');
    kv.set('ft:snapshot:governance:1', '{}');
    for (const id of NEW) {
      expect(KEY_FAMILIES[id], id).toBeDefined();
      expect(DELETION_COVERAGE.filter(r => r.familyId === id && r.match === 'PREFIX')).toHaveLength(1);
      expect(kv.listByPrefix(KEY_FAMILIES[id].prefix), id).toEqual([samples[id]]);
      expect(familyForKey(samples[id])).toBe(id);
    }
  });
});
