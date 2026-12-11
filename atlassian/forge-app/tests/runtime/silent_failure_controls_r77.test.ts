/**
 * R77 silent-failure controls: behavioural proof for the discarded failures that were FIXED (each test fails on the previous code).
 *  1. kvlock.acquireLock: a lost take-over race whose read-back FAILS is UNAVAILABLE, never HELD (HELD claims "another collection or deletion is running", which was not observed).
 *  2. shared/outcome.attempt: a failure is data ({ ok:false, code }), the code carries the error CLASS and never the message (no key names or tenant data).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({ fake: null as any, backing: new Map<string, unknown>() }));
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.backing.get(k), set: async (k: string, v: unknown) => { state.backing.set(k, v); }, delete: async (k: string) => { state.backing.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
import { acquireLock } from '../../src/infra/kvlock';
import { attempt, failureLedger } from '../../src/shared/outcome';

const NOW = Date.UTC(2026, 12 - 1, 4, 3, 40, 0);
beforeEach(() => { state.backing.clear(); state.fake.reset(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW)); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('kvlock lost-race read-back', () => {
  const expire = async () => { await acquireLock('holder'); vi.setSystemTime(new Date(NOW + 120_001)); };
  it('control: a lost take-over race whose read-back SUCCEEDS and shows another owner is HELD (unchanged)', async () => {
    await expire();
    const rt = state.fake.kvs.transact; state.fake.kvs.transact = () => { const b = rt(); b.execute = async () => { throw new Error('conflict'); }; return b; };
    const r: any = await acquireLock('rival'); state.fake.kvs.transact = rt;
    expect(r).toEqual({ acquired: false, reason: 'HELD' });
  });
  it('a lost take-over race whose read-back FAILS is UNAVAILABLE, not HELD (fails on the previous code, which swallowed the read failure and answered HELD)', async () => {
    await expire();
    const rt = state.fake.kvs.transact; state.fake.kvs.transact = () => { const b = rt(); b.execute = async () => { throw new Error('conflict'); }; return b; };
    const realEntity = state.fake.kvs.entity; let gets = 0;
    state.fake.kvs.entity = (n: string) => { const e = realEntity(n); return { ...e, get: async (k: string) => { gets++; if (gets >= 2) throw new Error('storage unavailable'); return e.get(k); } }; };
    const r: any = await acquireLock('rival');
    state.fake.kvs.transact = rt; state.fake.kvs.entity = realEntity;
    expect(gets).toBeGreaterThanOrEqual(2);
    expect(r).toEqual({ acquired: false, reason: 'UNAVAILABLE' });
  });
  it('a lost race whose read-back shows OUR owner token is acquired (the response was lost, the write landed)', async () => {
    await expire();
    const rt = state.fake.kvs.transact; const realEntity = state.fake.kvs.entity;
    state.fake.kvs.transact = () => { const b = rt(); const ex = b.execute; b.execute = async () => { await ex(); throw new Error('response lost'); }; return b; };
    const r: any = await acquireLock('rival'); state.fake.kvs.transact = rt; state.fake.kvs.entity = realEntity;
    expect(r.acquired).toBe(true);
  });
});

describe('outcome.attempt / failureLedger', () => {
  it('success carries the value; failure carries a CLASS code and never the message', async () => {
    expect(await attempt('X', async () => 5)).toEqual({ ok: true, value: 5 });
    class StoreError extends Error {}
    const r = await attempt('DELETE', async () => { throw new StoreError('secret key ft:tenant:abc'); });
    expect(r).toEqual({ ok: false, code: 'DELETE:StoreError' });
    expect(JSON.stringify(r)).not.toContain('secret');
    expect(await attempt('Y', async () => { throw 'plain string'; })).toEqual({ ok: false, code: 'Y:string' });
  });
  it('the ledger counts every failure and keeps a bounded set of distinct codes', () => {
    const l = failureLedger(2); for (const c of ['A', 'A', 'B', 'C']) l.record(c);
    expect(l.count).toBe(4); expect(l.codes).toEqual(['A', 'B']);
  });
});
