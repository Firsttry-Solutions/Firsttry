/** Durable snapshot store adapter (R77 owner decision 3): fake KvStore, SYNTHETIC data and keys only, flag default OFF, create-only, tenant-scoped, integrity on read. BRANCH_PROVEN: no Forge storage was touched. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import { createKvConfigSnapshotStore, createSavedExtendedDatasetsSource, configSnapshotStoreEnabled } from '../../../src/infra/enterprise/configSnapshotStore';
import { KEY_FAMILIES, familyForKey, ttlFor, extendedDatasetKey, configSnapshotHeaderKey, configSnapshotPayloadKey } from '../../../src/domain/enterprise/storageKeys';
import { RETENTION_CLASS_OF_FAMILY } from '../../../src/domain/enterprise/retention';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { collectSnapshot, SNAPSHOT_COLLECTOR_FLAG } from '../../../src/domain/enterprise/writes/snapshotCollector';
import { loadAndVerifySnapshot, refKeyDigestOf, descriptorDigestOf } from '../../../src/domain/enterprise/writes/snapshotProvenance';
import { C9_POLICY, C9_SEED, C9_SNAPSHOT_ID } from '../../support/r77/governedFixtures.mts';

class CreateOnlyKv implements KvStore {
  m = new Map<string, unknown>(); sets: { key: string; ttl: unknown; failIfExists: boolean }[] = []; touched = 0; failGet = false;
  async get(k: string) { this.touched++; if (this.failGet) throw new Error('down'); await Promise.resolve(); return this.m.has(k) ? JSON.parse(JSON.stringify(this.m.get(k))) : undefined; }
  async set(k: string, v: unknown, o?: { ttl?: unknown; failIfExists?: boolean }) { this.touched++; await Promise.resolve(); if (o?.failIfExists && this.m.has(k)) throw Object.assign(new Error('key already exists'), { code: 'KEY_EXISTS' }); this.sets.push({ key: k, ttl: o?.ttl, failIfExists: !!o?.failIfExists }); this.m.set(k, JSON.parse(JSON.stringify(v))); }
  async delete(k: string) { this.m.delete(k); }
  async list(p: string) { return { keys: [...this.m.keys()].filter((k) => k.startsWith(p)).sort(), nextCursor: null }; }
}
const NOW = Date.parse('2026-12-10T10:00:00Z'); const T = 'tenant-A'; const SCOPE = scopeDigestOf(T);
const source = { async readDataset(id: string) { return id === 'fields' ? { status: 'OK' as const, value: { complete: true, collectedAtUtc: '2026-12-10T08:00:00Z', objects: [{ ref: 'C2_FIELD:field:customfield_10001', descriptor: { fieldId: 'customfield_10001' } }, { ref: 'C2_FIELD:field:customfield_10002', descriptor: { fieldId: 'customfield_10002' } }] } } : { status: 'NOT_FOUND' as const }; } };
const collect = (store: ReturnType<typeof createKvConfigSnapshotStore>, over: object = {}) => collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_1', snapshotId: C9_SNAPSHOT_ID, datasets: ['fields'], source, sink: store, signer: { seedHex: C9_SEED, generation: 1 }, ...over });
const reqsOf = (kv: CreateOnlyKv) => { const h = kv.m.get(configSnapshotHeaderKey(SCOPE.slice(0, 16), C9_SNAPSHOT_ID)) as any; return { header: h, requirements: h.datasets.map((d: any) => ({ datasetId: d.datasetId, objects: d.objects.map((o: any) => ({ ref: o.ref, descriptorDigest: o.descriptorDigest })) })) }; };
const verify = (store: ReturnType<typeof createKvConfigSnapshotStore>, kv: CreateOnlyKv, over: object = {}) => { const { header, requirements } = reqsOf(kv); return loadAndVerifySnapshot(store, { tenantId: T, snapshotId: C9_SNAPSHOT_ID, snapshotDigest: header.digest, nowMs: NOW, policy: C9_POLICY, requirements, ...over }); };

describe('registration: the CONFIG_SNAPSHOT family is in the key and retention registries', () => {
  it('prefix, raw-evidence 90-day TTL class, installation scope, retention map, family detection by key', () => {
    expect(KEY_FAMILIES.CONFIG_SNAPSHOT.prefix).toBe('ft:gov:v1:csnp:'); expect(KEY_FAMILIES.CONFIG_SNAPSHOT.ttlClass).toBe('RAW_90D'); expect(RETENTION_CLASS_OF_FAMILY.CONFIG_SNAPSHOT).toBe('RAW_EVIDENCE_CHUNKS');
    expect(ttlFor('CONFIG_SNAPSHOT')).toEqual({ unit: 'DAYS', value: 90 }); expect(familyForKey(configSnapshotHeaderKey('0123456789abcdef', C9_SNAPSHOT_ID))).toBe('CONFIG_SNAPSHOT'); expect(familyForKey(configSnapshotPayloadKey('0123456789abcdef', C9_SNAPSHOT_ID, 'a'.repeat(32)))).toBe('CONFIG_SNAPSHOT');
    expect(() => configSnapshotHeaderKey('x', C9_SNAPSHOT_ID)).toThrow(); expect(() => configSnapshotPayloadKey('0123456789abcdef', C9_SNAPSHOT_ID, 'zz')).toThrow();
  });
});

describe('flag default OFF', () => {
  it('only the exact string "true" enables; with the flag off nothing is read from or written to storage and every call is refused', async () => {
    expect(configSnapshotStoreEnabled({})).toBe(false); expect(configSnapshotStoreEnabled({ [SNAPSHOT_COLLECTOR_FLAG]: '1' })).toBe(false); expect(configSnapshotStoreEnabled({ [SNAPSHOT_COLLECTOR_FLAG]: 'true' })).toBe(true);
    const kv = new CreateOnlyKv(); const off = createKvConfigSnapshotStore(kv, false);
    expect(await off.get(SCOPE, C9_SNAPSHOT_ID)).toEqual({ status: 'FORBIDDEN' }); expect(await off.getPayload(SCOPE, C9_SNAPSHOT_ID, 'r')).toEqual({ status: 'FORBIDDEN' });
    expect(await off.putPayload(SCOPE, C9_SNAPSHOT_ID, 'r', { ref: 'r', descriptor: {} })).toBe('ERROR'); expect(kv.touched).toBe(0);
    expect(await collect(off)).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_UNAVAILABLE' }); expect(kv.touched).toBe(0);
  });
});

describe('collector -> durable store -> verifier (fake KV)', () => {
  it('every write is create-only, family-prefixed, tenant-scoped and carries the 90-day TTL; payloads first, header last; the verifier accepts the result', async () => {
    const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true); const r = await collect(store); expect(r).toMatchObject({ ok: true, restorable: true, objectsStored: 2 });
    expect(kv.sets).toHaveLength(4);   // two payloads, the header, then the listing entry expect(kv.sets.every((x) => x.failIfExists && JSON.stringify(x.ttl) === JSON.stringify(ttlFor('CONFIG_SNAPSHOT')) && x.key.startsWith(KEY_FAMILIES.CONFIG_SNAPSHOT.prefix) && familyForKey(x.key) === 'CONFIG_SNAPSHOT')).toBe(true);
    expect(kv.sets.map((x) => x.key.endsWith(':h'))).toEqual([false, false, true, false]); expect(kv.sets[3].key).toContain(':i:'); expect(kv.sets.every((x) => x.key.includes(SCOPE.slice(0, 16)))).toBe(true); expect(kv.sets.some((x) => x.key.includes('customfield'))).toBe(false);   // a ref is never in a key
    expect(await verify(store, kv)).toMatchObject({ ok: true, evidence: { provenance: 'SIGNED_TRUSTED', objectsMatched: 2 } });
  });
  it('a snapshot id, payload or header is never overwritten (create-only): a second collection under the same id is refused', async () => {
    const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true); await collect(store); const before = JSON.stringify([...kv.m]);
    expect(await collect(store)).toMatchObject({ ok: false, code: 'SNAPSHOT_ID_IN_USE' }); expect(JSON.stringify([...kv.m])).toBe(before);
  });
  it('tenant scoping: another installation scope never reads this snapshot', async () => {
    const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true); await collect(store); const other = scopeDigestOf('tenant-B');
    expect(await store.get(other, C9_SNAPSHOT_ID)).toEqual({ status: 'NOT_FOUND' }); expect(await store.getPayload(other, C9_SNAPSHOT_ID, 'C2_FIELD:field:customfield_10001')).toEqual({ status: 'NOT_FOUND' });
    expect(await loadAndVerifySnapshot(store, { tenantId: 'tenant-B', snapshotId: C9_SNAPSHOT_ID, snapshotDigest: 'a'.repeat(64), nowMs: NOW, policy: C9_POLICY, requirements: [] })).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
  });
  it('payload digest is verified on read against the sealed digest: an edit at rest, an edit with a recomputed stored digest, a deleted payload and a payload moved to another ref are all refused', async () => {
    const ref = 'C2_FIELD:field:customfield_10001'; const pk = configSnapshotPayloadKey(SCOPE.slice(0, 16), C9_SNAPSHOT_ID, refKeyDigestOf(ref));
    const mk = async () => { const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true); await collect(store); return { kv, store }; };
    const a = await mk(); a.kv.m.set(pk, { ...(a.kv.m.get(pk) as object), descriptor: { fieldId: 'customfield_99999' } }); expect(await a.store.getPayload(SCOPE, C9_SNAPSHOT_ID, ref)).toMatchObject({ status: 'ERROR' }); expect(await verify(a.store, a.kv)).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_UNAVAILABLE' });
    const b = await mk(); const evil = { fieldId: 'customfield_99999' }; b.kv.m.set(pk, { schema: 'ft.configSnapshotPayload@1', ref, descriptor: evil, descriptorDigest: descriptorDigestOf(SCOPE, ref, evil) }); expect(await verify(b.store, b.kv)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_DIGEST_MISMATCH', detail: ref });   // consistent at rest, but not the SEALED digest
    const c = await mk(); c.kv.m.delete(pk); expect(await verify(c.store, c.kv)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MISSING' });
    const d = await mk(); const other = configSnapshotPayloadKey(SCOPE.slice(0, 16), C9_SNAPSHOT_ID, refKeyDigestOf('C2_FIELD:field:customfield_10002')); d.kv.m.set(pk, d.kv.m.get(other)); expect(await d.store.getPayload(SCOPE, C9_SNAPSHOT_ID, ref)).toMatchObject({ status: 'ERROR' });
    const e = await mk(); e.kv.failGet = true; expect(await verify(e.store, e.kv)).toMatchObject({ ok: false });
  });
  it('defence in depth: the store itself refuses person data and mismatched ids even if a caller bypasses the collector', async () => {
    const kv = new CreateOnlyKv(); const store = createKvConfigSnapshotStore(kv, true);
    expect(await store.putPayload(SCOPE, C9_SNAPSHOT_ID, 'r1', { ref: 'r1', descriptor: { note: 'someone@example.com' } })).toBe('ERROR'); expect(await store.putPayload(SCOPE, C9_SNAPSHOT_ID, 'r1', { ref: 'other', descriptor: {} })).toBe('ERROR');
    expect(await store.putHeader(SCOPE, 'snap_00000000000000ff', { snapshotId: C9_SNAPSHOT_ID, tenantScope: SCOPE } as any)).toBe('ERROR'); expect(await store.putHeader(SCOPE, C9_SNAPSHOT_ID, { snapshotId: C9_SNAPSHOT_ID, tenantScope: scopeDigestOf('tenant-B') } as any)).toBe('ERROR'); expect(await store.putPayload('short', C9_SNAPSHOT_ID, 'r1', { ref: 'r1', descriptor: {} })).toBe('ERROR'); expect(kv.sets).toHaveLength(0);
  });
});

describe('source over the saved ft_collectExtendedDatasets_v1 results (reuse of the extended-datasets inventory)', () => {
  const saved = (id: string, state: string, items: object[], extra: object = {}) => ({ schema: 'ft.extended-dataset@1', collectedAtUtc: '2026-12-10T07:00:00Z', result: { id, state, reason: null, readCount: items.length, unreadable: 0, pagesRead: 1, retryAfterSeconds: null, items, missingScopes: [], ...extra } });
  it('maps stored results to a source (COMPLETE/PARTIAL), forbids NOT_PERMITTED, treats a missing or malformed record and the restore datasets as not found, and a collection of extended datasets is comparison material the verifier will not accept for restore', async () => {
    const kv = new CreateOnlyKv(); kv.m.set(extendedDatasetKey('workflows'), saved('workflows', 'COMPLETE', [{ i: '1', n: 'Software workflow', a: 5 }, { i: '2', n: 'Support workflow', a: 3 }])); kv.m.set(extendedDatasetKey('screens'), saved('screens', 'PARTIAL', [{ i: '9', n: 'Default screen' }])); kv.m.set(extendedDatasetKey('workflowSchemes'), saved('workflowSchemes', 'NOT_PERMITTED', [])); kv.m.set(extendedDatasetKey('screenSchemes'), { schema: 'junk' });
    const src = createSavedExtendedDatasetsSource(kv); expect(await src.readDataset('workflows')).toMatchObject({ status: 'OK', value: { complete: true, collectedAtUtc: '2026-12-10T07:00:00Z' } }); expect(await src.readDataset('screens')).toMatchObject({ status: 'OK', value: { complete: false } });
    expect(await src.readDataset('workflowSchemes')).toEqual({ status: 'FORBIDDEN' }); expect(await src.readDataset('screenSchemes')).toEqual({ status: 'NOT_FOUND' }); expect(await src.readDataset('fields')).toEqual({ status: 'NOT_FOUND' }); expect(await src.readDataset('issueTypeSchemes')).toEqual({ status: 'NOT_FOUND' });
    const store = createKvConfigSnapshotStore(kv, true); const r = await collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_ext', snapshotId: 'snap_00000000000000ee', datasets: ['workflows', 'screens', 'workflowSchemes', 'fields'], source: src, sink: store, signer: { seedHex: C9_SEED, generation: 1 } });
    expect(r).toMatchObject({ ok: true, coverage: { workflows: 'COMPLETE', screens: 'PARTIAL', workflowSchemes: 'NOT_PERMITTED', fields: 'UNKNOWN' }, collectedAtUtc: '2026-12-10T07:00:00Z', objectsStored: 3 });
    const h = [...kv.m.entries()].find(([k]) => k.endsWith(':h') && k.includes('snap_00000000000000ee'))![1] as any; expect(JSON.stringify(h)).not.toMatch(/Software workflow/);   // names live in payloads, not in the header
    const payloads = [...kv.m.entries()].filter(([k]) => k.includes('snap_00000000000000ee') && k.includes(':p:')); expect(payloads).toHaveLength(3); expect(JSON.stringify(payloads)).toMatch(/Software workflow/);
  });
});

describe('wired ONLY through the single flag-gated resolver module (default OFF; the shipped manifest is unchanged)', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  it('no module in src/ imports configSnapshotStore or snapshotCollector except the config-snapshots resolver module (and the domain/infra files themselves); the manifest holds exactly its three scopes; the flag is not set anywhere in the manifest', () => {
    const root = join(__dirname, '../../..'); const src = join(root, 'src');
    const offenders = walk(src).filter((p) => /\.(ts|tsx|js|mjs)$/.test(p) && !p.endsWith('/infra/enterprise/configSnapshotStore.ts') && !p.endsWith('/resolvers/enterprise/modules/configSnapshots.ts') && !p.endsWith('/infra/enterprise/snapshotJiraSource.ts') && !p.includes('/domain/enterprise/writes/') && /configSnapshotStore|snapshotCollector|createKvConfigSnapshotStore/.test(readFileSync(p, 'utf8')));
    expect(offenders).toEqual([]);
    const m = readFileSync(join(root, 'manifest.yml'), 'utf8'); expect(m).not.toMatch(/ENTERPRISE_SNAPSHOT_COLLECTOR|ENTERPRISE_HISTORICAL_RECOVERY/); expect(m.slice(m.indexOf('scopes:')).split('\n').filter((l) => /^\s+- (read|write|storage|manage|delete)/.test(l)).map((l) => l.trim())).toEqual(['- read:jira-user', '- read:jira-work', '- storage:app']);
  });
});
