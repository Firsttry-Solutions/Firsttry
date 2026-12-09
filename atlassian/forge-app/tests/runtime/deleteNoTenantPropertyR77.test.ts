/**
 * R77 delete-tool property: a request with NO tenant identity can never produce DELETED / completeness PROVEN, for PREVIEW, CONFIRM and CONTINUE,
 * and the tenant-first (phase6) keys are untouched in that case. Variants cover every empty / invalid prefix shape (tenantPrefixes() yields none).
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
import { handler, DELETE_TOKEN_KEY, DELETE_JOB_KEY } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { seedAllLegacyFamilies, SEED_TENANT } from '../support/legacyFamilySeeds.mts';
import { tenantPrefixes } from '../../src/domain/enterprise/legacyStorageFamilies';

const ADMIN = 'admin-store-account-id';
const call = (payload: any, context: any) => handler({ payload, context });
const phase6 = (w: any): string[] => w.kvs.rawKeys('').filter((k: string) => /^cloud-store-1:phase6_/.test(k));
// Contexts that carry an administrator but NO usable tenant identity (empty-prefix variants).
const NO_TENANT: Array<[string, any]> = [
  ['accountId only', { accountId: ADMIN }],
  ['empty cloudId', { accountId: ADMIN, cloudId: '' }],
  ['whitespace cloudId', { accountId: ADMIN, cloudId: '   ' }],
  ['null identity fields', { accountId: ADMIN, cloudId: null, installationId: null }],
  ['undefined identity fields', { accountId: ADMIN, cloudId: undefined, installationId: undefined }],
  ['invalid segment (colon)', { accountId: ADMIN, cloudId: 'a:b' }],
  ['invalid segment (space/slash)', { accountId: ADMIN, cloudId: 'a b/c', installationId: '../x' }],
  ['over-long segment', { accountId: ADMIN, cloudId: 'x'.repeat(81) }],
  ['non-string identity', { accountId: ADMIN, cloudId: 42, installationId: {} }],
];

describe('R77 delete tool: no tenant identity can never yield DELETED/PROVEN', () => {
  it('tenantPrefixes yields no prefix for every no-identity shape (the guard input)', () => {
    expect(tenantPrefixes([])).toEqual([]);
    expect(tenantPrefixes(['', '   ', null, undefined, 'a:b', 'x'.repeat(81)])).toEqual([]);
  });

  it.each(NO_TENANT)('PREVIEW and CONFIRM (with a valid tenant-issued token) refused, nothing deleted: %s', async (_n, ctx) => {
    const w = mkRtWorld(vi, 'nt-prop'); H.world = w;
    await w.runAsync(() => seedAllLegacyFamilies());
    // A genuine confirmation token issued to the same administrator WITH a tenant identity, then replayed with no identity.
    const pv: any = (await w.runAsync(() => call({ action: 'PREVIEW' }, { accountId: ADMIN, cloudId: SEED_TENANT }))).value;
    expect(pv.status).toBe('PREVIEW');
    const before = w.kvs.rawKeys('').slice().sort(); const p6 = phase6(w);
    expect(p6.length, 'three phase6 keys exist').toBe(3);
    const tokenBefore = JSON.stringify(w.kvs.rawGet(DELETE_TOKEN_KEY));
    for (const action of ['PREVIEW', 'CONFIRM'] as const) {
      const out: any = (await w.runAsync(() => call({ action, confirmationToken: pv.confirmationToken, typedConfirmation: 'DELETE' }, ctx))).value;
      expect(out, action).toMatchObject({ ok: false, reasonCode: 'NO_TENANT_CONTEXT' });
      expect(out.status).not.toBe('DELETED'); expect(out.completeness).not.toBe('PROVEN');
    }
    expect(w.kvs.rawKeys('').slice().sort(), 'store byte-for-byte same key set').toEqual(before);
    expect(JSON.stringify(w.kvs.rawGet(DELETE_TOKEN_KEY)), 'token not consumed').toBe(tokenBefore);
    expect(phase6(w)).toEqual(p6);
    expect(w.kvs.rawGet(DELETE_JOB_KEY)).toBeUndefined();
  }, 240_000);

  it.each(NO_TENANT)('CONTINUE with no open job is refused and deletes nothing: %s', async (_n, ctx) => {
    const w = mkRtWorld(vi, 'nt-cont0'); H.world = w;
    await w.runAsync(() => seedAllLegacyFamilies());
    const before = w.kvs.rawKeys('').slice().sort();
    const out: any = (await w.runAsync(() => call({ action: 'CONTINUE' }, ctx))).value;
    expect(out.ok).toBe(false); expect(out.status).not.toBe('DELETED'); expect(out.completeness).not.toBe('PROVEN');
    expect(w.kvs.rawKeys('').slice().sort()).toEqual(before);
  }, 240_000);

  it.each(NO_TENANT)('CONTINUE of a job that recorded NO tenant prefixes (written without identity) never reports DELETED/PROVEN while phase6 keys exist: %s', async (_n, ctx) => {
    const w = mkRtWorld(vi, 'nt-cont1'); H.world = w;
    await w.runAsync(() => seedAllLegacyFamilies());
    const pv: any = (await w.runAsync(() => call({ action: 'PREVIEW' }, { accountId: ADMIN, cloudId: SEED_TENANT }))).value;
    const rec: any = w.kvs.rawGet(DELETE_TOKEN_KEY);
    // The job such an earlier (identity-less) CONFIRM would have opened: the authorised key list an identity-less preview could enumerate (no tenant-first keys), tenantPrefixes recorded as none.
    const keep = (rec.keys as string[]).map((k, i) => [k, rec.hashes[i]] as const).filter(([k]) => !/^cloud-store-1:phase6_/.test(k));
    expect(keep.length).toBeLessThan(rec.keys.length);
    w.kvs.rawSet(DELETE_JOB_KEY, { jobId: 'b'.repeat(32), startedAtMs: Date.now(), fingerprintRef: String(rec.fingerprint).slice(0, 16), keys: keep.map((x) => x[0]), hashes: keep.map((x) => x[1]), ptr: rec.ptr ?? {}, legacy: rec.legacy ?? null, mode: rec.mode, completeness: rec.completeness, range: rec.range ?? null, tenantPrefixes: [] });
    const p6 = phase6(w); expect(p6.length).toBe(3);
    let r: any = null; let claimed = false;
    for (let i = 0; i < 60; i++) {
      const inv: any = await w.runAsync(() => call({ action: 'CONTINUE' }, ctx));
      expect(inv.status, `invocation ${String(inv.error)}`).toBe('COMPLETED');
      r = inv.value;
      if (r?.status === 'DELETED' || r?.completeness === 'PROVEN') claimed = true;
      if (r?.status !== 'IN_PROGRESS') break;
    }
    expect(claimed, `result ${JSON.stringify({ status: r?.status, reasonCode: r?.reasonCode, completeness: r?.completeness })}`).toBe(false);
    expect(r).toMatchObject({ completeness: 'IDENTIFIED_ONLY' }); expect(r.status).toBe('DELETED_IDENTIFIED');
    expect(phase6(w), 'the phase6 keys are untouched').toEqual(p6);
    void pv;
  }, 240_000);
});
