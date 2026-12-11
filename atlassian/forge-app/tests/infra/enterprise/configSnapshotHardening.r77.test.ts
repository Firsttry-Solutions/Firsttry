/**
 * R77 snapshot HARDENING (docs/enterprise/WRITE_CAPABILITY_CONFIG_RESTORE_R77.md 1e): interrupted collection, orphan cleanup, quota under concurrency, manifest publication order, chunk integrity over a MULTI-chunk set and the practical
 * Forge execution limits (write budget, read budget, chunk ceiling). Fake KV and fake Jira transport, SYNTHETIC data only, reusing the production store and collector (no second engine). BRANCH_PROVEN: no Forge storage was touched.
 * What the fakes assume about the platform (create-only writes are atomic; list is complete) is UNVERIFIED against real Forge storage: two negative controls below show what breaks when it does not hold.
 */
import { describe, it, expect } from 'vitest';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import type { HttpResponseLike } from '../../../src/domain/enterprise/collection/quotaGovernor';
import { MAX_STORED_SNAPSHOTS, SNAPSHOT_ORPHAN_GRACE_MS, createKvConfigSnapshotStore } from '../../../src/infra/enterprise/configSnapshotStore';
import { createConfigSnapshotsModule, WRITE_DEADLINE_MS, READ_DEADLINE_MS, type SnapshotTrust } from '../../../src/resolvers/enterprise/modules/configSnapshots';
import type { EnterpriseCall } from '../../../src/resolvers/enterprise/registry';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { collectSnapshot } from '../../../src/domain/enterprise/writes/snapshotCollector';
import { loadAndVerifySnapshot, SNAPSHOT_MAX_AGE_CEILING_MS } from '../../../src/domain/enterprise/writes/snapshotProvenance';
import { SNAPSHOT_MAX_PAYLOAD_CHUNKS } from '../../../src/domain/enterprise/writes/snapshotPayloadChunks';
import { CHUNK_BYTE_BUDGET } from '../../../src/domain/enterprise/shardedEvidence';
import { configSnapshotChunkKey, configSnapshotHeaderKey, configSnapshotManifestKey, configSnapshotSlotKey, configSnapshotIndexKey, extendedDatasetKey } from '../../../src/domain/enterprise/storageKeys';
import { C9_POLICY, C9_SEED, C9_SNAPSHOT_ID } from '../../support/r77/governedFixtures.mts';
import { assertForgeKey, assertForgeValue, assertForgePrefix } from '../../support/r77/forgeKvsContract.mts';

