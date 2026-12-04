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
describe('staging fixture seeder (never part of the release artifact)', () => {
  it('rejects every count outside 1 to the maximum, and accepts the maximum', async () => {
    for (const c of [0, -1, 26, 999, 1.5, 'x', null, undefined]) expect((await seed({ payload: { count: c } })).ok, String(c)).toBe(false);
    expect((await seed({ payload: { count: MAX_PER_CALL } })).added).toBe(MAX_PER_CALL);
  });
  it('120 seeded collections are registered, expire in 90 days, and a deletion over them is multi-batch, exact and PROVEN', async () => {
    for (let i = 0; i < 5; i++) expect((await seed({ payload: { count: 24 } })).ok).toBe(true);
    const keys = () => [...state.backing.keys()].filter((k) => !k.startsWith('__entity__:ftlock') && !k.startsWith('ft:scan') && k !== 'ft:delete:token:v1' && !k.startsWith('ft:delete:progress'));
    expect(keys().filter((k) => k.startsWith('ft:snapshot:governance:'))).toHaveLength(120); expect(keys().filter((k) => k.startsWith('ft:chain:v2:e:'))).toHaveLength(120);
    expect(Date.parse(state.fake.expireOf('ft:snapshot:last:v1')) - Date.now()).toBeGreaterThan(89 * 86_400_000);
    const p: any = await call({ action: 'PREVIEW' }); expect(p.completeness).toBe('PROVEN'); expect(p.mode).toBe('FULL');
    let r: any = await call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }); expect(r.status).toBe('IN_PROGRESS');
    for (let i = 0; i < 20 && r.status === 'IN_PROGRESS'; i++) r = await call({ action: 'CONTINUE' });
    expect(r.status).toBe('DELETED'); expect(r.deleted).toBeGreaterThanOrEqual(240); expect(keys()).toEqual([]);
  });
  it('refuses while a deletion is open', async () => {
    await seed({ payload: { count: 25 } }); await seed({ payload: { count: 25 } }); await seed({ payload: { count: 25 } });
    const p: any = await call({ action: 'PREVIEW' }); await call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    expect((await seed({ payload: { count: 1 } })).reasonCode).toBe('DELETION_IN_PROGRESS');
  });
});
