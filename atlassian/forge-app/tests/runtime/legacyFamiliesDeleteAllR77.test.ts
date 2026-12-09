/**
 * R77 STORE: every legacy plain-KVS family (legacyStorageFamilies.ts) is written by its REAL writer, then the shipped delete-all runs to completion.
 * REPRODUCTION (before the fix): the families below survived delete-all and the tool still reported DELETED. After the fix nothing survives except the spent-confirmation tombstone and the
 * registry-declared out-of-scope keys. Hostile controls: a key no registry row declares is NOT removed (the assertion is not vacuous) and a tenant-first key under a foreign tenant token is NOT removed (disclosed limit).
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => {
  const m = (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world);
  const { withEntityQuery } = await import('../support/runtimeA/entityQuery.mts');
  const kvs = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  return { ...m, kvs, default: kvs };
});
import { mkRtWorld } from '../support/runtimeA/rig.mts';
import { kvs } from '@forge/kvs';
import { mkInput, FenceDouble } from '../__mocks__/publication-harness';
import { publishRun } from '../../src/services/enterprise/publicationService';
import { realDeps } from '../support/runtimeA/rig.mts';
import { guardStorageClient, setGuardMode, resetGuardStats, guardStats, UndeclaredStorageWriteError } from '../../src/infra/storageWriteGuard';
import { collectSnapshotCore } from '../../src/status/collectSnapshotCore';
import { handler } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { STORAGE_REGISTRY, unregisteredKeys } from '../../src/domain/enterprise/deletionCoverage';
import { LEGACY_FAMILY_IDS, legacyFamilyOfKey } from '../../src/domain/enterprise/legacyStorageFamilies';
import { seedAllLegacyFamilies, familiesPresent, SEED_TENANT } from '../support/legacyFamilySeeds.mts';

const CTX = { accountId: 'admin-store-account-id', cloudId: SEED_TENANT };
const call = (payload: any, context: any = CTX) => handler({ payload, context });
const OUT_OF_SCOPE = STORAGE_REGISTRY.filter((r) => r.disposition === 'OUT_OF_SCOPE_BY_DECISION' && r.store === 'KVS_KEY').map((r) => r.pattern);
const TOMBSTONE = 'ft:delete:token:v1';
async function deleteAll(w: any, context: any = CTX) {
  const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }, context))).value; expect(p.status).toBe('PREVIEW');
  let r: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }, context))).value;
  for (let i = 0; i < 120 && r.status === 'IN_PROGRESS'; i++) r = (await w.runAsync(() => call({ action: 'CONTINUE' }, context))).value;
  return r;
}
const survivors = (w: any) => w.kvs.rawKeys('').filter((k: string) => k !== TOMBSTONE && !OUT_OF_SCOPE.includes(k));

describe('R77 legacy families: real writers -> delete-all', () => {
  it('seeding through the real writers puts data in every legacy family (a writer that cannot run is reported)', async () => {
    const w = mkRtWorld(vi, 'store-seed'); H.world = w;
    const failed = await w.runAsync(() => seedAllLegacyFamilies()).then((r: any) => r.value as string[]);
    expect(failed, 'writers that threw while seeding').toEqual([]);
    const keys: string[] = w.kvs.rawKeys('');
    expect(familiesPresent(keys), 'families holding at least one key').toEqual([...LEGACY_FAMILY_IDS]);
    expect(unregisteredKeys(keys), 'every key the real writers stored is classified by a registry row').toEqual([]);
  }, 120_000);

  it('delete-all removes every legacy family and only then reports DELETED', async () => {
    const w = mkRtWorld(vi, 'store-all'); H.world = w;
    await w.runAsync(() => seedAllLegacyFamilies());
    const before = w.kvs.rawKeys('').filter((k: string) => legacyFamilyOfKey(k) !== null);
    expect(before.length).toBeGreaterThan(20);
    const r = await deleteAll(w);
    expect(survivors(w), 'keys that survive delete-all').toEqual([]);
    console.log('R77_RESULT', JSON.stringify({ status: r.status, reasonCode: r.reasonCode, completeness: r.completeness }));
    expect(r).toMatchObject({ ok: true, status: 'DELETED' });
  }, 240_000);

  it.each([...LEGACY_FAMILY_IDS])('family %s: its keys are gone after delete-all and the tool did not claim DELETED while they stood', async (fam) => {
    const w = mkRtWorld(vi, `store-${fam}`); H.world = w;
    await w.runAsync(() => seedAllLegacyFamilies());
    const own = w.kvs.rawKeys('').filter((k: string) => legacyFamilyOfKey(k) === fam);
    expect(own.length, `seed ${fam}`).toBeGreaterThan(0);
    const r = await deleteAll(w);
    const left = w.kvs.rawKeys('').filter((k: string) => legacyFamilyOfKey(k) === fam);
    expect(left, `${fam} survivors`).toEqual([]);
    if (left.length > 0) expect(r.status).not.toBe('DELETED');
  }, 240_000);

  it('negative control: a key no registry row declares survives (and is reported as unregistered)', async () => {
    const w = mkRtWorld(vi, 'store-neg'); H.world = w;
    await w.runAsync(() => seedAllLegacyFamilies()); w.kvs.rawSet('statusSnapshotX:probe', { x: 1 });
    await deleteAll(w);
    expect(survivors(w)).toEqual(['statusSnapshotX:probe']); expect(unregisteredKeys(survivors(w))).toEqual(['statusSnapshotX:probe']);
  }, 240_000);

  it('disclosed limit: a tenant-first key under a tenant token that is not this installation\'s cannot be discovered and survives; a context with no identity still deletes the fixed families', async () => {
    const w = mkRtWorld(vi, 'store-foreign'); H.world = w;
    await w.runAsync(() => seedAllLegacyFamilies()); w.kvs.rawSet('some-other-tenant:phase6_snapshot:x', JSON.stringify({ p: 1 }));
    await deleteAll(w);
    expect(survivors(w)).toEqual(['some-other-tenant:phase6_snapshot:x']);
    const w2 = mkRtWorld(vi, 'store-noid'); H.world = w2;
    await w2.runAsync(() => seedAllLegacyFamilies());
    await deleteAll(w2, { accountId: 'admin-store-account-id' });
    expect(survivors(w2).every((k: string) => /^cloud-store-1:phase6_/.test(k)), 'only the tenant-first keys remain when the tenant token is unknown').toBe(true);
  }, 240_000);
});

describe('R77 deletion truthfulness: a legacy-family record written WHILE the deletion runs', () => {
  it.each([['statusSnapshot:tenant-late', 'a viewer loads the dashboard (getStatusSnapshot recreates the status snapshot)'], ['ft:ledger:v1', 'the dashboard rewrites the status ledger'], ['audit_snapshot:index:late', 'an administrator exports a trust snapshot']])('%s (%s): the tool never reports DELETED while the record stands', async (late) => {
    const w = mkRtWorld(vi, `store-late-${late}`); H.world = w; await w.runAsync(() => seedAllLegacyFamilies());
    const settle = process.env.FT_DELETION_SETTLE_MS; process.env.FT_DELETION_SETTLE_MS = '120000';
    try {
    const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value;
    let r: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value;
    expect(r.status, 'the settle interval keeps the job open so the write lands during the operation').toBe('IN_PROGRESS');
    w.kvs.rawSet(late, { late: true });   // written after the authorised list was deleted, before verification closes
    for (let i = 0; i < 200 && (r.status === 'IN_PROGRESS' || r.reasonCode === 'LOCK_UNAVAILABLE'); i++) { if (r.phase === 'AWAITING_SETTLE' || r.phase === 'VERIFYING' || r.reasonCode === 'LOCK_UNAVAILABLE') await w.runAsync(() => w.clock.sleep(61_000)); r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value; }
    const stands = w.kvs.rawHas(late);
    if (r.status === 'DELETED') expect(stands, 'DELETED while a legacy record stands').toBe(false); else { expect(['PARTIAL', 'DELETED_IDENTIFIED', 'IN_PROGRESS']).toContain(r.status); expect(r.deletionState).not.toBe('COMPLETE_VERIFIED_DELETION'); }
    } finally { if (settle === undefined) delete process.env.FT_DELETION_SETTLE_MS; else process.env.FT_DELETION_SETTLE_MS = settle; }
  }, 240_000);
});

describe('R77 write guard on the real runtime world: shipped writers, publication and delete-all store only DECLARED keys', () => {
  it('under STRICT, the real legacy writers, a real publication and the whole delete-all flow complete without an undeclared write; an undeclared write through the same client is rejected', async () => {
    const w = mkRtWorld(vi, 'store-guard'); H.world = w; setGuardMode('STRICT'); resetGuardStats();
    try {
      guardStorageClient(w.kvs.kvs, () => 'STRICT');
      expect(((await w.runAsync(() => publishRun(mkInput('job_st000001', ['accounts'], 60, 3000, '1764583200001'), realDeps(w, new FenceDouble().acquire())))).value as any).status).toBe('COMMITTED');
      expect(await w.runAsync(() => seedAllLegacyFamilies()).then((r: any) => r.value)).toEqual([]);
      const r = await deleteAll(w); expect(r.status).toBe('DELETED');
      expect(guardStats().undeclared, 'undeclared writes by shipped code').toBe(0); expect(guardStats().checked).toBeGreaterThan(30);
      await expect(kvs.set('rogue:undeclared', { x: 1 })).rejects.toBeInstanceOf(UndeclaredStorageWriteError);
      expect(w.kvs.rawGet('rogue:undeclared')).toBeUndefined(); expect(guardStats().undeclared).toBe(1);
    } finally { setGuardMode(null); }
  }, 240_000);

  it('the unwritable `t/…` key space (collectSnapshotCore): the key-pattern-faithful store refuses it (INVALID_KEY), and under the guard the attempt is reported as undeclared before the store is reached', async () => {
    const w = mkRtWorld(vi, 'store-collect'); H.world = w;
    const unguarded: any = await w.runAsync(() => collectSnapshotCore({ cloudId: SEED_TENANT }, 'req'));
    expect(unguarded.status).toBe('THREW'); expect(JSON.stringify(unguarded.error)).toContain('INVALID_KEY');
    expect(w.kvs.rawKeys('t/')).toEqual([]);
    setGuardMode('STRICT'); resetGuardStats();
    try { guardStorageClient(w.kvs.kvs, () => 'STRICT'); await w.runAsync(() => collectSnapshotCore({ cloudId: SEED_TENANT }, 'req').catch(() => undefined)); expect(guardStats().byShape).toHaveProperty('KVS:t'); } finally { setGuardMode(null); }
    expect(w.kvs.rawKeys('t/')).toEqual([]);
  }, 60_000);
});