/** Fake KV with create-only semantics (atomic, like the existing fakes), an operation log, and a CRASH switch: after `crashAfterSets` successful writes the process is dead and every further call (including a rollback) throws. */
class Kv implements KvStore {
  m = new Map<string, unknown>(); sets = 0; crashAfterSets = Infinity; dead = false; log: string[] = []; units = { write: 0, read: 0 };
  protected chk(): void { if (this.dead) throw new Error('PROCESS_DEAD'); }
  protected unitsOf(v: unknown): number { const n = typeof v === 'string' ? Buffer.byteLength(v) : Buffer.byteLength(JSON.stringify(v ?? null)); return Math.max(1, Math.ceil(n / 10_000)); }   // Forge counts request size rounded UP to 10 KB (10_000 here: the conservative reading)
  async get(k: string) { this.chk(); assertForgeKey(k); await Promise.resolve(); const v = this.m.get(k); this.units.read += this.unitsOf(v); return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  async set(k: string, v: unknown, o?: { failIfExists?: boolean }) {
    this.chk(); assertForgeKey(k); assertForgeValue(v); await Promise.resolve();
    if (o?.failIfExists && this.m.has(k)) throw Object.assign(new Error('key already exists'), { code: 'KEY_EXISTS' });
    if (this.sets >= this.crashAfterSets) { this.dead = true; throw new Error('PROCESS_DEAD'); }
    this.sets += 1; this.units.write += this.unitsOf(v); this.log.push(k); this.m.set(k, JSON.parse(JSON.stringify(v)));
  }
  async delete(k: string) { this.chk(); assertForgeKey(k); this.m.delete(k); }
  async list(p: string) { this.chk(); assertForgePrefix(p); return { keys: [...this.m.keys()].filter((k) => k.startsWith(p)).sort(), nextCursor: null }; }
  revive() { this.dead = false; this.crashAfterSets = Infinity; this.sets = 0; }
}
/** A KV whose create-only write is NOT atomic (check, yield, write): the platform behaviour the quota must not silently depend on if it is real. Used only as a negative control. */
class NonAtomicKv extends Kv {
  override async set(k: string, v: unknown, o?: { failIfExists?: boolean }) { this.chk(); assertForgeKey(k); assertForgeValue(v); const exists = this.m.has(k); await Promise.resolve(); await Promise.resolve(); if (o?.failIfExists && exists) throw Object.assign(new Error('key already exists'), { code: 'KEY_EXISTS' }); this.sets += 1; this.m.set(k, JSON.parse(JSON.stringify(v))); }
}
const keysOf = (kv: Kv, part: string) => [...kv.m.keys()].filter((k) => k.includes(part));
const NOW0 = Date.parse('2026-12-10T10:00:00Z'); const T = 'tenant-A'; const SCOPE = scopeDigestOf(T); const S16 = SCOPE.slice(0, 16);
const SNAP = (n: number) => `snap_${String(n).padStart(32, '0')}`;
const sign = { seedHex: C9_SEED, generation: 1 };

/** Store-level collection with a synthetic source of `n` descriptors of `pad` bytes: 6 x 30 KB make about 1 chunk, so n=18 gives at least 3 chunks. */
const objsOf = (n: number, pad: number) => Array.from({ length: n }, (_, i) => ({ ref: `C2_FIELD:field:customfield_${20000 + i}`, descriptor: { fieldId: `customfield_${20000 + i}`, pad: String.fromCharCode(97 + (i % 26)).repeat(pad) } }));
const srcOf = (objs: ReturnType<typeof objsOf>) => ({ async readDataset() { return { status: 'OK' as const, value: { complete: true, collectedAtUtc: '2026-12-10T08:00:00Z', objects: objs } }; } });
const collectDirect = (store: ReturnType<typeof createKvConfigSnapshotStore>, objs: ReturnType<typeof objsOf>, id = SNAP(1), over: object = {}) => collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_h', snapshotId: id, datasets: ['fields'], source: srcOf(objs), sink: store, signer: sign, ...over });
const chunkKeys = (kv: Kv, id: string) => [...kv.m.keys()].filter((k) => k.includes(id) && k.includes(':c:')).sort();

/** Module-level harness (the real resolver module over the fake KV). */
const res = (status: number, body: unknown): HttpResponseLike => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body });
const PS = '/rest/api/3/permissionscheme?expand=permissions';
const jira = () => { const s: Record<string, HttpResponseLike> = { [PS]: res(200, { permissionSchemes: [{ id: 10000, permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'team-a' } }] }] }), '/rest/api/3/project/search?startAt=0&maxResults=50': res(200, { values: [], isLast: true }) }; return { async get(p: string) { return s[p] ?? res(404, {}); } }; };
const ON = { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging' };
const trusted: SnapshotTrust = { policy: C9_POLICY, signer: sign };
const mod = (trust: SnapshotTrust = trusted) => createConfigSnapshotsModule({ readPort: () => jira(), trust: () => trust });
const callFor = (kv: Kv, key: string, o: { now?: number | (() => number); env?: Record<string, string | undefined> } = {}): EnterpriseCall => ({
  key, capability: 'COLLECT' as never, verifier: null, attribution: null,
  deps: { kv, clock: { nowMs: () => (typeof o.now === 'function' ? o.now() : o.now ?? NOW0) }, flagEnv: () => o.env ?? ON } as never,
  auth: { tenantId: T } as never, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' } as never,
});
const run = (m: ReturnType<typeof mod>, key: string, payload: unknown, kv: Kv, o: Parameters<typeof callFor>[2] = {}) => (m.resolvers[key] as (r: unknown, c: EnterpriseCall) => Promise<any>)({ payload }, callFor(kv, key, o));
const COLLECT = 'ft_collectConfigSnapshot_v1', LIST = 'ft_listConfigSnapshots_v1', VERIFY = 'ft_verifyConfigSnapshot_v1';
const collect = (m: ReturnType<typeof mod>, kv: Kv, id: string, o: Parameters<typeof callFor>[2] = {}, datasets: string[] = ['permissionSchemes']) => run(m, COLLECT, { clientRequestId: id, datasets }, kv, o);
const headers = (kv: Kv) => [...kv.m.keys()].filter((k) => k.endsWith(':h')).length;
const slots = (kv: Kv) => [...kv.m.keys()].filter((k) => k.includes(':q:')).length;
/** Several saved extended-dataset items (ids, names and counts only) make a multi-chunk payload through the real module without any Jira read. */
const seedWorkflows = (kv: Kv, n: number, pad: number) => { kv.m.set(extendedDatasetKey('workflows'), { schema: 'ft.extended-dataset@1', collectedAtUtc: '2026-12-10T07:00:00Z', result: { id: 'workflows', state: 'COMPLETE', reason: null, readCount: n, unreadable: 0, pagesRead: 1, retryAfterSeconds: null, items: Array.from({ length: n }, (_, i) => ({ i: String(i), n: `${String.fromCharCode(97 + (i % 26))}`.repeat(pad), a: i })), missingScopes: [] } }); };

describe('INTERRUPTED COLLECTION: a process that dies between any two writes leaves nothing visible, nothing verifiable and nothing restorable', () => {
  it('crash after k writes, k = 0 .. chunks+1 (before the header): no header, not listed, not readable, refused by the verifier; only unreferenced chunks/manifest remain; with the header written but the listing entry lost the snapshot is complete and verifiable by id', async () => {
    const objs = objsOf(18, 30_000); let chunks = 0;
    { const kv = new Kv(); const r = await collectDirect(createKvConfigSnapshotStore(kv, true, () => NOW0), objs); expect(r).toMatchObject({ ok: true }); if (!r.ok) throw new Error(r.code); chunks = r.payload.chunkCount; expect(chunks).toBeGreaterThanOrEqual(3); }
    for (let k = 0; k <= chunks + 1; k += 1) {
      const kv = new Kv(); kv.crashAfterSets = k; const store = createKvConfigSnapshotStore(kv, true, () => NOW0);
      expect(await collectDirect(store, objs), `k=${k}`).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_UNAVAILABLE' });
      kv.revive(); const fresh = createKvConfigSnapshotStore(kv, true, () => NOW0);   // the next invocation
      expect(kv.m.has(configSnapshotHeaderKey(S16, SNAP(1))), `header k=${k}`).toBe(false); expect([...kv.m.keys()].length, `orphans k=${k}`).toBe(k);
      expect(await fresh.get(SCOPE, SNAP(1))).toEqual({ status: 'NOT_FOUND' }); expect(await fresh.getPayload(SCOPE, SNAP(1), objs[0].ref)).toEqual({ status: 'NOT_FOUND' });
      expect(await fresh.readBack(SCOPE, SNAP(1), NOW0)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); expect((await fresh.list(SCOPE)).entries).toEqual([]);
      expect(await loadAndVerifySnapshot(fresh, { tenantId: T, snapshotId: SNAP(1), snapshotDigest: 'a'.repeat(64), nowMs: NOW0, policy: C9_POLICY, requirements: [] })).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
    }
    const kv = new Kv(); kv.crashAfterSets = chunks + 2; const store = createKvConfigSnapshotStore(kv, true, () => NOW0);   // header written, the listing entry is the write that dies
    expect(await collectDirect(store, objs)).toMatchObject({ ok: true }); expect(store.unlistedSnapshots()).toBe(1); kv.revive();
    const fresh = createKvConfigSnapshotStore(kv, true, () => NOW0); expect((await fresh.list(SCOPE)).entries).toEqual([]); expect(await fresh.readBack(SCOPE, SNAP(1), NOW0)).toMatchObject({ ok: true });
  });
  it('NEGATIVE CONTROL: a writer that published the header FIRST and died is still refused by the reader with a typed code (the order is a guarantee of the writer, the verification is a guarantee of the reader)', async () => {
    const good = new Kv(); const gs = createKvConfigSnapshotStore(good, true, () => NOW0); await collectDirect(gs, objsOf(18, 30_000));
    const manifestOnly = new Kv(); manifestOnly.m.set(configSnapshotHeaderKey(S16, SNAP(1)), good.m.get(configSnapshotHeaderKey(S16, SNAP(1))));   // header, nothing else
    expect(await createKvConfigSnapshotStore(manifestOnly, true, () => NOW0).readBack(SCOPE, SNAP(1), NOW0)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MANIFEST_MISSING' });
    const noTail = new Kv(); for (const [k, v] of good.m) if (!k.endsWith(':c:0000000002') && !k.includes(':c:000000000') || k.endsWith(':c:0000000000') || k.endsWith(':c:0000000001') || k.endsWith(':h') || k.endsWith(':m')) noTail.m.set(k, v);
    const rb = await createKvConfigSnapshotStore(noTail, true, () => NOW0).readBack(SCOPE, SNAP(1), NOW0); expect(rb).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_MISSING' });
    expect(await createKvConfigSnapshotStore(noTail, true, () => NOW0).getPayload(SCOPE, SNAP(1), objsOf(1, 1)[0].ref)).toEqual({ status: 'NOT_FOUND' });
  });
});

describe('ORPHAN CLEANUP: unreferenced chunks of a collection that never published are reaped by the next collection or by the retention purge, never earlier and never a published snapshot', () => {
  const crashed = async (kv: Kv, m: ReturnType<typeof mod>, id: string, afterSets: number, o: Parameters<typeof callFor>[2] = {}) => { kv.crashAfterSets = afterSets; const r = await collect(m, kv, id, o, ['workflows']); kv.revive(); return r; };
  it('crash with chunks written and the manifest never published: orphans stay (and hold their quota slot) during the grace period, then the NEXT collection reaps chunks and slot', async () => {
    const kv = new Kv(); const m = mod(); seedWorkflows(kv, 14, 30_000);
    expect(await crashed(kv, m, 'req-orphan001', 4)).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_UNAVAILABLE' });   // writes: slot, chunk 0, 1, 2 then death; no manifest, no header
    const orphan = [...kv.m.keys()].filter((k) => k.includes(':c:')); expect(orphan.length).toBe(3); expect(headers(kv)).toBe(0); expect(slots(kv)).toBe(1); expect([...kv.m.keys()].some((k) => k.endsWith(':m'))).toBe(false);
    const young = await collect(m, kv, 'req-young0001', { now: NOW0 + 10 * 60_000 }); expect(young.data).toMatchObject({ status: 'DONE' });   // 10 minutes: an in-flight collection could still be this old only if it ignored the 25 s limit; the grace period is 1 h
    expect([...kv.m.keys()].filter((k) => k.includes(':c:')).length).toBeGreaterThanOrEqual(3); expect(orphan.every((k) => kv.m.has(k))).toBe(true); expect(young.data.retention).toMatchObject({ reapedOrphanSnapshots: 0 }); expect(slots(kv)).toBe(2);
    const later = await collect(m, kv, 'req-later0001', { now: NOW0 + SNAPSHOT_ORPHAN_GRACE_MS + 60_000 }); expect(later.data).toMatchObject({ status: 'DONE', retention: { reapedOrphanSnapshots: 1 } });
    expect(orphan.some((k) => kv.m.has(k))).toBe(false); expect(slots(kv)).toBe(2); expect(headers(kv)).toBe(2);   // the orphan and its slot are gone; the two published snapshots are intact
    const ids = (await run(m, LIST, {}, kv)).data.snapshots.map((s: any) => s.snapshotId); expect(ids).toHaveLength(2); for (const id of ids) expect((await run(m, VERIFY, { snapshotId: id }, kv)).data).toMatchObject({ payloadVerified: true });
  });
  it('crash before the first chunk (slot only) and crash after the manifest but before the header are both reaped; the retention purge alone (no collection) does the same', async () => {
    const kv = new Kv(); const m = mod(); seedWorkflows(kv, 14, 30_000);
    expect(await crashed(kv, m, 'req-slotonly01', 1)).toMatchObject({ ok: false }); expect(keysOf(kv, ':q:').length).toBe(1); expect([...kv.m.keys()].filter((k) => k.includes(':c:'))).toEqual([]);
    const all = await collect(mod(), (() => { const k2 = new Kv(); seedWorkflows(k2, 14, 30_000); return k2; })(), 'req-sizeprobe1', {}, ['workflows']); const chunkCount = all.data.payload.chunkCount;   // how many chunks the full set has
    expect(await crashed(kv, m, 'req-manifest01', 1 + chunkCount + 1)).toMatchObject({ ok: false });   // slot + all chunks + manifest, then death: the header is the write that never happened
    expect([...kv.m.keys()].some((k) => k.endsWith(':m'))).toBe(true); expect(headers(kv)).toBe(0); expect(slots(kv)).toBe(2);
    const store = createKvConfigSnapshotStore(kv, true, () => NOW0 + 2 * SNAPSHOT_ORPHAN_GRACE_MS); const p = await store.purgeExpired(SCOPE, NOW0 + 2 * SNAPSHOT_ORPHAN_GRACE_MS);   // retention purge only
    expect(p).toMatchObject({ status: 'OK', orphanSnapshots: 2, deletedSnapshots: 0 }); expect([...kv.m.keys()].filter((k) => k.includes('csnp'))).toEqual([]);
  });
  it('NEGATIVE CONTROLS: a published snapshot whose listing entry is missing is never reaped; another tenant\'s orphan is untouched; a slot with unreadable content is kept; an expired snapshot releases its slot', async () => {
    const kv = new Kv(); const m = mod(); const d = await collect(m, kv, 'req-keepme001'); const id = d.data.snapshotId; kv.m.delete(configSnapshotIndexKey(S16, id));   // the listing entry is best-effort
    const other = scopeDigestOf('tenant-B'); const o16 = other.slice(0, 16); kv.m.set(configSnapshotSlotKey(o16, 0), { schema: 'ft.configSnapshotSlot@1', snapshotId: SNAP(9), startedAtUtc: '2026-01-01T00:00:00Z' }); kv.m.set(configSnapshotChunkKey(o16, SNAP(9), 0), 'orphan of B');
    kv.m.set(configSnapshotSlotKey(S16, 7), { junk: true });
    const store = createKvConfigSnapshotStore(kv, true, () => NOW0 + 3 * SNAPSHOT_ORPHAN_GRACE_MS); const p = await store.purgeExpired(SCOPE, NOW0 + 3 * SNAPSHOT_ORPHAN_GRACE_MS);
    expect(p).toMatchObject({ status: 'OK', orphanSnapshots: 0 }); expect(kv.m.has(configSnapshotHeaderKey(S16, id))).toBe(true); expect(kv.m.has(configSnapshotChunkKey(o16, SNAP(9), 0))).toBe(true); expect(kv.m.has(configSnapshotSlotKey(S16, 7))).toBe(true);
    expect(await store.readBack(SCOPE, id, NOW0 + 3 * SNAPSHOT_ORPHAN_GRACE_MS)).toMatchObject({ ok: true });
    const old = await store.purgeExpired(SCOPE, NOW0 + SNAPSHOT_MAX_AGE_CEILING_MS + 2 * 86_400_000); expect(old.status).toBe('OK');
  });
  it('an expired snapshot is purged WITH its quota slot (the quota is released), and the retention figure the collection reports counts it', async () => {
    const kv = new Kv(); const m = mod(); const a = await collect(m, kv, 'req-expire0001'); expect(slots(kv)).toBe(1);
    const later = NOW0 + SNAPSHOT_MAX_AGE_CEILING_MS + 2 * 86_400_000; const b = await collect(m, kv, 'req-expire0002', { now: later });
    expect(b.data).toMatchObject({ status: 'DONE', retention: { purgedExpiredSnapshots: 1 } }); expect(slots(kv)).toBe(1); expect([...kv.m.keys()].some((k) => k.includes(a.data.snapshotId))).toBe(false);
  });
});

describe('QUOTA UNDER CONCURRENCY: at MAX-1 stored snapshots, concurrent collections can never exceed MAX (30)', () => {
  const fill = async (kv: Kv, m: ReturnType<typeof mod>, n: number) => { for (let i = 0; i < n; i += 1) { const r = await collect(m, kv, `req-fill${String(10000 + i)}`, { now: NOW0 + (i + 1) * 1000 }); expect(r.ok, JSON.stringify(r)).toBe(true); } };
  it('two concurrent collections at 29: exactly one is stored, the other is refused SNAPSHOT_STORE_QUOTA_REACHED; 30 headers and 30 slots', async () => {
    const kv = new Kv(); const m = mod(); await fill(kv, m, MAX_STORED_SNAPSHOTS - 1); expect(headers(kv)).toBe(29);
    const rs = await Promise.all([collect(m, kv, 'req-racerA001'), collect(m, kv, 'req-racerB001')]);
    expect(rs.filter((r) => r.ok).length).toBe(1); expect(rs.filter((r) => !r.ok).map((r) => r.code)).toEqual(['SNAPSHOT_STORE_QUOTA_REACHED']); expect(headers(kv)).toBe(30); expect(slots(kv)).toBe(30); expect((await run(m, LIST, {}, kv)).data.snapshots).toHaveLength(30);
  });
  it('eight concurrent at 29 and eight concurrent at 25: never more than 30 stored (1 and 5 stored respectively)', async () => {
    const a = new Kv(); const m = mod(); await fill(a, m, 29); const ra = await Promise.all(Array.from({ length: 8 }, (_, i) => collect(m, a, `req-many${i}0001`))); expect(ra.filter((r) => r.ok).length).toBe(1); expect(headers(a)).toBe(30);
    const b = new Kv(); await fill(b, m, 25); const rb = await Promise.all(Array.from({ length: 8 }, (_, i) => collect(m, b, `req-many${i}0002`))); expect(rb.filter((r) => r.ok).length).toBe(5); expect(headers(b)).toBe(30); expect(slots(b)).toBe(30);
  });
  it('the same clientRequestId twice at once takes ONE slot (one stored, one SNAPSHOT_ID_IN_USE); a failed collection releases its slot, so a failure never eats the quota', async () => {
    const kv = new Kv(); const m = mod(); await fill(kv, m, 5);
    const rs = await Promise.all([collect(m, kv, 'req-same00001'), collect(m, kv, 'req-same00001')]); expect(rs.filter((r) => r.ok).length).toBe(1); expect(rs.find((r) => !r.ok).code).toBe('SNAPSHOT_ID_IN_USE'); expect(slots(kv)).toBe(6);
    const bad = await collect(m, kv, 'req-nodata001', {}, ['workflows']); expect(bad).toMatchObject({ ok: false, code: 'NO_DATASET_READABLE' }); expect(slots(kv)).toBe(6); expect(headers(kv)).toBe(6);
    const again = await collect(m, kv, 'req-same00001'); expect(again).toMatchObject({ ok: false, code: 'SNAPSHOT_ID_IN_USE' }); expect(headers(kv)).toBe(6);   // a retry of a finished request never rewrites or double-counts it
  });
  it('NEGATIVE CONTROL 1: the former list-then-write check (no reservation) admits BOTH concurrent collections at 29 -> 31 snapshots (the defect this closes)', async () => {
    const kv = new Kv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW0); const objs = objsOf(2, 10);
    for (let i = 0; i < 29; i += 1) await collectDirect(store, objs, SNAP(100 + i));
    const former = async (id: string) => { const l = await store.list(SCOPE); if (l.entries.length + l.invalid >= MAX_STORED_SNAPSHOTS) return 'QUOTA'; return (await collectDirect(store, objs, id)).ok ? 'DONE' : 'FAIL'; };
    expect(await Promise.all([former(SNAP(1)), former(SNAP(2))])).toEqual(['DONE', 'DONE']); expect(headers(kv)).toBe(31);
  });
  it('NEGATIVE CONTROL 2 (UNVERIFIED PLATFORM GUARANTEE made visible): if the platform\'s create-only write were NOT atomic, two racers can claim the same slot and exceed the cap; the design relies on failIfExists being atomic', async () => {
    const kv = new NonAtomicKv(); const m = mod(); await fill(kv, m, 29); const rs = await Promise.all([collect(m, kv, 'req-racerA002'), collect(m, kv, 'req-racerB002')]);
    expect(rs.filter((r) => r.ok).length).toBe(2); expect(headers(kv)).toBe(31);   // documents the dependency: under a non-atomic create-only the cap is NOT guaranteed
  });
});

describe('COMPLETE MANIFEST PUBLICATION: the manifest exists only after every chunk, the header only after the manifest, and the header seals that manifest', () => {
  it('at the moment each key is written the keys it depends on already exist, and the header is the last snapshot key before the listing entry', async () => {
    const kv = new Kv(); const seen: { key: string; chunksBefore: number; manifestBefore: boolean; headerBefore: boolean }[] = []; const set = kv.set.bind(kv);
    kv.set = async (k: string, v: unknown, o?: { failIfExists?: boolean }) => { seen.push({ key: k, chunksBefore: chunkKeys(kv, SNAP(1)).length, manifestBefore: kv.m.has(configSnapshotManifestKey(S16, SNAP(1))), headerBefore: kv.m.has(configSnapshotHeaderKey(S16, SNAP(1))) }); return set(k, v, o); };
    const store = createKvConfigSnapshotStore(kv, true, () => NOW0); const r = await collectDirect(store, objsOf(18, 30_000)); if (!r.ok) throw new Error(r.code); const n = r.payload.chunkCount; expect(n).toBeGreaterThanOrEqual(3);
    const kinds = seen.map((s) => (s.key.includes(':c:') ? 'c' : s.key.endsWith(':m') ? 'm' : s.key.endsWith(':h') ? 'h' : 'i')); expect(kinds).toEqual([...Array(n).fill('c'), 'm', 'h', 'i']);
    const man = seen.find((s) => s.key.endsWith(':m'))!; expect(man.chunksBefore).toBe(n); const head = seen.find((s) => s.key.endsWith(':h'))!; expect(head.manifestBefore).toBe(true); expect(head.chunksBefore).toBe(n); expect(seen.filter((s) => s.key.includes(':c:')).every((s) => !s.manifestBefore && !s.headerBefore)).toBe(true);
    const header = kv.m.get(configSnapshotHeaderKey(S16, SNAP(1))) as any; const manifest = kv.m.get(configSnapshotManifestKey(S16, SNAP(1))) as any; expect(header.payloadManifest).toMatchObject({ digest: manifest.digest, chunkCount: n, objectCount: 18 }); expect(manifest.chunks).toHaveLength(n);
  });
  it('NEGATIVE CONTROL: a manifest that promises more chunks than were stored is refused (the last chunk missing), the payload is not returned', async () => {
    const kv = new Kv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW0); const r = await collectDirect(store, objsOf(18, 30_000)); if (!r.ok) throw new Error(r.code); kv.m.delete(configSnapshotChunkKey(S16, SNAP(1), r.payload.chunkCount - 1));
    expect(await createKvConfigSnapshotStore(kv, true, () => NOW0).readBack(SCOPE, SNAP(1), NOW0)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_MISSING', detail: String(r.payload.chunkCount - 1) });
  });
});

describe('CHUNK INTEGRITY over a multi-chunk set (every chunk position, every kind of damage)', () => {
  const setup = async () => { const kv = new Kv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW0); const r = await collectDirect(store, objsOf(18, 30_000)); if (!r.ok) throw new Error(r.code); return { kv, n: r.payload.chunkCount }; };
  const rb = (kv: Kv) => createKvConfigSnapshotStore(kv, true, () => NOW0).readBack(SCOPE, SNAP(1), NOW0);
  it('flip one byte / truncate / delete / append / swap two chunks / forged other-snapshot chunk, at EVERY chunk index: each refused with its own typed code naming the chunk; the untouched set reads back', async () => {
    const { kv: base, n } = await setup(); expect(await rb(base)).toMatchObject({ ok: true });
    for (let i = 0; i < n; i += 1) {
      const key = configSnapshotChunkKey(S16, SNAP(1), i); const text = base.m.get(key) as string; const fork = () => { const k = new Kv(); for (const [a, b] of base.m) k.m.set(a, b); return k; };
      const flip = fork(); flip.m.set(key, text.slice(0, 200) + (text[200] === 'a' ? 'b' : 'a') + text.slice(201)); expect(await rb(flip), `flip ${i}`).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH', detail: String(i) });
      const cut = fork(); cut.m.set(key, text.slice(0, text.length - 9)); expect(await rb(cut), `cut ${i}`).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_TRUNCATED', detail: String(i) });
      const del = fork(); del.m.delete(key); expect(await rb(del), `del ${i}`).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_MISSING', detail: String(i) });
      const add = fork(); add.m.set(key, text + ' '); expect(await rb(add), `add ${i}`).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH', detail: String(i) });
      const other = fork(); other.m.set(key, JSON.stringify({ schemaVersion: 1, datasetId: 'ds_' + 'f'.repeat(32), index: i, items: [] }).padEnd(text.length, ' ')); expect(await rb(other), `forged ${i}`).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH', detail: String(i) });
      const j = (i + 1) % n; const swap = fork(); swap.m.set(key, base.m.get(configSnapshotChunkKey(S16, SNAP(1), j))); swap.m.set(configSnapshotChunkKey(S16, SNAP(1), j), text); expect(await rb(swap), `swap ${i}`).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH' });
      const store = createKvConfigSnapshotStore(flip, true, () => NOW0); expect(await store.getPayload(SCOPE, SNAP(1), 'C2_FIELD:field:customfield_20000')).toMatchObject({ status: 'ERROR' });   // nothing from a damaged set is ever served
    }
  });
  it('through the module: a damaged multi-chunk snapshot is REFUSED by ft_verifyConfigSnapshot_v1 (payloadVerified false, restoreState PAYLOAD_NOT_VERIFIED) and an intact one is VERIFIED with every chunk counted', async () => {
    const kv = new Kv(); const m = mod(); seedWorkflows(kv, 14, 30_000); const d = (await collect(m, kv, 'req-integr0001', {}, ['workflows'])).data; expect(d.payload.chunkCount).toBeGreaterThanOrEqual(3);
    expect((await run(m, VERIFY, { snapshotId: d.snapshotId }, kv)).data).toMatchObject({ status: 'VERIFIED', payloadVerified: true, payload: { chunks: d.payload.chunkCount } });
    const mid = [...kv.m.keys()].filter((k) => k.includes(':c:')).sort()[1]; const t = kv.m.get(mid) as string; kv.m.set(mid, t.slice(0, 120) + (t[120] === 'a' ? 'b' : 'a') + t.slice(121));
    expect((await run(m, VERIFY, { snapshotId: d.snapshotId }, kv)).data).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH', detail: '1', payloadVerified: false, restoreState: 'PAYLOAD_NOT_VERIFIED', verified: false });
  });
});

