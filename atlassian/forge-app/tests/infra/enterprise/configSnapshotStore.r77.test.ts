/** Durable snapshot store adapter (R77 owner decision 3): fake KvStore, SYNTHETIC data and keys only, flag default OFF, create-only, tenant-scoped, integrity on read. BRANCH_PROVEN: no Forge storage was touched. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import { createKvConfigSnapshotStore, createSavedExtendedDatasetsSource, configSnapshotStoreEnabled } from '../../../src/infra/enterprise/configSnapshotStore';
import { KEY_FAMILIES, familyForKey, ttlFor, extendedDatasetKey, configSnapshotHeaderKey, configSnapshotManifestKey, configSnapshotChunkKey, configSnapshotKeyPrefix } from '../../../src/domain/enterprise/storageKeys';
import { RETENTION_CLASS_OF_FAMILY } from '../../../src/domain/enterprise/retention';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { collectSnapshot, SNAPSHOT_COLLECTOR_FLAG } from '../../../src/domain/enterprise/writes/snapshotCollector';
import { canonicalJson, sha256Hex } from '../../../src/domain/enterprise/canonical';
import { datasetHashOf } from '../../../src/domain/enterprise/shardedEvidence';
import { payloadManifestDigestOf } from '../../../src/domain/enterprise/writes/snapshotPayloadChunks';
import { sealSnapshot } from '../../../src/domain/enterprise/writes/snapshotProvenance';
import { loadAndVerifySnapshot, descriptorDigestOf, SNAPSHOT_MAX_AGE_CEILING_MS } from '../../../src/domain/enterprise/writes/snapshotProvenance';
import { C9_POLICY, C9_SEED, C9_SNAPSHOT_ID } from '../../support/r77/governedFixtures.mts';
import { assertForgeKey, assertForgeValue, assertForgePrefix } from '../../support/r77/forgeKvsContract.mts';

class CreateOnlyKv implements KvStore {
  m = new Map<string, unknown>(); sets: { key: string; ttl: unknown; failIfExists: boolean }[] = []; touched = 0; failGet = false;
  async get(k: string) { assertForgeKey(k); this.touched++; if (this.failGet) throw new Error('down'); await Promise.resolve(); return this.m.has(k) ? JSON.parse(JSON.stringify(this.m.get(k))) : undefined; }
  async set(k: string, v: unknown, o?: { ttl?: unknown; failIfExists?: boolean }) { assertForgeKey(k); assertForgeValue(v); this.touched++; await Promise.resolve(); if (o?.failIfExists && this.m.has(k)) throw Object.assign(new Error('key already exists'), { code: 'KEY_EXISTS' }); this.sets.push({ key: k, ttl: o?.ttl, failIfExists: !!o?.failIfExists }); this.m.set(k, JSON.parse(JSON.stringify(v))); }
  async delete(k: string) { assertForgeKey(k); this.m.delete(k); }
  async list(p: string) { assertForgePrefix(p); return { keys: [...this.m.keys()].filter((k) => k.startsWith(p)).sort(), nextCursor: null }; }
}
const NOW = Date.parse('2026-12-10T10:00:00Z'); const T = 'tenant-A'; const SCOPE = scopeDigestOf(T);
const source = { async readDataset(id: string) { return id === 'fields' ? { status: 'OK' as const, value: { complete: true, collectedAtUtc: '2026-12-10T08:00:00Z', objects: [{ ref: 'C2_FIELD:field:customfield_10001', descriptor: { fieldId: 'customfield_10001' } }, { ref: 'C2_FIELD:field:customfield_10002', descriptor: { fieldId: 'customfield_10002' } }] } } : { status: 'NOT_FOUND' as const }; } };
const collect = (store: ReturnType<typeof createKvConfigSnapshotStore>, over: object = {}) => collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_1', snapshotId: C9_SNAPSHOT_ID, datasets: ['fields'], source, sink: store, signer: { seedHex: C9_SEED, generation: 1 }, ...over });
const reqsOf = (kv: CreateOnlyKv) => { const h = kv.m.get(configSnapshotHeaderKey(SCOPE.slice(0, 16), C9_SNAPSHOT_ID)) as any; return { header: h, requirements: h.datasets.map((d: any) => ({ datasetId: d.datasetId, objects: d.objects.map((o: any) => ({ ref: o.ref, descriptorDigest: o.descriptorDigest })) })) }; };
const verify = (store: ReturnType<typeof createKvConfigSnapshotStore>, kv: CreateOnlyKv, over: object = {}) => { const { header, requirements } = reqsOf(kv); return loadAndVerifySnapshot(store, { tenantId: T, snapshotId: C9_SNAPSHOT_ID, snapshotDigest: header.digest, nowMs: NOW, policy: C9_POLICY, requirements, ...over }); };

describe('registration: the CONFIG_SNAPSHOT family is in the key and retention registries', () => {
  it('prefix, raw-evidence 90-day TTL class, installation scope, retention map, family detection by key', () => {
    expect(KEY_FAMILIES.CONFIG_SNAPSHOT.prefix).toBe('ft:gov:v1:csnp:'); expect(KEY_FAMILIES.CONFIG_SNAPSHOT.ttlClass).toBe('RAW_90D'); expect(RETENTION_CLASS_OF_FAMILY.CONFIG_SNAPSHOT).toBe('RAW_EVIDENCE_CHUNKS');
    expect(ttlFor('CONFIG_SNAPSHOT')).toEqual({ unit: 'DAYS', value: 90 }); expect(familyForKey(configSnapshotHeaderKey('0123456789abcdef', C9_SNAPSHOT_ID))).toBe('CONFIG_SNAPSHOT'); expect(familyForKey(configSnapshotManifestKey('0123456789abcdef', C9_SNAPSHOT_ID))).toBe('CONFIG_SNAPSHOT'); expect(familyForKey(configSnapshotChunkKey('0123456789abcdef', C9_SNAPSHOT_ID, 3))).toBe('CONFIG_SNAPSHOT');
    expect(() => configSnapshotHeaderKey('x', C9_SNAPSHOT_ID)).toThrow(); expect(() => configSnapshotChunkKey('0123456789abcdef', C9_SNAPSHOT_ID, -1)).toThrow(); expect(() => configSnapshotManifestKey('zz', C9_SNAPSHOT_ID)).toThrow(); expect(configSnapshotChunkKey('0123456789abcdef', C9_SNAPSHOT_ID, 3).startsWith(configSnapshotKeyPrefix('0123456789abcdef', C9_SNAPSHOT_ID))).toBe(true);
  });
});

describe('flag default OFF', () => {
  it('only the exact string "true" enables; with the flag off nothing is read from or written to storage and every call is refused', async () => {
    expect(configSnapshotStoreEnabled({})).toBe(false); expect(configSnapshotStoreEnabled({ [SNAPSHOT_COLLECTOR_FLAG]: '1' })).toBe(false); expect(configSnapshotStoreEnabled({ [SNAPSHOT_COLLECTOR_FLAG]: 'true' })).toBe(true);
    const kv = new CreateOnlyKv(); const off = createKvConfigSnapshotStore(kv, false);
    expect(await off.get(SCOPE, C9_SNAPSHOT_ID)).toEqual({ status: 'FORBIDDEN' }); expect(await off.getPayload(SCOPE, C9_SNAPSHOT_ID, 'r')).toEqual({ status: 'FORBIDDEN' });
    expect(await off.putChunk(SCOPE, C9_SNAPSHOT_ID, 0, '{}')).toBe('ERROR'); expect(await off.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_DISABLED' }); expect(await off.purgeExpired(SCOPE, NOW)).toMatchObject({ status: 'DISABLED' }); expect(kv.touched).toBe(0);
    expect(await collect(off)).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_UNAVAILABLE' }); expect(kv.touched).toBe(0);
  });
});

const ref1 = 'C2_FIELD:field:customfield_10001';
const mk = async (over: object = {}) => { const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW); const r = await collect(store, over); return { kv, store, r }; };
const hk = () => configSnapshotHeaderKey(SCOPE.slice(0, 16), C9_SNAPSHOT_ID); const mkey = () => configSnapshotManifestKey(SCOPE.slice(0, 16), C9_SNAPSHOT_ID); const ck = (i: number) => configSnapshotChunkKey(SCOPE.slice(0, 16), C9_SNAPSHOT_ID, i);

describe('collector -> durable store -> verifier (fake KV)', () => {
  it('every write is create-only, family-prefixed, tenant-scoped and carries the 90-day TTL; chunks first, then the manifest, the header last; the verifier accepts the result', async () => {
    const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW); const r = await collect(store); expect(r).toMatchObject({ ok: true, restorable: true, objectsStored: 2, payload: { chunkCount: 1 } });
    expect(kv.sets).toHaveLength(4);   // one chunk, the manifest, the header, then the listing entry
    expect(kv.sets.every((x) => x.failIfExists && JSON.stringify(x.ttl) === JSON.stringify(ttlFor('CONFIG_SNAPSHOT')) && x.key.startsWith(KEY_FAMILIES.CONFIG_SNAPSHOT.prefix) && familyForKey(x.key) === 'CONFIG_SNAPSHOT')).toBe(true);
    expect(kv.sets.map((x) => x.key.endsWith(':c:0000000000') ? 'c' : x.key.endsWith(':m') ? 'm' : x.key.endsWith(':h') ? 'h' : 'i')).toEqual(['c', 'm', 'h', 'i']); expect(kv.sets[3].key).toContain(':i:'); expect(kv.sets.every((x) => x.key.includes(SCOPE.slice(0, 16)))).toBe(true); expect(kv.sets.some((x) => x.key.includes('customfield'))).toBe(false);   // a ref is never in a key
    expect(await verify(store, kv)).toMatchObject({ ok: true, evidence: { provenance: 'SIGNED_TRUSTED', objectsMatched: 2 } });
    const header = kv.m.get(hk()) as any; expect(header.payloadManifest.digest).toBe((kv.m.get(mkey()) as any).digest);   // the manifest digest is sealed into the signed header
    expect(typeof kv.m.get(ck(0))).toBe('string'); expect(Buffer.byteLength(kv.m.get(ck(0)) as string)).toBeLessThanOrEqual(192 * 1024);
  });
  it('READ-BACK: the whole payload set is loaded and verified (manifest, every chunk, every object) and returns the restorable descriptors', async () => {
    const { store } = await mk(); const rb = await store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW);
    expect(rb.ok).toBe(true); if ('code' in rb) throw new Error(rb.code); expect(rb.payloads.objectCount).toBe(2); expect(rb.payloads.byRef.get(ref1)).toEqual({ fieldId: 'customfield_10001' });
    expect(await store.getPayload(SCOPE, C9_SNAPSHOT_ID, ref1)).toEqual({ status: 'OK', value: { ref: ref1, descriptor: { fieldId: 'customfield_10001' } } }); expect(await store.getPayload(SCOPE, C9_SNAPSHOT_ID, 'C2_FIELD:field:customfield_77777')).toEqual({ status: 'NOT_FOUND' });
  });
  it('a snapshot id, chunk, manifest or header is never overwritten (create-only): a second collection under the same id is refused', async () => {
    const { kv, store } = await mk(); const before = JSON.stringify([...kv.m]);
    expect(await collect(store)).toMatchObject({ ok: false, code: 'SNAPSHOT_ID_IN_USE' }); expect(JSON.stringify([...kv.m])).toBe(before);
    expect(await store.putChunk(SCOPE, C9_SNAPSHOT_ID, 0, 'x')).toBe('EXISTS'); expect(await store.putManifest(SCOPE, C9_SNAPSHOT_ID, kv.m.get(mkey()) as any)).toBe('EXISTS');
  });
  it('tenant scoping: another installation scope never reads this snapshot', async () => {
    const { store } = await mk(); const other = scopeDigestOf('tenant-B');
    expect(await store.get(other, C9_SNAPSHOT_ID)).toEqual({ status: 'NOT_FOUND' }); expect(await store.getPayload(other, C9_SNAPSHOT_ID, ref1)).toEqual({ status: 'NOT_FOUND' }); expect(await store.readBack(other, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
    expect(await loadAndVerifySnapshot(store, { tenantId: 'tenant-B', snapshotId: C9_SNAPSHOT_ID, snapshotDigest: 'a'.repeat(64), nowMs: NOW, policy: C9_POLICY, requirements: [] })).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
  });
  it('defence in depth: the store itself refuses person data, mismatched ids and oversize values even if a caller bypasses the collector', async () => {
    const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW);
    expect(await store.putManifest(SCOPE, C9_SNAPSHOT_ID, { snapshotId: C9_SNAPSHOT_ID, tenantScope: SCOPE, note: 'someone@example.com' } as any)).toBe('ERROR'); expect(await store.putManifest(SCOPE, 'snap_00000000000000ff', { snapshotId: C9_SNAPSHOT_ID, tenantScope: SCOPE } as any)).toBe('ERROR');
    expect(await store.putChunk(SCOPE, C9_SNAPSHOT_ID, 0, 'x'.repeat(192 * 1024 + 1))).toBe('ERROR'); expect(await store.putChunk(SCOPE, C9_SNAPSHOT_ID, -1, 'x')).toBe('ERROR'); expect(await store.putChunk('short', C9_SNAPSHOT_ID, 0, 'x')).toBe('ERROR');
    expect(await store.putHeader(SCOPE, 'snap_00000000000000ff', { snapshotId: C9_SNAPSHOT_ID, tenantScope: SCOPE } as any)).toBe('ERROR'); expect(await store.putHeader(SCOPE, C9_SNAPSHOT_ID, { snapshotId: C9_SNAPSHOT_ID, tenantScope: scopeDigestOf('tenant-B') } as any)).toBe('ERROR'); expect(kv.sets).toHaveLength(0);
  });
});

describe('NEGATIVE CONTROLS: every kind of damage to the stored payload set is refused with its own typed code, and nothing damaged is ever returned', () => {
  const flip = (t: string): string => { const i = Math.floor(t.length / 2); return t.slice(0, i) + (t[i] === 'a' ? 'b' : 'a') + t.slice(i + 1); };
  it('tamper ONE BYTE of a chunk -> CHUNK_DIGEST_MISMATCH; truncate a chunk -> CHUNK_TRUNCATED; delete a chunk -> CHUNK_MISSING; swap a chunk for another snapshot\'s -> refused', async () => {
    const a = await mk(); a.kv.m.set(ck(0), flip(a.kv.m.get(ck(0)) as string)); expect(await a.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH', detail: '0' });
    expect(await a.store.getPayload(SCOPE, C9_SNAPSHOT_ID, ref1)).toMatchObject({ status: 'ERROR' }); expect(await verify(a.store, a.kv)).toMatchObject({ ok: false });
    const b = await mk(); const t = b.kv.m.get(ck(0)) as string; b.kv.m.set(ck(0), t.slice(0, t.length - 7)); expect(await b.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_TRUNCATED' });
    const c = await mk(); c.kv.m.delete(ck(0)); expect(await c.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_MISSING' }); expect(await c.store.getPayload(SCOPE, C9_SNAPSHOT_ID, ref1)).toEqual({ status: 'NOT_FOUND' }); expect(await verify(c.store, c.kv)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MISSING' });
    const d = await mk(); d.kv.m.set(ck(0), 'not json at all'.padEnd((d.kv.m.get(ck(0)) as string).length, ' ')); expect(await d.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH' });
  });
  it('a payload edited AND its stored digest and the chunk hash recomputed (a consistent forgery of chunk + manifest) is still refused: the manifest digest is sealed in the signed header', async () => {
    const m = await mk(); const evil = { fieldId: 'customfield_99999' }; const mani = m.kv.m.get(mkey()) as any; const text = m.kv.m.get(ck(0)) as string; const env = JSON.parse(text);
    env.items[0] = { ref: ref1, descriptor: evil, descriptorDigest: descriptorDigestOf(SCOPE, ref1, evil) }; const forged = canonicalJson(env); const ref = { ...mani.chunks[0], byteLength: Buffer.byteLength(forged), sha256: sha256Hex(forged) };
    const body = { ...mani, chunks: [ref], totalBytes: ref.byteLength, datasetHash: datasetHashOf([ref]) }; delete body.digest; const forgedManifest = { ...body, digest: payloadManifestDigestOf(body) };
    m.kv.m.set(ck(0), forged); m.kv.m.set(mkey(), forgedManifest);
    expect(await m.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MANIFEST_DIGEST_MISMATCH', detail: 'NOT_THE_SEALED_MANIFEST' });
    expect(await verify(m.store, m.kv)).toMatchObject({ ok: false });
  });
  it('a manifest edited (count, chunk hash, dataset hash), removed, or a header without a manifest reference -> typed refusals; the payload is never returned', async () => {
    const a = await mk(); a.kv.m.set(mkey(), { ...(a.kv.m.get(mkey()) as object), objectCount: 99 }); expect(await a.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MANIFEST_MALFORMED' });
    const b = await mk(); const m = b.kv.m.get(mkey()) as any; b.kv.m.set(mkey(), { ...m, datasetHash: 'f'.repeat(64) }); expect(await b.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MANIFEST_DIGEST_MISMATCH' });
    const c = await mk(); c.kv.m.delete(mkey()); expect(await c.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MANIFEST_MISSING' }); expect(await c.store.getPayload(SCOPE, C9_SNAPSHOT_ID, ref1)).toEqual({ status: 'NOT_FOUND' });
    const d = await mk(); const h = d.kv.m.get(hk()) as any; const { payloadManifest, ...rest } = h; void payloadManifest; d.kv.m.set(hk(), rest); expect(await d.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_DIGEST_MISMATCH' });   // removing the sealed reference breaks the header digest
  });
  it('a header altered at rest -> SNAPSHOT_DIGEST_MISMATCH; a header of another tenant planted under this key -> SNAPSHOT_CROSS_TENANT; the digest-only record (no payload manifest) is not a backup', async () => {
    const a = await mk(); a.kv.m.set(hk(), { ...(a.kv.m.get(hk()) as object), collectedAtUtc: '2026-12-10T09:59:00Z' }); expect(await a.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_DIGEST_MISMATCH' });
    const b = await mk(); b.kv.m.set(hk(), { ...(b.kv.m.get(hk()) as object), tenantScope: scopeDigestOf('tenant-B') }); expect(await b.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_CROSS_TENANT' });
    const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW); const sealed = sealSnapshot({ tenantId: T, environment: 'staging', snapshotId: C9_SNAPSHOT_ID, collectedAtUtc: '2026-12-10T08:00:00Z', runId: 'run_1', datasets: [{ datasetId: 'fields', coverage: 'COMPLETE', objectCount: 1, objects: [{ ref: ref1, descriptorDigest: descriptorDigestOf(SCOPE, ref1, { fieldId: 'customfield_10001' }), dependsOn: [] }] }] }, { seedHex: C9_SEED, generation: 1 });
    if (!sealed.ok) throw new Error(sealed.code); expect(await store.putHeader(SCOPE, C9_SNAPSHOT_ID, sealed.record)).toBe('CREATED');
    expect(await store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MANIFEST_MISSING' }); expect(await store.getPayload(SCOPE, C9_SNAPSHOT_ID, ref1)).toEqual({ status: 'NOT_FOUND' });
  });
  it('storage failure is UNAVAILABLE, never "assume fine"; a store without a clock treats every snapshot as beyond retention (fail closed)', async () => {
    const e = await mk(); e.kv.failGet = true; expect(await e.store.readBack(SCOPE, C9_SNAPSHOT_ID, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_UNAVAILABLE' });
    const f = await mk(); const noClock = createKvConfigSnapshotStore(f.kv, true); expect(await noClock.getPayload(SCOPE, C9_SNAPSHOT_ID, ref1)).toMatchObject({ status: 'ERROR' });
  });
});

describe('RETENTION is enforced by the store, not only by the platform TTL', () => {
  it('reading beyond the 90-day ceiling is refused; purgeExpired deletes EVERY key of an expired snapshot (header, manifest, chunks, listing entry) and leaves a fresh one untouched', async () => {
    const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW);
    await collect(store); const OLD = 'snap_00000000000000aa'; const oldCollected = new Date(NOW - SNAPSHOT_MAX_AGE_CEILING_MS - 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const oldSource = { async readDataset() { return { status: 'OK' as const, value: { complete: true, collectedAtUtc: oldCollected, objects: [{ ref: ref1, descriptor: { fieldId: 'customfield_10001' } }] } }; } };
    expect(await collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_old', snapshotId: OLD, datasets: ['fields'], source: oldSource, sink: store, signer: { seedHex: C9_SEED, generation: 1 } })).toMatchObject({ ok: true });
    expect(await store.readBack(SCOPE, OLD, NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_BEYOND_RETENTION_CEILING' }); expect(await store.getPayload(SCOPE, OLD, ref1)).toMatchObject({ status: 'ERROR' });
    const oldKeys = () => [...kv.m.keys()].filter((k) => k.startsWith(configSnapshotKeyPrefix(SCOPE.slice(0, 16), OLD)) || k.endsWith(`:i:${OLD}`)); expect(oldKeys().length).toBe(4);
    const r = await store.purgeExpired(SCOPE, NOW); expect(r).toMatchObject({ status: 'OK', deletedSnapshots: 1, deletedKeys: 4, remaining: 1 }); expect(oldKeys()).toEqual([]);
    expect(kv.m.has(hk())).toBe(true); expect(await verify(store, kv)).toMatchObject({ ok: true }); expect(await store.purgeExpired(SCOPE, NOW)).toMatchObject({ status: 'OK', deletedSnapshots: 0 });
  });
  it('purge is tenant-scoped: another installation\'s expired snapshot is not touched, and an unreadable listing entry is never deleted by guesswork', async () => {
    const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW); await collect(store); const before = kv.m.size;
    expect(await store.purgeExpired(scopeDigestOf('tenant-B'), NOW + 400 * 86_400_000)).toMatchObject({ status: 'OK', deletedSnapshots: 0 }); expect(kv.m.size).toBe(before);
    kv.m.set(`${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${SCOPE.slice(0, 16)}:i:snap_00000000000000bb`, { junk: true }); expect(await store.purgeExpired(SCOPE, NOW)).toMatchObject({ status: 'OK', deletedSnapshots: 0, remaining: 2 });
  });
});

describe('SIZE LIMITS and CHUNKING', () => {
  it('many objects pack into several chunks, each at most 192 KiB, every chunk hashed in the manifest; the payload set reads back identically', async () => {
    const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW);
    const objs = Array.from({ length: 450 }, (_, i) => ({ ref: `C2_FIELD:field:customfield_${20000 + i}`, descriptor: { fieldId: `customfield_${20000 + i}`, pad: 'x'.repeat(30_000) } }));
    const src = { async readDataset() { return { status: 'OK' as const, value: { complete: true, collectedAtUtc: '2026-12-10T08:00:00Z', objects: objs } }; } };
    const r = await collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_big', snapshotId: 'snap_00000000000000cc', datasets: ['fields'], source: src, sink: store, signer: { seedHex: C9_SEED, generation: 1 } });
    expect(r).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_TOO_LARGE' }); expect([...kv.m.keys()].filter((k) => k.includes('snap_00000000000000cc'))).toEqual([]);   // over the chunk limit: nothing is stored, no header, never a silently shortened snapshot
    const mid = objs.slice(0, 120).map((o) => ({ ...o, descriptor: { ...o.descriptor, pad: 'y'.repeat(20_000) } })); const src2 = { async readDataset() { return { status: 'OK' as const, value: { complete: true, collectedAtUtc: '2026-12-10T08:00:00Z', objects: mid } }; } };
    const r2 = await collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_mid', snapshotId: 'snap_00000000000000dd', datasets: ['fields'], source: src2, sink: store, signer: { seedHex: C9_SEED, generation: 1 } });
    expect(r2).toMatchObject({ ok: true, objectsStored: 120 }); if (!r2.ok) throw new Error('x'); expect(r2.payload.chunkCount).toBeGreaterThan(10);
    const chunks = [...kv.m.entries()].filter(([k]) => k.includes('snap_00000000000000dd') && k.includes(':c:')); expect(chunks).toHaveLength(r2.payload.chunkCount); expect(chunks.every(([, v]) => Buffer.byteLength(v as string) <= 192 * 1024)).toBe(true);
    const rb = await store.readBack(SCOPE, 'snap_00000000000000dd', NOW); expect(rb.ok && rb.payloads.objectCount).toBe(120);
    const flipped = chunks[5][1] as string; kv.m.set(chunks[5][0], flipped.slice(0, 100) + (flipped[100] === 'a' ? 'b' : 'a') + flipped.slice(101)); expect(await createKvConfigSnapshotStore(kv, true, () => NOW).readBack(SCOPE, 'snap_00000000000000dd', NOW)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH', detail: '5' });   // a fresh store instance: a verified read-back is cached only within one instance (one invocation)
  });
  it('one descriptor over the per-object limit is left out and its dataset is PARTIAL (it can then never be restored from); the rest is stored', async () => {
    const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW);
    const src = { async readDataset() { return { status: 'OK' as const, value: { complete: true, collectedAtUtc: '2026-12-10T08:00:00Z', objects: [{ ref: ref1, descriptor: { fieldId: 'customfield_10001' } }, { ref: 'C2_FIELD:field:customfield_10002', descriptor: { fieldId: 'customfield_10002', pad: 'z'.repeat(40_000) } }] } }; } };
    expect(await collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_1', snapshotId: C9_SNAPSHOT_ID, datasets: ['fields'], source: src, sink: store, signer: { seedHex: C9_SEED, generation: 1 } })).toMatchObject({ ok: true, objectsStored: 1, coverage: { fields: 'PARTIAL' } });
  });
});

describe('source over the saved ft_collectExtendedDatasets_v1 results (reuse of the extended-datasets inventory)', () => {
  const saved = (id: string, state: string, items: object[], extra: object = {}) => ({ schema: 'ft.extended-dataset@1', collectedAtUtc: '2026-12-10T07:00:00Z', result: { id, state, reason: null, readCount: items.length, unreadable: 0, pagesRead: 1, retryAfterSeconds: null, items, missingScopes: [], ...extra } });
  it('maps stored results to a source (COMPLETE/PARTIAL), forbids NOT_PERMITTED, treats a missing or malformed record and the restore datasets as not found, and a collection of extended datasets is comparison material the verifier will not accept for restore', async () => {
    const kv = new CreateOnlyKv(); kv.m.set(extendedDatasetKey('workflows'), saved('workflows', 'COMPLETE', [{ i: '1', n: 'Software workflow', a: 5 }, { i: '2', n: 'Support workflow', a: 3 }])); kv.m.set(extendedDatasetKey('screens'), saved('screens', 'PARTIAL', [{ i: '9', n: 'Default screen' }])); kv.m.set(extendedDatasetKey('workflowSchemes'), saved('workflowSchemes', 'NOT_PERMITTED', [])); kv.m.set(extendedDatasetKey('screenSchemes'), { schema: 'junk' });
    const src = createSavedExtendedDatasetsSource(kv); expect(await src.readDataset('workflows')).toMatchObject({ status: 'OK', value: { complete: true, collectedAtUtc: '2026-12-10T07:00:00Z' } }); expect(await src.readDataset('screens')).toMatchObject({ status: 'OK', value: { complete: false } });
    expect(await src.readDataset('workflowSchemes')).toEqual({ status: 'FORBIDDEN' }); expect(await src.readDataset('screenSchemes')).toEqual({ status: 'NOT_FOUND' }); expect(await src.readDataset('fields')).toEqual({ status: 'NOT_FOUND' }); expect(await src.readDataset('issueTypeSchemes')).toEqual({ status: 'NOT_FOUND' });
    const store = createKvConfigSnapshotStore(kv, true, () => NOW); const r = await collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_ext', snapshotId: 'snap_00000000000000ee', datasets: ['workflows', 'screens', 'workflowSchemes', 'fields'], source: src, sink: store, signer: { seedHex: C9_SEED, generation: 1 } });
    expect(r).toMatchObject({ ok: true, coverage: { workflows: 'COMPLETE', screens: 'PARTIAL', workflowSchemes: 'NOT_PERMITTED', fields: 'UNKNOWN' }, collectedAtUtc: '2026-12-10T07:00:00Z', objectsStored: 3 });
    const h = [...kv.m.entries()].find(([k]) => k.endsWith(':h') && k.includes('snap_00000000000000ee'))![1] as any; expect(JSON.stringify(h)).not.toMatch(/Software workflow/);   // names live in payloads, not in the header
    const payloads = [...kv.m.entries()].filter(([k]) => k.includes('snap_00000000000000ee') && k.includes(':c:')); expect(payloads).toHaveLength(1); expect(JSON.stringify(payloads)).toMatch(/Software workflow/);
  });
});

describe('wired ONLY through the single flag-gated resolver module (default OFF; the shipped manifest is unchanged)', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  it('no module in src/ imports configSnapshotStore or snapshotCollector except the config-snapshots resolver module (and the domain/infra files themselves); the manifest holds exactly its three scopes; the flag is not set anywhere in the manifest', () => {
    const root = join(__dirname, '../../..'); const src = join(root, 'src');
    const offenders = walk(src).filter((p) => /\.(ts|tsx|js|mjs)$/.test(p) && !p.endsWith('/infra/enterprise/configSnapshotStore.ts') && !p.endsWith('/resolvers/enterprise/modules/configSnapshots.ts') && !p.endsWith('/resolvers/enterprise/modules/opsBackup.ts') && !p.endsWith('/infra/enterprise/scheduledBackup.ts') && !p.endsWith('/infra/enterprise/liveFieldsSource.ts') && !p.endsWith('/infra/enterprise/snapshotJiraSource.ts') && !p.includes('/domain/enterprise/writes/') && /configSnapshotStore|snapshotCollector|createKvConfigSnapshotStore/.test(readFileSync(p, 'utf8')));
    expect(offenders).toEqual([]);
    const m = readFileSync(join(root, 'manifest.yml'), 'utf8'); expect(m).not.toMatch(/ENTERPRISE_SNAPSHOT_COLLECTOR|ENTERPRISE_HISTORICAL_RECOVERY/); expect(m.slice(m.indexOf('scopes:')).split('\n').filter((l) => /^\s+- (read|write|storage|manage|delete)/.test(l)).map((l) => l.trim())).toEqual(['- read:jira-user', '- read:jira-work', '- storage:app']);
  });
});
