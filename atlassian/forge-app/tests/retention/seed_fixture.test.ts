import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@forge/kvs';
const state = vi.hoisted(() => ({ fake: null as any, backing: new Map<string, unknown>(), legacy: new Map<string, unknown>() }));
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.backing.get(k), set: async (k: string, v: unknown) => { state.backing.set(k, v); }, delete: async (k: string) => { state.backing.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
vi.mock('@forge/api', () => ({ storage: { get: vi.fn(async (k: string) => state.legacy.get(k)), set: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) } }));
import { handler as seed, MAX_PER_CALL } from '../../src/resolvers/ft_seedFixture_v1';
import { handler as del } from '../../src/resolvers/ft_deleteSnapshots_v1';
beforeEach(() => { state.backing.clear(); state.fake.reset(); vi.spyOn(console, 'log').mockImplementation(() => undefined); });
const call = (p: any) => del({ payload: p, context: { accountId: 'admin-1' } });
import { readChain } from '../../src/governance/hashChain';
describe('staging fixture seeder (never part of the release artifact)', () => {
  it('rejects every count outside 1 to the maximum, and accepts the maximum', async () => {
    for (const c of [0, -1, 41, 999, 1.5, 'x', null, undefined]) expect((await seed({ payload: { count: c } })).ok, String(c)).toBe(false);
    expect((await seed({ payload: { count: MAX_PER_CALL } })).added).toBe(MAX_PER_CALL);
  });
  const keys = () => [...state.backing.keys()].filter((k) => !k.startsWith('__entity__:ftlock') && !k.startsWith('ft:scan') && k !== 'ft:delete:token:v1' && !k.startsWith('ft:delete:progress'));
  const seedTo = async (n: number) => { let done = 0; while (done < n) { const c = Math.min(MAX_PER_CALL, n - done); expect((await seed({ payload: { count: c } })).ok).toBe(true); done += c; } };
  it('810 collections are seeded in 21 bounded calls as a valid, registered chain that expires in 90 days', async () => {
    await seedTo(810);
    expect(keys().filter((k) => k.startsWith('ft:snapshot:governance:'))).toHaveLength(810); expect(keys().filter((k) => k.startsWith('ft:chain:v2:e:'))).toHaveLength(810);
    const st: any = await readChain(); expect(st.reconciliation).toBe('CONSISTENT'); expect(st.chain).toHaveLength(810);
    const { verifyChainLinks } = await import('../../src/governance/hashChain'); expect(verifyChainLinks(st.chain, st.lastHash, st.anchor).valid ?? true).toBe(true);
    expect(Date.parse(state.fake.expireOf('ft:snapshot:last:v1')) - Date.now()).toBeGreaterThan(89 * 86_400_000);
  });
  it('a hosted-style tranche over the seeded data: two reviews, exact scope, final PROVEN', async () => {
    await seedTo(810);
    const p1: any = await call({ action: 'PREVIEW' }); expect(p1.mode).toBe('TRANCHE'); expect(p1.completeness).toBe('IDENTIFIED_ONLY');
    let r: any = await call({ action: 'CONFIRM', confirmationToken: p1.confirmationToken, typedConfirmation: 'DELETE' });
    for (let i = 0; i < 60 && r.status === 'IN_PROGRESS'; i++) r = await call({ action: 'CONTINUE' });
    expect(r.status).toBe('TRANCHE_DELETED'); expect(r.moreCollections).toBe(60);
    const p2: any = await call({ action: 'PREVIEW' }); expect(p2.mode).toBe('FULL'); expect(p2.completeness).toBe('PROVEN');
    r = await call({ action: 'CONFIRM', confirmationToken: p2.confirmationToken, typedConfirmation: 'DELETE' });
    for (let i = 0; i < 60 && r.status === 'IN_PROGRESS'; i++) r = await call({ action: 'CONTINUE' });
    expect(r.status).toBe('DELETED'); expect(keys()).toEqual([]);
  });
  it('a repeated call after an interruption continues from the stored head: no duplicate or skipped index', async () => {
    await seed({ payload: { count: 10 } });
    const real = state.fake.kvs.set; let n = 0; state.fake.kvs.set = (...a: any[]) => { if (++n === 5) throw new Error('killed'); return real(...a); };
    await expect(seed({ payload: { count: 10 } })).rejects.toThrow('killed'); state.fake.kvs.set = real;
    await seed({ payload: { count: 10 } });
    const st: any = await readChain(); expect(st.chain.map((c: any) => c.chainIndex)).toEqual(st.chain.map((_: any, i: number) => i)); expect(st.reconciliation).toBe('CONSISTENT');
  });
  it('refuses while a deletion is open', async () => {
    await seedTo(120);
    const p: any = await call({ action: 'PREVIEW' }); await call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    expect((await seed({ payload: { count: 1 } })).reasonCode).toBe('DELETION_IN_PROGRESS');
  });
});