describe('TRUST AND BINDING preserved by the hardened flow', () => {
  it('a snapshot collected without a signer is UNSIGNED_COMPARISON_ONLY and never restorable; a signed one is bound to tenant and environment (a production label refuses a staging snapshot)', async () => {
    const kv = new Kv(); const m = mod({ policy: C9_POLICY }); const d = (await collect(m, kv, 'req-unsigned01', {}, ['permissionSchemes'])).data;
    expect(d).toMatchObject({ status: 'DONE', provenance: 'UNSIGNED_COMPARISON_ONLY' }); expect((await run(m, VERIFY, { snapshotId: d.snapshotId }, kv)).data).toMatchObject({ status: 'REFUSED', verified: false });
    const s = mod(); const sd = (await collect(s, kv, 'req-signed0001', {}, ['permissionSchemes'])).data; expect(sd).toMatchObject({ provenance: 'SIGNED', environment: 'staging' });
    expect((await run(s, VERIFY, { snapshotId: sd.snapshotId }, kv, { env: { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'production' } })).data).toMatchObject({ status: 'REFUSED', verified: false });
    expect((await run(s, VERIFY, { snapshotId: sd.snapshotId }, kv)).data).toMatchObject({ status: 'VERIFIED', verified: true });   // control: the same snapshot under the staging label is accepted
  });
});

