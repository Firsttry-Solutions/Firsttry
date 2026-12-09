/**
 * R77 F100 phase-10 optional-chaining findings: targeted negative controls.
 *  1. src/access-review/immutability.ts:81  `stateWithoutHash?.hashVersion`
 *  2. src/resolvers/ft_deleteSnapshots_v1.ts:66  `request?.context`, `id?.cloudId`, `c?.cloudId`
 * Each control feeds the failing/undefined shape and asserts the observable behaviour (no assertion is weakened; nothing here changes product code).
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => {
  const m = (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world);
  const { withEntityQuery } = await import('../support/runtimeA/entityQuery.mts');
  const kvs = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  return { ...m, kvs, default: kvs };
});
import { checkStateHash, computeStateHash } from '../../src/access-review/immutability';
import { mkRtWorld } from '../support/runtimeA/rig.mts';
import { handler } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { seedAllLegacyFamilies, SEED_TENANT } from '../support/legacyFamilySeeds.mts';

describe('F100 immutability.ts:81 checkStateHash optional chain', () => {
  const stored = computeStateHash({ a: 1 });
  it.each([[undefined], [null]])('a missing state (%s) never verifies: it throws or returns ok=false, never ok=true', (state) => {
    let res: any; let threw = false;
    try { res = checkStateHash(state, stored); } catch { threw = true; }
    expect(threw || res.ok === false).toBe(true);
    expect(res?.ok).not.toBe(true);
  });
  it.each([[undefined], [null], [''], [7]])('a missing/invalid stored hash (%s) is refused with NO_STORED_HASH even for a real state', (h) => {
    expect(checkStateHash({ a: 1 }, h as any)).toMatchObject({ ok: false, reason: 'NO_STORED_HASH' });
  });
  it('control: the chain does not turn a v2-tagged state into a legacy pass (tag read from the state itself)', () => {
    expect(checkStateHash({ a: 1, hashVersion: 'hv:9' }, stored)).toMatchObject({ ok: false, reason: 'UNKNOWN_VERSION' });
  });
  it('control: a correct legacy state still verifies (the check is not vacuous)', () => {
    expect(checkStateHash({ a: 1 }, stored)).toMatchObject({ ok: true, version: 'hv:1-legacy' });
  });
});

describe('F100 ft_deleteSnapshots_v1.ts:66 tenantPrefixesOf optional chain', () => {
  const ADMIN = 'admin-f100-account-id';
  const run = async (w: any, context: any) => {
    const call = (payload: any) => handler({ payload, context });
    const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value;
    if (p.status !== 'PREVIEW') return { p, r: p };
    let r: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value;
    for (let i = 0; i < 120 && r.status === 'IN_PROGRESS'; i++) r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
    return { p, r };
  };
  const tenantKeys = (w: any) => w.kvs.rawKeys('').filter((k: string) => k.startsWith(`${SEED_TENANT}:phase6_`));
  it.each([[undefined], [null], [{}], [{ accountId: '' }]])('a request with no usable administrator context (%j) is refused before anything is read or deleted', async (context) => {
    const w = mkRtWorld(vi, 'f100-noadmin'); H.world = w;
    await w.runAsync(() => seedAllLegacyFamilies());
    const before = w.kvs.rawKeys('').length;
    const out: any = (await w.runAsync(() => handler({ payload: { action: 'PREVIEW' }, context }))).value;
    expect(out).toMatchObject({ ok: false, reasonCode: 'NO_ADMIN_CONTEXT' });
    expect(w.kvs.rawKeys('').length).toBe(before);
  }, 120_000);
  it('with an administrator but NO tenant identity the chain yields no tenant prefixes: tenant-first keys survive (documented limit) - recorded, with the response status', async () => {
    const w = mkRtWorld(vi, 'f100-noid'); H.world = w;
    await w.runAsync(() => seedAllLegacyFamilies());
    expect(tenantKeys(w).length, 'precondition: tenant-first keys exist').toBeGreaterThan(0);
    const { r } = await run(w, { accountId: ADMIN });
    const survivors = tenantKeys(w).length;
    // Evidence, not an endorsement: the tool reports the outcome below while tenant-first keys remain.
    require('node:fs').appendFileSync(process.env.F100_OUT || '/dev/null', 'F100_NOID_OUTCOME ' + JSON.stringify({ status: r.status, completeness: r.completeness, survivors, limitationsMentionTenant: /tenant/i.test(JSON.stringify(r)) }) + '\n');
    expect(survivors).toBeGreaterThan(0);
  }, 240_000);
  it('control: with the installation identity the same data IS deleted (the chain is not what hides the keys when identity exists)', async () => {
    const w = mkRtWorld(vi, 'f100-id'); H.world = w;
    await w.runAsync(() => seedAllLegacyFamilies());
    await run(w, { accountId: ADMIN, cloudId: SEED_TENANT });
    expect(tenantKeys(w)).toEqual([]);
  }, 240_000);
});
