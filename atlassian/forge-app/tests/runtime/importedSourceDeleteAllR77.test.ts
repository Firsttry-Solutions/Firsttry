/**
 * R77 IMPORTED SOURCE x DELETE-ALL. The imported-source store (IMPORTED_SOURCE family, ft:gov:v1:isrc:) is written through the PRODUCTION KvStore adapter over the scale-harness FakeKvs (which enforces the documented key and value
 * contract), by the REAL import resolver, then the shipped delete-all tool runs to completion. EVIDENCE CLASS: LOCAL_PROVEN (simulated storage semantics; behaviour of the hosted platform is UNVERIFIED).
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
import { KEY_FAMILIES, familyForKey, importedSourceKey, importedSourceTombstoneKey } from '../../src/domain/enterprise/storageKeys';
import { createKvImportedSourceStore } from '../../src/infra/enterprise/importedSourceStore';
import { opsDeployImportModule } from '../../src/resolvers/enterprise/modules/opsDeployImport';
import type { EnterpriseCall } from '../../src/resolvers/enterprise/registry';
import { scopeDigestOf } from '../../src/domain/enterprise/auditEvent';
import { C9_TENANT, buildC9Parts } from '../support/r77/governedFixtures.mts';
import { OWNER_CONFIG, docOf, textOf } from '../support/r77/importWorld.mts';
import { actorOf } from '../support/r77/writeFakes.mts';

const CTX = { accountId: 'admin-import-delete', cloudId: 'cloud-import-1' };
const call = (payload: any) => handler({ payload, context: CTX });
const OUT_OF_SCOPE = STORAGE_REGISTRY.filter((r) => r.disposition === 'OUT_OF_SCOPE_BY_DECISION' && r.store === 'KVS_KEY').map((r) => r.pattern);
const TOMBSTONE = 'ft:delete:token:v1';
const ISRC = KEY_FAMILIES.IMPORTED_SOURCE.prefix; const S16 = scopeDigestOf(C9_TENANT).slice(0, 16);
const isrc = (w: any): string[] => w.kvs.rawKeys(ISRC);
const survivors = (w: any): string[] => w.kvs.rawKeys('').filter((k: string) => k !== TOMBSTONE && !OUT_OF_SCOPE.includes(k));
const SNAP = (n: number) => `snap_${n.toString(16).padStart(16, '0')}`;

/** Seeds, through the real resolver and the production adapter: two imports and one revocation tombstone; plus shapes a hostile or interrupted run could leave (a tombstone for an id never imported). */
async function seed(w: any): Promise<void> {
  const kv = realKv(w).kv; const clock = () => w.clock.now();
  const c: EnterpriseCall = { key: 'ft_opsDeployImport_v1', capability: 'MANAGE_REMEDIATION' as never, verifier: null, auth: { tenantId: 'tenant-B' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(1) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' },
    deps: { kv, clock: { nowMs: clock }, flagEnv: () => ({ ENTERPRISE_WRITE_TARGET_CHANGE: 'true' }), opsDeployImport: { store: createKvImportedSourceStore(kv, clock), config: () => OWNER_CONFIG } } } as never;
  const run = (key: string, payload: unknown) => (opsDeployImportModule.resolvers[key] as (r: unknown, c: EnterpriseCall) => Promise<any>)({ payload }, c);
  // the fixtures are collected 2026-12-10T06:00Z; the world clock starts 2026-12-05, so seal them just before it
  const mk = (id: number) => buildC9Parts({ snapshotId: SNAP(id), collectedAtUtc: new Date(clock() - 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z') });
  for (const id of [1, 2, 3]) { const r = await run('ft_opsDeployImport_v1', { document: textOf(docOf(mk(id))) }); if (!r.ok) throw new Error(`import ${id}: ${r.code} ${JSON.stringify(r.reasons)}`); }
  const rv = await run('ft_opsDeployImportRevoke_v1', { snapshotId: SNAP(3) }); if (!rv.ok) throw new Error(`revoke: ${rv.code}`);
  await kv.set(importedSourceTombstoneKey(S16, SNAP(0xa1)), { schema: 'ft.importedSourceRevoked@1', stray: true }, { failIfExists: true });
}
async function deleteAll(w: any) {
  H.world = w; const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value; expect(p.status).toBe('PREVIEW');
  let r: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value;
  for (let i = 0; i < 300 && (r.status === 'IN_PROGRESS' || r.reasonCode === 'LOCK_UNAVAILABLE'); i++) r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
  return { preview: p, final: r };
}

describe('R77 imported-source store x delete-all', () => {
  it('written by the REAL resolver and adapter on a contract-enforcing FakeKvs: every isrc key (record and tombstone) is registered, short, slash-free and covered by a registry row', async () => {
    const w = mkRtWorld(vi, 'isrcdel-seed'); H.world = w; const r: any = await w.runAsync(() => seed(w)); if (r.status !== 'OK' && r.error) throw new Error(String(r.error));
    const keys = isrc(w); expect(keys.length).toBeGreaterThanOrEqual(4); expect(keys).toContain(importedSourceKey(S16, SNAP(1))); expect(keys.some((k: string) => k.includes(':x:'))).toBe(true);
    for (const k of keys) { expect(familyForKey(k)).toBe('IMPORTED_SOURCE'); expect(k).not.toContain('/'); expect(k.length).toBeLessThan(200); }
    expect(unregisteredKeys(w.kvs.rawKeys('')), 'every stored key is classified by a registry row').toEqual([]);
    expect(STORAGE_REGISTRY.find((x: any) => x.id === 'FAMILY:IMPORTED_SOURCE')).toMatchObject({ disposition: 'DELETED_BY_COMPLETE_DELETION', pattern: KEY_FAMILIES.IMPORTED_SOURCE.prefix });
  }, 240_000);
  it('delete-all removes EVERY imported-source key (records and tombstones) and reports DELETED only then; the survivors list is empty', async () => {
    const w = mkRtWorld(vi, 'isrcdel-all'); H.world = w; await w.runAsync(() => seed(w)); expect(isrc(w).length).toBeGreaterThanOrEqual(4);
    const { final } = await deleteAll(w); expect(isrc(w), 'imported-source keys that survive delete-all').toEqual([]); expect(survivors(w)).toEqual([]); expect(final).toMatchObject({ ok: true, status: 'DELETED' });
  }, 300_000);
  it('NEGATIVE CONTROL: a key under a prefix that no registry row declares (an isrc-looking key outside the family) is reported as unregistered', async () => {
    const w = mkRtWorld(vi, 'isrcdel-neg'); H.world = w; await w.runAsync(() => seed(w)); w.kvs.rawSet('ft:gov:v1:isrq:0123456789abcdef:snap_00000000000000aa', { x: 1 }); expect(unregisteredKeys(w.kvs.rawKeys('')).length).toBeGreaterThan(0);
  }, 240_000);
});
