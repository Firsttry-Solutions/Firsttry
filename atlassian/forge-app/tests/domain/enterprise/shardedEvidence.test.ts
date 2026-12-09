/**
 * Lane 1 / sharded immutable evidence contracts: DatasetIdentity, ChunkRef, ChunkManifest, verifier, commit-state machine, chunk budget,
 * and the LEGACY_SINGLE_VALUE compatibility descriptor.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  CHUNK_BYTE_BUDGET, CHUNK_ENVELOPE_RESERVE_BYTES, MAX_CHUNKS_PER_DATASET, deriveDatasetId, buildChunks, buildManifest, validateChunkManifest, datasetHashOf,
  verifyManifest, verifyManifestAsync, startJob, commitJob, abandonJob, effectiveJobState, isPresentableAsCommittedEvidence,
  describeLegacySingleValue, classifyStoredDataset, type ChunkManifest, type ChunkReader,
} from '../../../src/domain/enterprise/shardedEvidence';
import { KVS_VALUE_BUDGET_BYTES, chunkKey } from '../../../src/domain/enterprise/storageKeys';
import { byteLength, canonicalJson, sha256Hex } from '../../../src/domain/enterprise/canonical';
import { COVERAGE_DATASETS } from '../../../src/resolvers/coverage';

const T0 = '2026-12-01T10:00:00.000Z', T1 = '2026-12-01T10:05:00.000Z';
const SNAP = '1764583200000';
const items = (n: number, pad = 10) => Array.from({ length: n }, (_, i) => ({ projectId: String(10000 + i), key: `P${i}`, note: 'x'.repeat(pad) }));
const cov = (state = 'COMPLETE') => ({ state, reason: state === 'COMPLETE' ? null : 'X', basis: 'BASIS_X' } as any);

function dataset(kind: any = 'projects', n = 50, ctx: any = 'ADMIN_INITIATED', jobId = 'job_abc12345', coverage = cov()) {
  const datasetId = deriveDatasetId(SNAP, kind);
  const identity = { datasetId, datasetKind: kind, schemaVersion: 'ecl.dataset@1' };
  const b = buildChunks(identity as any, items(n, 3000));
  if (!b.ok) throw new Error(b.errors.join());
  const m = buildManifest({ dataset: identity as any, collectionContext: ctx, coverage, jobId, createdAtUtc: T0, chunkRefs: b.chunks.map(c => c.ref) });
  if (!m.ok) throw new Error(m.errors.join());
  const store = new Map(b.chunks.map(c => [c.ref.index, c.text]));
  const reader: ChunkReader = { readChunk: (_id, i) => (store.has(i) ? (store.get(i) as string) : null) };
  return { identity, built: b, manifest: m.value, store, reader };
}

describe('chunk size budget', () => {
  it('stays safely under the 240 KiB KVS value limit including the envelope', () => {
    expect(KVS_VALUE_BUDGET_BYTES).toBe(240 * 1024);
    expect(CHUNK_BYTE_BUDGET + CHUNK_ENVELOPE_RESERVE_BYTES).toBeLessThanOrEqual(KVS_VALUE_BUDGET_BYTES);
    expect(KVS_VALUE_BUDGET_BYTES - CHUNK_BYTE_BUDGET).toBeGreaterThanOrEqual(32 * 1024);
  });
  it('is measured on the SERIALIZED envelope: worst-case JSON expansion (control chars x6, quotes/backslashes x2) never exceeds the budget', () => {
    const id = { datasetId: deriveDatasetId(SNAP, 'accounts'), datasetKind: 'accounts', schemaVersion: 'v1' } as any;
    const hostile = [
      ...Array.from({ length: 40 }, () => ({ s: '\u0001'.repeat(6000) })),    // 1 raw byte -> 6 serialized
      ...Array.from({ length: 40 }, () => ({ s: '"\\'.repeat(5000) })),       // 2 -> 4
      ...Array.from({ length: 40 }, () => ({ s: '😀'.repeat(2500) })),        // 4-byte utf-8
    ];
    const b = buildChunks(id, hostile);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    let expanded = false;
    for (const c of b.chunks) {
      expect(byteLength(c.text)).toBeLessThanOrEqual(CHUNK_BYTE_BUDGET);
      expect(byteLength(c.text)).toBeLessThanOrEqual(KVS_VALUE_BUDGET_BYTES - CHUNK_ENVELOPE_RESERVE_BYTES);
      expect(c.ref.byteLength).toBe(byteLength(c.text));
      const raw = byteLength(JSON.stringify(JSON.parse(c.text).items.map((i: any) => i.s).join('')));
      if (byteLength(c.text) > raw) expanded = true;
    }
    expect(expanded).toBe(true);
    expect(b.chunks.reduce((a, c) => a + c.ref.count, 0)).toBe(hostile.length);
  });
  it('refuses a single item that cannot fit one chunk instead of splitting or truncating it', () => {
    const id = { datasetId: deriveDatasetId(SNAP, 'accounts'), datasetKind: 'accounts', schemaVersion: 'v1' } as any;
    const r = buildChunks(id, [{ s: '\u0001'.repeat(CHUNK_BYTE_BUDGET / 6 + 100) }]);
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.errors.join()).toContain('ITEM_EXCEEDS_CHUNK_BUDGET:0');
  });
  it('refuses non JSON-safe items', () => {
    const id = { datasetId: deriveDatasetId(SNAP, 'accounts'), datasetKind: 'accounts', schemaVersion: 'v1' } as any;
    for (const bad of [{ a: undefined }, { a: NaN }, { a: new Date() }]) expect(buildChunks(id, [bad as any]).ok).toBe(false);
    expect(buildChunks(id, 'x' as any).ok).toBe(false);
  });
});

describe('DatasetIdentity / ChunkRef', () => {
  it('dataset ids are stable, deterministic and distinct per snapshot and kind', () => {
    expect(deriveDatasetId(SNAP, 'projects')).toBe(deriveDatasetId(SNAP, 'projects'));
    expect(deriveDatasetId(SNAP, 'projects')).not.toBe(deriveDatasetId(SNAP, 'accounts'));
    expect(deriveDatasetId(SNAP, 'projects')).not.toBe(deriveDatasetId('2', 'projects'));
    expect(deriveDatasetId(SNAP, 'projects')).toMatch(/^ds_[0-9a-f]{32}$/);
    expect(() => deriveDatasetId('', 'projects')).toThrow();
    expect(() => deriveDatasetId(SNAP, 'NOPE' as any)).toThrow();
  });
  it('chunks are ordered, indexed from 0, and each ref carries index, byte length, sha256 and item count of its exact text', () => {
    const d = dataset('projects', 200);
    expect(d.built.chunks.length).toBeGreaterThan(1);
    d.built.chunks.forEach((c, i) => {
      expect(c.ref).toEqual({ index: i, byteLength: byteLength(c.text), sha256: sha256Hex(c.text), count: JSON.parse(c.text).items.length });
    });
    expect(d.built.chunks.reduce((a, c) => a + c.ref.count, 0)).toBe(200);
  });
  it('is deterministic: same items, same chunk texts and hashes', () => {
    const a = dataset('projects', 120), b = dataset('projects', 120);
    expect(a.built.chunks.map(c => c.ref)).toEqual(b.built.chunks.map(c => c.ref));
  });
  it('an empty dataset has zero chunks and a defined hash', () => {
    const id = { datasetId: deriveDatasetId(SNAP, 'accounts'), datasetKind: 'accounts', schemaVersion: 'v1' } as any;
    const b = buildChunks(id, []);
    expect(b).toEqual({ ok: true, chunks: [] });
    expect(datasetHashOf([])).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('ChunkManifest', () => {
  it('records the full ordered inventory, per-chunk hashes, and a dataset hash over the ordered chunk hashes', () => {
    const d = dataset('projects', 200);
    const m = d.manifest;
    expect(m.chunks.map(c => c.index)).toEqual(m.chunks.map((_, i) => i));
    expect(m.chunkCount).toBe(m.chunks.length);
    expect(m.totalCount).toBe(200);
    expect(m.totalBytes).toBe(m.chunks.reduce((a, c) => a + c.byteLength, 0));
    expect(m.datasetHash).toBe(datasetHashOf(m.chunks));
    expect(m.dataset.datasetKind).toBe('projects');
    expect(m.collectionContext).toBe('ADMIN_INITIATED');
    expect(m.coverage).toEqual(cov());
    expect(Object.isFrozen(m)).toBe(true);
  });
  it('the dataset hash depends on chunk order and on every chunk hash', () => {
    const d = dataset('projects', 200);
    const refs = d.manifest.chunks;
    expect(datasetHashOf([...refs].reverse())).not.toBe(datasetHashOf(refs));
    expect(datasetHashOf(refs.map((r, i) => (i === 0 ? { ...r, sha256: 'f'.repeat(64) } : r)))).not.toBe(datasetHashOf(refs));
  });
  it('reuses the coverage vocabulary: kinds are the coverage datasets and states are coverage states', () => {
    for (const k of COVERAGE_DATASETS) expect(validateChunkManifest(dataset(k as any, 3).manifest).ok).toBe(true);
    expect(buildManifest({ ...mkInput(), coverage: { state: 'GREAT', reason: null, basis: 'B' } as any }).ok).toBe(false);
    expect(buildManifest({ ...mkInput(), dataset: { datasetId: deriveDatasetId(SNAP, 'projects'), datasetKind: 'workflows', schemaVersion: 'v1' } as any }).ok).toBe(false);
  });
  function mkInput() { const d = dataset('projects', 5); return { dataset: d.identity as any, collectionContext: 'ADMIN_INITIATED' as const, coverage: cov(), jobId: 'job_abc12345', createdAtUtc: T0, chunkRefs: d.built.chunks.map(c => c.ref) }; }
  it.each([
    ['unknown field', (m: any) => { m.extra = 1; }],
    ['bad context', (m: any) => { m.collectionContext = 'MANUAL'; }],
    ['tampered dataset hash', (m: any) => { m.datasetHash = 'e'.repeat(64); }],
    ['tampered manifest hash', (m: any) => { m.manifestHash = 'e'.repeat(64); }],
    ['tampered chunk hash', (m: any) => { m.chunks[0].sha256 = 'e'.repeat(64); }],
    ['gap in chunk indexes', (m: any) => { m.chunks[1].index = 5; }],
    ['duplicate chunk index', (m: any) => { m.chunks[1].index = 0; }],
    ['chunk count mismatch', (m: any) => { m.chunkCount = m.chunkCount + 1; }],
    ['total count mismatch', (m: any) => { m.totalCount = m.totalCount + 1; }],
    ['total bytes mismatch', (m: any) => { m.totalBytes = 1; }],
    ['negative byte length', (m: any) => { m.chunks[0].byteLength = -1; }],
    ['chunk over budget', (m: any) => { m.chunks[0].byteLength = CHUNK_BYTE_BUDGET + 1; }],
    ['dataset id not derived-looking', (m: any) => { m.dataset.datasetId = '../x'; }],
    ['bad time', (m: any) => { m.createdAtUtc = 'now'; }],
    ['bad job id', (m: any) => { m.jobId = 'a b'; }],
  ])('validateChunkManifest rejects %s', (_n, mutate) => {
    const m = JSON.parse(JSON.stringify(dataset('projects', 200).manifest)); mutate(m);
    expect(validateChunkManifest(m).ok).toBe(false);
  });
  it('rejects more chunks than the inventory limit', () => {
    const d = dataset('projects', 3);
    const refs = Array.from({ length: MAX_CHUNKS_PER_DATASET + 1 }, (_, i) => ({ index: i, byteLength: 10, sha256: 'a'.repeat(64), count: 1 }));
    expect(buildManifest({ ...mkInput(), dataset: d.identity as any, chunkRefs: refs }).ok).toBe(false);
  });
  it('round-trips through JSON', () => {
    const m = dataset('projects', 100).manifest;
    const v = validateChunkManifest(JSON.parse(JSON.stringify(m)));
    expect(v.ok && v.value.manifestHash).toBe(m.manifestHash);
  });
});

describe('verifier (manifest + injected chunk reader)', () => {
  it('VERIFIED when every chunk of the complete inventory is present with the right bytes, hash and count', () => {
    const d = dataset('projects', 200);
    expect(verifyManifest(d.manifest, d.reader)).toMatchObject({ status: 'VERIFIED', details: [], manifestHash: d.manifest.manifestHash });
  });
  it('MISSING_CHUNK names every missing index', () => {
    const d = dataset('projects', 200); d.store.delete(0); d.store.delete(2);
    expect(verifyManifest(d.manifest, d.reader)).toMatchObject({ status: 'MISSING_CHUNK', missing: [0, 2] });
  });
  it('HASH_MISMATCH on altered text (same length), truncated text, and wrong item count', () => {
    const d = dataset('projects', 200);
    const t0 = d.store.get(0) as string;
    d.store.set(0, t0.replace('P0', 'Q0'));
    expect(verifyManifest(d.manifest, d.reader)).toMatchObject({ status: 'HASH_MISMATCH', mismatched: [0] });
    d.store.set(0, t0.slice(0, -5));
    expect(verifyManifest(d.manifest, d.reader).status).toBe('HASH_MISMATCH');
  });
  it('count mismatch is caught even when the bytes hash correctly (manifest forged to match foreign text)', () => {
    const d = dataset('projects', 20);
    const text = d.store.get(0) as string;
    const forged = { ...d.manifest.chunks[0], count: d.manifest.chunks[0].count + 1 };
    const refs = [forged, ...d.manifest.chunks.slice(1)];
    const m = buildManifest({ dataset: d.identity as any, collectionContext: 'ADMIN_INITIATED', coverage: cov(), jobId: 'job_abc12345', createdAtUtc: T0, chunkRefs: refs });
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    const r = verifyManifest(m.value, { readChunk: (_i, i) => (i === 0 ? text : d.store.get(i) as string) });
    expect(r.status).toBe('HASH_MISMATCH');
    expect(r.details.join()).toContain('COUNT_MISMATCH:0');
  });
  it('a chunk that belongs to another dataset or index is rejected (envelope is bound to dataset id and index)', () => {
    const a = dataset('projects', 200), b = dataset('accounts', 200);
    const r = verifyManifest(a.manifest, { readChunk: (_id, i) => b.store.get(i) ?? null });
    expect(r.status).toBe('HASH_MISMATCH');
    const swapped = verifyManifest(a.manifest, { readChunk: (_id, i) => a.store.get(i === 0 ? 1 : i === 1 ? 0 : i) ?? null });
    expect(swapped.status).toBe('HASH_MISMATCH');
  });
  it('INVENTORY_INCOMPLETE for a tampered or inconsistent manifest, without reading any chunk', () => {
    const d = dataset('projects', 200);
    let reads = 0;
    const m: any = JSON.parse(JSON.stringify(d.manifest)); m.chunks.pop();
    const r = verifyManifest(m, { readChunk: () => { reads++; return null; } });
    expect(r.status).toBe('INVENTORY_INCOMPLETE');
    expect(reads).toBe(0);
    expect(verifyManifest(null as any, d.reader).status).toBe('INVENTORY_INCOMPLETE');
  });
  it('a reader that throws propagates (nothing swallowed)', () => {
    const d = dataset('projects', 20);
    expect(() => verifyManifest(d.manifest, { readChunk: () => { throw new Error('storage down'); } })).toThrow('storage down');
  });
  it('async verifier gives the same verdicts', async () => {
    const d = dataset('projects', 200);
    const ar = { readChunk: async (id: string, i: number) => d.reader.readChunk(id, i) };
    expect((await verifyManifestAsync(d.manifest, ar)).status).toBe('VERIFIED');
    d.store.delete(1);
    expect(await verifyManifestAsync(d.manifest, ar)).toMatchObject({ status: 'MISSING_CHUNK', missing: [1] });
  });
  it('chunk keys come from the registry', () => {
    const d = dataset('projects', 3);
    expect(chunkKey(d.manifest.dataset.datasetId, 0).startsWith('ft:gov:v1:chunk:')).toBe(true);
  });
});

describe('commit-state machine DRAFT -> COMMITTED | ABANDONED', () => {
  const kinds = ['accounts', 'projects'] as const;
  const mkAll = (over: any = {}) => kinds.map(k => dataset(k, 40, 'ADMIN_INITIATED', 'job_abc12345', over[k] ?? cov()));
  const verifyAll = (ds: ReturnType<typeof mkAll>) => ds.map(d => verifyManifest(d.manifest, d.reader));
  const draft = () => { const j = startJob({ jobId: 'job_abc12345', createdAtUtc: T0, expectedDatasets: [...kinds] }); if (!j.ok) throw new Error(j.errors.join()); return j.value; };

  it('starts as DRAFT and a DRAFT is never presentable as committed evidence', () => {
    const j = draft();
    expect(j.state).toBe('DRAFT');
    expect(isPresentableAsCommittedEvidence(j)).toBe(false);
    expect(Object.isFrozen(j)).toBe(true);
  });
  it('commits only when every expected dataset has a manifest VERIFIED against its own hash', () => {
    const ds = mkAll(); const j = draft();
    const c = commitJob(j, ds.map(d => d.manifest), verifyAll(ds), T1);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.value.state).toBe('COMMITTED');
    expect(c.value.committedManifests).toEqual(ds.map(d => ({ datasetKind: d.manifest.dataset.datasetKind, manifestHash: d.manifest.manifestHash })).sort((a, b) => (a.datasetKind < b.datasetKind ? -1 : 1)));
    expect(isPresentableAsCommittedEvidence(c.value)).toBe(true);
    expect(j.state).toBe('DRAFT');                                  // original untouched
  });
  it.each([
    ['a missing chunk', (ds: any[]) => ds[1].store.delete(0), 'VERIFICATION_NOT_VERIFIED'],
    ['an altered chunk', (ds: any[]) => ds[0].store.set(0, (ds[0].store.get(0) as string).replace('P0', 'Q0')), 'VERIFICATION_NOT_VERIFIED'],
  ])('refuses to commit with %s', (_n, hurt, code) => {
    const ds = mkAll(); hurt(ds);
    const c = commitJob(draft(), ds.map(d => d.manifest), verifyAll(ds), T1);
    expect(c).toMatchObject({ ok: false });
    expect(!c.ok && c.errors).toContain(code);
  });
  it('refuses when an expected dataset has no manifest, has two, or the manifest belongs to another job', () => {
    const ds = mkAll();
    expect(commitJob(draft(), [ds[0].manifest], [verifyManifest(ds[0].manifest, ds[0].reader)], T1)).toMatchObject({ ok: false });
    expect(commitJob(draft(), [ds[0].manifest, ds[0].manifest], [verifyManifest(ds[0].manifest, ds[0].reader), verifyManifest(ds[0].manifest, ds[0].reader)], T1)).toMatchObject({ ok: false });
    const other = dataset('projects', 40, 'ADMIN_INITIATED', 'job_other9999');
    const c = commitJob(draft(), [ds[0].manifest, other.manifest], [verifyManifest(ds[0].manifest, ds[0].reader), verifyManifest(other.manifest, other.reader)], T1);
    expect(!c.ok && c.errors).toContain('MANIFEST_JOB_MISMATCH');
  });
  it('refuses a verification result that belongs to a different manifest', () => {
    const ds = mkAll(); const vs = verifyAll(ds);
    const c = commitJob(draft(), ds.map(d => d.manifest), [vs[1], vs[0]], T1);
    expect(!c.ok && c.errors).toContain('VERIFICATION_FOR_OTHER_MANIFEST');
  });
  it('refuses a forged verification result (status VERIFIED but wrong manifest hash)', () => {
    const ds = mkAll(); const vs = verifyAll(ds).map(v => ({ ...v, manifestHash: 'd'.repeat(64) }));
    expect(commitJob(draft(), ds.map(d => d.manifest), vs, T1)).toMatchObject({ ok: false });
  });
  it('refuses commit time before the job started', () => {
    const ds = mkAll();
    expect(commitJob(draft(), ds.map(d => d.manifest), verifyAll(ds), '2026-11-01T00:00:00.000Z')).toMatchObject({ ok: false });
  });
  it('terminal states cannot transition: COMMITTED cannot be abandoned or re-committed, ABANDONED cannot be committed', () => {
    const ds = mkAll(); const c = commitJob(draft(), ds.map(d => d.manifest), verifyAll(ds), T1);
    if (!c.ok) throw new Error('setup');
    expect(abandonJob(c.value, T1, 'CLEANUP')).toMatchObject({ ok: false });
    expect(commitJob(c.value, ds.map(d => d.manifest), verifyAll(ds), T1)).toMatchObject({ ok: false });
    const a = abandonJob(draft(), T1, 'COLLECTION_INTERRUPTED');
    expect(a.ok && a.value.state).toBe('ABANDONED');
    expect(a.ok && isPresentableAsCommittedEvidence(a.value)).toBe(false);
    expect(commitJob((a as any).value, ds.map(d => d.manifest), verifyAll(ds), T1)).toMatchObject({ ok: false });
    expect(abandonJob((a as any).value, T1, 'AGAIN')).toMatchObject({ ok: false });
  });
  it('abandon requires a reason code and a time not before the start', () => {
    expect(abandonJob(draft(), T1, '')).toMatchObject({ ok: false });
    expect(abandonJob(draft(), '2020-01-01T00:00:00.000Z', 'X_REASON')).toMatchObject({ ok: false });
    expect(abandonJob(draft(), T1, 'has space')).toMatchObject({ ok: false });
  });
  it('startJob validates input (kinds, duplicates, id)', () => {
    expect(startJob({ jobId: 'x', createdAtUtc: T0, expectedDatasets: ['projects'] }).ok).toBe(false);
    expect(startJob({ jobId: 'job_abc12345', createdAtUtc: 'x', expectedDatasets: ['projects'] }).ok).toBe(false);
    expect(startJob({ jobId: 'job_abc12345', createdAtUtc: T0, expectedDatasets: [] }).ok).toBe(false);
    expect(startJob({ jobId: 'job_abc12345', createdAtUtc: T0, expectedDatasets: ['projects', 'projects'] as any }).ok).toBe(false);
    expect(startJob({ jobId: 'job_abc12345', createdAtUtc: T0, expectedDatasets: ['bogus'] as any }).ok).toBe(false);
  });
  it('a committed job keeps each dataset\'s own coverage and context: a non-COMPLETE dataset can commit as stored evidence but stays non-COMPLETE', () => {
    const ds = mkAll({ projects: cov('PARTIAL') });
    const c = commitJob(draft(), ds.map(d => d.manifest), verifyAll(ds), T1);
    expect(c.ok).toBe(true);
    expect(ds[1].manifest.coverage.state).toBe('PARTIAL');
  });
  it('effectiveJobState derives the state from what is stored: no manifest set = DRAFT; verified full set = COMMITTED; any gap = DRAFT', () => {
    const ds = mkAll(); const j = draft();
    expect(effectiveJobState(j, [], [])).toBe('DRAFT');
    expect(effectiveJobState(j, [ds[0].manifest], verifyAll(ds).slice(0, 1))).toBe('DRAFT');
    expect(effectiveJobState(j, ds.map(d => d.manifest), verifyAll(ds))).toBe('COMMITTED');
    ds[0].store.delete(0);
    expect(effectiveJobState(j, ds.map(d => d.manifest), verifyAll(ds))).toBe('DRAFT');
  });
});

describe('LEGACY_SINGLE_VALUE compatibility', () => {
  const fx = JSON.parse(readFileSync(join(__dirname, '../../fixtures/legacy_compat/legacy_kv_state_4628a279.json'), 'utf8'));
  const key = 'ft:snapshot:governance:1796494736356';
  it('describes an existing stored snapshot without touching its value or any recorded hash', () => {
    const value = fx[key]; const before = canonicalJson(value);
    const pointer = fx['ft:snapshot:last:v1']; const chain = fx['ft:chain:v2:e:0000000000'];
    const d = describeLegacySingleValue({ snapshotKey: key, value, recordedCanonicalHash: pointer.canonicalHash, recordedChainSnapshotHash: chain.snapshotHash });
    expect(d.layout).toBe('LEGACY_SINGLE_VALUE');
    expect(d.recordedCanonicalHash).toBe(pointer.canonicalHash);
    expect(d.recordedChainSnapshotHash).toBe(chain.snapshotHash);
    expect(d.recordedCanonicalHash).toBe('4f38f5f3002d544dba544bb78ae49ed5856c0f4af55c053ff6204c2cd20cdd6b');
    expect(canonicalJson(value)).toBe(before);           // value byte-identical after the read
    expect(d.legacy).toBe(true);
    expect(d.sufficientForDecisions).toBe(false);
    expect(d.statement).toMatch(/legacy: completeness asserted by the earlier version, not verified/);
  });
  it('carries no recomputed hash that could be mistaken for the original', () => {
    const d = describeLegacySingleValue({ snapshotKey: key, value: fx[key], recordedCanonicalHash: null, recordedChainSnapshotHash: null });
    expect(d.recordedCanonicalHash).toBeNull();
    expect(Object.keys(d).sort()).toEqual(['layout', 'legacy', 'recordedCanonicalHash', 'recordedChainSnapshotHash', 'snapshotKey', 'statement', 'sufficientForDecisions', 'valueDigest']);
  });
  it('refuses a key that is not a legacy snapshot key and malformed hashes', () => {
    expect(() => describeLegacySingleValue({ snapshotKey: 'ft:gov:v1:chunk:x', value: {}, recordedCanonicalHash: null, recordedChainSnapshotHash: null })).toThrow();
    expect(() => describeLegacySingleValue({ snapshotKey: key, value: fx[key], recordedCanonicalHash: 'zz', recordedChainSnapshotHash: null })).toThrow();
  });
  it('classifyStoredDataset tells sharded manifests, legacy snapshots and unknown values apart', () => {
    expect(classifyStoredDataset(dataset('projects', 3).manifest)).toBe('SHARDED_MANIFEST');
    expect(classifyStoredDataset(fx[key])).toBe('LEGACY_SINGLE_VALUE');
    expect(classifyStoredDataset({ foo: 1 })).toBe('UNKNOWN');
    expect(classifyStoredDataset(null)).toBe('UNKNOWN');
  });
});
