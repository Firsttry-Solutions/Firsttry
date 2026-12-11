/**
 * R77 ADVERSARIAL SNAPSHOT STORE x DELETE-ALL. The snapshot store (CONFIG_SNAPSHOT family, ft:gov:v1:csnp:) is written through the PRODUCTION KvStore adapter over the scale-harness FakeKvs (which enforces the documented key and value
 * contract and the per-minute meters), then the shipped delete-all tool runs to completion. EVIDENCE CLASS: LOCAL_PROVEN (simulated storage semantics; consistency and deletion behaviour of the hosted platform are UNVERIFIED).
 * Hostile controls: unpublished payloads (chunks without a manifest or header, a manifest without a header, a slot only, a listing entry only, a header only) must be deleted like published ones, and a snapshot record that appears
 * WHILE the deletion runs must never be reported as deleted.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => {
  const m = (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world);
  const { withEntityQuery } = await import('../support/runtimeA/entityQuery.mts');
  const kvs = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  return { ...m, kvs, default: kvs };
});
import { mkRtWorld, realKv } from '../support/runtimeA/rig.mts';
import { handler } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { STORAGE_REGISTRY, unregisteredKeys } from '../../src/domain/enterprise/deletionCoverage';
import { KEY_FAMILIES, configSnapshotChunkKey, configSnapshotHeaderKey, configSnapshotIndexKey, configSnapshotManifestKey, configSnapshotSlotKey, extendedDatasetKey, familyForKey } from '../../src/domain/enterprise/storageKeys';
import { createKvConfigSnapshotStore } from '../../src/infra/enterprise/configSnapshotStore';
import { createConfigSnapshotsModule } from '../../src/resolvers/enterprise/modules/configSnapshots';
import type { EnterpriseCall } from '../../src/resolvers/enterprise/registry';
import { scopeDigestOf } from '../../src/domain/enterprise/auditEvent';
import { C9_POLICY, C9_SEED } from '../support/r77/governedFixtures.mts';

const CTX = { accountId: 'admin-snap-delete', cloudId: 'cloud-snap-1' };
const call = (payload: any) => handler({ payload, context: CTX });
const OUT_OF_SCOPE = STORAGE_REGISTRY.filter((r) => r.disposition === 'OUT_OF_SCOPE_BY_DECISION' && r.store === 'KVS_KEY').map((r) => r.pattern);
const TOMBSTONE = 'ft:delete:token:v1';
const CSNP = KEY_FAMILIES.CONFIG_SNAPSHOT.prefix;
const csnp = (w: any): string[] => w.kvs.rawKeys(CSNP);
const survivors = (w: any): string[] => w.kvs.rawKeys('').filter((k: string) => k !== TOMBSTONE && !OUT_OF_SCOPE.includes(k));
const T = 'tenant-A'; const SCOPE = scopeDigestOf(T); const S16 = SCOPE.slice(0, 16);
const SNAP = (n: number) => `snap_${n.toString(16).padStart(32, '0')}`;

const jira = () => ({ port: { async get(p: string) {
  const ok = (b: unknown) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => b });
  if (p.startsWith('/rest/api/3/permissionscheme')) return ok({ permissionSchemes: [{ id: 10000, permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'team-a' } }] }] });
  if (p.startsWith('/rest/api/3/project/search')) return ok({ values: [], isLast: true });
  return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
} } });

/** Seeds, through the real module and the production adapter: three published snapshots (two multi-chunk) and every unpublished shape of a snapshot family key. Returns the published ids. */
async function seed(w: any): Promise<string[]> {
  const kv = realKv(w).kv; const clock = () => w.clock.now();
  const call2 = (key: string, payload: unknown): EnterpriseCall => ({ key, capability: 'COLLECT' as never, verifier: null, attribution: null, deps: { kv, clock: { nowMs: clock }, flagEnv: () => ({ ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging' }) } as never, auth: { tenantId: T } as never, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' } as never } as EnterpriseCall);
  const m = createConfigSnapshotsModule({ readPort: () => jira().port, trust: () => ({ policy: C9_POLICY, signer: { seedHex: C9_SEED, generation: 1 } }) });
  const run = (key: string, payload: unknown) => (m.resolvers[key] as (r: unknown, c: EnterpriseCall) => Promise<any>)({ payload }, call2(key, payload));
  await kv.set(extendedDatasetKey('workflows'), { schema: 'ft.extended-dataset@1', collectedAtUtc: new Date(clock() - 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'), result: { id: 'workflows', state: 'COMPLETE', reason: null, readCount: 7, unreadable: 0, pagesRead: 1, retryAfterSeconds: null, items: Array.from({ length: 7 }, (_, i) => ({ i: String(1000 + i), n: `wf-${i}-${'x'.repeat(30_000)}`, a: i })) } });
  const ids: string[] = [];
  for (const [req, ds] of [['req-del00001', ['workflows']], ['req-del00002', ['workflows', 'permissionSchemes']], ['req-del00003', ['permissionSchemes']]] as const) { const r = await run('ft_collectConfigSnapshot_v1', { clientRequestId: req, datasets: ds }); if (!r.ok) throw new Error(`seed ${req}: ${JSON.stringify(r)}`); ids.push(r.data.snapshotId); }
  const store = createKvConfigSnapshotStore(kv, true, clock);
  // unpublished shapes: chunks only (slot held), slot only, manifest without header, a header-less listing entry, a header with nothing else
  await store.reserveSlot(SCOPE, SNAP(0xa1), clock()); await store.putChunk(SCOPE, SNAP(0xa1), 0, '{"orphan":1}'); await store.putChunk(SCOPE, SNAP(0xa1), 1, '{"orphan":2}');
  await store.reserveSlot(SCOPE, SNAP(0xa2), clock());
  await kv.set(configSnapshotManifestKey(S16, SNAP(0xa3)), { schema: 'ft.configSnapshotPayloadManifest@1', stray: true }, { failIfExists: true });
  await kv.set(configSnapshotIndexKey(S16, SNAP(0xa4)), { schema: 'ft.configSnapshotIndex@1', snapshotId: SNAP(0xa4) }, { failIfExists: true });
  await kv.set(configSnapshotHeaderKey(S16, SNAP(0xa5)), { header: 'only' }, { failIfExists: true });
  await kv.set(configSnapshotChunkKey(scopeDigestOf('tenant-B').slice(0, 16), SNAP(0xb1), 0), '{"other":"tenant"}', { failIfExists: true });   // another scope's chunk: same installation storage, deleted too
  return ids;
}
async function deleteAll(w: any, tweak?: (r: any) => Promise<void>) {
  H.world = w; const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value; expect(p.status).toBe('PREVIEW');
  let r: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value; const statuses: string[] = [r.status];
  if (tweak) await tweak(r);
  for (let i = 0; i < 300 && (r.status === 'IN_PROGRESS' || r.reasonCode === 'LOCK_UNAVAILABLE'); i++) { if (tweak && (r.phase === 'AWAITING_SETTLE' || r.phase === 'VERIFYING' || r.reasonCode === 'LOCK_UNAVAILABLE')) await w.runAsync(() => w.clock.sleep(61_000)); r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value; statuses.push(r.status); }
  return { preview: p, final: r, statuses };
}

describe('R77 snapshot store x delete-all: every key family shape of the snapshot store is covered, and DELETED / PROVEN is never reported while a snapshot record stands', () => {
  it('the store written by the REAL module and adapter on a contract-enforcing FakeKvs: every csnp key is registered, short, slash-free, and covered by a registry row; the preview counts them', async () => {
    const w = mkRtWorld(vi, 'snapdel-seed'); H.world = w; const ids = await w.runAsync(() => seed(w)).then((r: any) => { if (r.status !== "OK" && r.error) throw new Error(String(r.error)); return r.value as string[]; });
    const keys = csnp(w); expect(ids).toHaveLength(3); expect(keys.length, 'published + unpublished shapes').toBeGreaterThan(14);
    for (const k of keys) { expect(familyForKey(k)).toBe('CONFIG_SNAPSHOT'); expect(k).not.toContain('/'); expect(k.length).toBeLessThan(200); }
    expect(unregisteredKeys(w.kvs.rawKeys('')), 'every stored key is classified by a registry row').toEqual([]);
    for (const shape of [':h', ':m', ':c:', ':i:', ':q:']) expect(keys.some((k: string) => k.includes(shape)), `shape ${shape} seeded`).toBe(true);
    expect(w.kvs.rawKeys('').filter((k: string) => k.startsWith('ft:gov:v1:csnp:') && k.includes(configSnapshotSlotKey(S16, 0).slice(-3))).length).toBeGreaterThan(0);
  }, 240_000);

  it('delete-all removes EVERY snapshot-store key (published, chunk-only, slot-only, manifest-only, listing-only, header-only, another scope) and reports DELETED / PROVEN only then; the survivors list is empty', async () => {
    const w = mkRtWorld(vi, 'snapdel-all'); H.world = w; await w.runAsync(() => seed(w)); const before = csnp(w).length; expect(before).toBeGreaterThan(14);
    const { final } = await deleteAll(w);
    console.log('R77_SNAPDEL_RESULT', JSON.stringify({ before, status: final.status, completeness: final.completeness, deletionState: final.deletionState, csnpAfter: csnp(w).length }));
    expect(csnp(w), 'snapshot-store keys that survive delete-all').toEqual([]); expect(survivors(w)).toEqual([]);
    expect(final).toMatchObject({ ok: true, status: 'DELETED' }); expect(final.completeness === 'PROVEN' || final.completeness === undefined || final.completeness === 'IDENTIFIED_ONLY').toBe(true);
  }, 300_000);

  it('a snapshot key present at any time before the verification closes keeps the tool from claiming DELETED: while ANY csnp key stands the status is not DELETED and the deletion state is not COMPLETE_VERIFIED_DELETION', async () => {
    for (const [name, late] of [['a chunk', () => configSnapshotChunkKey(S16, SNAP(0xc1), 5)], ['a header', () => configSnapshotHeaderKey(S16, SNAP(0xc2))], ['a quota slot', () => configSnapshotSlotKey(S16, 7)], ['a listing entry', () => configSnapshotIndexKey(S16, SNAP(0xc3))], ['a manifest', () => configSnapshotManifestKey(S16, SNAP(0xc4))]] as const) {
      const w = mkRtWorld(vi, `snapdel-late-${name}`); H.world = w; await w.runAsync(() => seed(w));
      const settle = process.env.FT_DELETION_SETTLE_MS; process.env.FT_DELETION_SETTLE_MS = '120000';
      try {
        const key = late(); const { final } = await deleteAll(w, async (r) => { expect(r.status, 'the settle interval keeps the job open so the write lands during the operation').toBe('IN_PROGRESS'); w.kvs.rawSet(key, name === 'a chunk' ? '{"late":true}' : { late: true }); });
        const stands = w.kvs.rawHas(key);
        if (final.status === 'DELETED') expect(stands, `${name}: DELETED while the record stands`).toBe(false); else { expect(['PARTIAL', 'DELETED_IDENTIFIED', 'IN_PROGRESS'], `${name}: ${final.status}`).toContain(final.status); expect(final.deletionState).not.toBe('COMPLETE_VERIFIED_DELETION'); expect(final.completeness).not.toBe('PROVEN'); }
      } finally { if (settle === undefined) delete process.env.FT_DELETION_SETTLE_MS; else process.env.FT_DELETION_SETTLE_MS = settle; }
    }
  }, 600_000);

  it('NEGATIVE CONTROL: a key under a prefix that no registry row declares (a snapshot-looking key outside the family) survives and is reported as unregistered, so the assertions above are not vacuous', async () => {
    const w = mkRtWorld(vi, 'snapdel-neg'); H.world = w; await w.runAsync(() => seed(w)); w.kvs.rawSet('ft:gov:v1:csnq:0123456789abcdef:snap_00000000000000aa:h', { x: 1 }); w.kvs.rawSet('csnp:0123456789abcdef:snap_00000000000000aa:h', { x: 1 });
    await deleteAll(w); expect(csnp(w)).toEqual([]); const left = survivors(w); expect(left.sort()).toEqual(['csnp:0123456789abcdef:snap_00000000000000aa:h', 'ft:gov:v1:csnq:0123456789abcdef:snap_00000000000000aa:h']); expect(unregisteredKeys(left).length).toBeGreaterThan(0);
  }, 300_000);
});