describe('PRACTICAL FORGE EXECUTION LIMITS: fail closed with a typed state, never a silent timeout', () => {
  it('chunk ceiling: exactly 64 chunks (12 MiB) are stored; one object more is refused SNAPSHOT_PAYLOAD_TOO_LARGE before any write, and no slot or key is left behind through the module', async () => {
    const kv = new Kv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW0);
    const fit = await collectDirect(store, objsOf(SNAPSHOT_MAX_PAYLOAD_CHUNKS * 6, 31_000)); if (!fit.ok) throw new Error(fit.code); expect(fit.payload.chunkCount).toBe(SNAPSHOT_MAX_PAYLOAD_CHUNKS); expect(fit.payload.totalBytes).toBeLessThanOrEqual(SNAPSHOT_MAX_PAYLOAD_CHUNKS * CHUNK_BYTE_BUDGET);
    expect(kv.sets).toBe(SNAPSHOT_MAX_PAYLOAD_CHUNKS + 3);   // chunks + manifest + header + listing entry
    expect(kv.units.write).toBeLessThan(4000); expect(Math.round(kv.units.write)).toBeGreaterThan(1000);   // Forge write budget: 4000 units of 10 KB per minute per installation (limits-kvs-ce, page dated Sep 28 2026)
    const rb = await store.readBack(SCOPE, SNAP(1), NOW0); expect(rb).toMatchObject({ ok: true }); expect(kv.units.read).toBeLessThan(4000);
    const over = new Kv(); const os = createKvConfigSnapshotStore(over, true, () => NOW0); expect(await collectDirect(os, objsOf(SNAPSHOT_MAX_PAYLOAD_CHUNKS * 6 + 1, 31_000))).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_TOO_LARGE' }); expect(over.m.size).toBe(0); expect(over.sets).toBe(0);
    const mkv = new Kv(); seedWorkflows(mkv, 400, 31_000); const mr = await collect(mod(), mkv, 'req-toolarge01', {}, ['workflows']); expect(mr).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_TOO_LARGE' }); expect([...mkv.m.keys()].filter((k) => k.includes('csnp'))).toEqual([]);
  });
  it('write budget: when the writes cannot finish inside the invocation the collection stops BEFORE the write that would not fit (SNAPSHOT_COLLECTION_DEADLINE), writes no header, and rolls its chunks and slot back', async () => {
    const kv = new Kv(); let clock = NOW0; const set = kv.set.bind(kv); kv.set = async (k, v, o) => { clock += 4_000; return set(k, v, o); };   // a storage write that takes 4 s (an exaggerated stand-in for a degraded platform)
    const m = mod(); seedWorkflows(kv, 14, 30_000); const r = await collect(m, kv, 'req-slowwrite1', { now: () => clock }, ['workflows']);
    expect(r).toMatchObject({ ok: false, code: 'SNAPSHOT_COLLECTION_DEADLINE' }); expect(r.reasons[0]).toMatch(/^CHUNK_\d+_OF_\d+$/); expect(headers(kv)).toBe(0); expect([...kv.m.keys()].filter((k) => k.includes('csnp'))).toEqual([]); expect(slots(kv)).toBe(0);
    const stoppedAt = Number(String(r.reasons[0]).split('_')[1]); expect(stoppedAt).toBeLessThan(Number(String(r.reasons[0]).split('_')[3]));   // it stopped EARLY, not after writing everything
    const fast = new Kv(); seedWorkflows(fast, 14, 30_000); expect((await collect(m, fast, 'req-fastwrite1', {}, ['workflows'])).data).toMatchObject({ status: 'DONE' });   // control: the same collection with a normal clock completes
    expect(WRITE_DEADLINE_MS).toBeLessThan(25_000);
  });
  it('NEGATIVE CONTROL: an interrupted-by-deadline collection whose rollback also fails keeps its slot, and the next purge reaps the orphans after the grace period', async () => {
    const kv = new Kv(); let clock = NOW0; const set = kv.set.bind(kv); kv.set = async (k, v, o) => { clock += 4_000; return set(k, v, o); }; const del = kv.delete.bind(kv); kv.delete = async () => { throw new Error('storage down'); };
    const m = mod(); seedWorkflows(kv, 14, 30_000); expect(await collect(m, kv, 'req-slowwrite2', { now: () => clock }, ['workflows'])).toMatchObject({ ok: false, code: 'SNAPSHOT_COLLECTION_DEADLINE' });
    expect(slots(kv)).toBe(1); expect(headers(kv)).toBe(0); kv.delete = del; const p = await createKvConfigSnapshotStore(kv, true, () => clock).purgeExpired(SCOPE, clock + SNAPSHOT_ORPHAN_GRACE_MS + 1000); expect(p).toMatchObject({ orphanSnapshots: 1 }); expect([...kv.m.keys()].filter((k) => k.includes('csnp'))).toEqual([]);
  });
  it('read budget: a read-back that cannot finish inside its deadline is refused SNAPSHOT_PAYLOAD_READ_DEADLINE (typed, PAYLOAD_NOT_VERIFIED), never returned half-read', async () => {
    const kv = new Kv(); const store = createKvConfigSnapshotStore(kv, true, () => NOW0); const r = await collectDirect(store, objsOf(18, 30_000)); if (!r.ok) throw new Error(r.code);
    let clock = NOW0; const get = kv.get.bind(kv); kv.get = async (k) => { clock += 8_000; return get(k); }; const slow = createKvConfigSnapshotStore(kv, true, () => clock);
    expect(await slow.readBack(SCOPE, SNAP(1), NOW0, NOW0 + READ_DEADLINE_MS)).toMatchObject({ ok: false, code: expect.stringMatching(/^SNAPSHOT_PAYLOAD_READ_DEADLINE$/) });
    expect(await slow.readBack(SCOPE, SNAP(1), NOW0)).toMatchObject({ ok: true });   // control: without a deadline the same read completes
    const kv2 = new Kv(); const m = mod(); const d = (await collect(m, kv2, 'req-readbud001')).data; const get2 = kv2.get.bind(kv2); let c2 = NOW0; kv2.get = async (k) => { c2 += 30_000; return get2(k); };
    expect((await run(m, VERIFY, { snapshotId: d.snapshotId }, kv2, { now: () => c2 })).data).toMatchObject({ status: 'REFUSED', verified: false });
  });
  it('estimates for the maximum collection against the documented limits (Forge docs fetched 2026-12-11: limits-invocation page dated Sep 1 2026, limits-kvs-ce page dated Sep 28 2026)', () => {
    const maxBytes = SNAPSHOT_MAX_PAYLOAD_CHUNKS * CHUNK_BYTE_BUDGET; const unitsPerChunk = Math.ceil(CHUNK_BYTE_BUDGET / 10_240); const writeUnits = SNAPSHOT_MAX_PAYLOAD_CHUNKS * unitsPerChunk;
    expect(maxBytes).toBe(12 * 1024 * 1024); expect(CHUNK_BYTE_BUDGET).toBeLessThan(240 * 1024);   // value size limit 240 KiB per key
    expect(unitsPerChunk).toBe(20); expect(writeUnits).toBe(1280); expect(writeUnits).toBeLessThan(4000);   // 1280 of 4000 write units per minute per installation (32 percent): at most 3 maximum collections per minute
    expect(SNAPSHOT_MAX_PAYLOAD_CHUNKS + 3 + 1).toBe(68);   // storage writes per maximum collection (slot, chunks, manifest, header, listing entry) and 64 + 3 reads for a verification
    expect(READ_DEADLINE_MS).toBeLessThan(25_000); expect(WRITE_DEADLINE_MS).toBeLessThan(25_000);   // UI resolver invocation limit: 25 seconds
  });
});
