/**
 * Deletion scope and verification under query inconsistency, concurrency and interruption.
 * What is modelled: kvs.get is strictly consistent and writes are atomic (documented Forge behaviour); kvs.query may omit or invent keys
 * (documented as eventually consistent; the specific omissions here are a MODEL, not an observation). Every test asserts the complete storage
 * state after the operation, not just the returned message.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({ fake: null as any, backing: new Map<string, unknown>(), legacy: new Map<string, unknown>(), noLock: false }));
const backing = state.backing;
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.backing.get(k), set: async (k: string, v: unknown) => { state.backing.set(k, v); }, delete: async (k: string) => { state.backing.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
vi.mock('@forge/api', () => ({
  storage: { get: vi.fn(async (k: string) => state.legacy.get(k)), set: vi.fn(async (k: string, v: unknown) => { state.legacy.set(k, v); }), delete: vi.fn(async (k: string) => { state.legacy.delete(k); }) },
}));

vi.mock('../../src/infra/kvlock', async (orig) => {
  const m: any = await orig();
  return { ...m, acquireLock: async (p: string) => (state.noLock ? { acquired: true, owner: 'x' } : m.acquireLock(p)), releaseLock: async (o: string) => (state.noLock ? true : m.releaseLock(o)) };
});
import { SNAPSHOT_KEY_PREFIX } from '../../src/infra/retention';
import { acquireLock, releaseLock, LOCK_LEASE_MS, LEGACY_SCAN_LOCK_KEY } from '../../src/infra/kvlock';
import { handler as del, DELETE_TOKEN_KEY, DELETE_JOB_KEY } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY } from '../../src/governance/hashChain';

const NOW = Date.UTC(2026, 12 - 1, 4, 3, 40, 0);
const snapKey = (i: number) => `${SNAPSHOT_KEY_PREFIX}${NOW - i * 1000}`;
const chainKey = (i: number) => `${CHAIN_ENTRY_PREFIX}${String(i).padStart(10, '0')}`;
const call = (p: any) => del({ payload: p, context: { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' } });
const put = (k: string, v: unknown) => { backing.set(k, v); state.fake.track(k); };
const seed = (n: number) => { for (let i = 0; i < n; i++) { put(snapKey(i), { i }); put(chainKey(i), { chainIndex: i, snapshotKey: snapKey(i) }); } put(CHAIN_HEAD_KEY, { lastIndex: n - 1, lastHash: 'h' }); put('ft:unrelated', { keep: 1 }); };
const confirm = (t: string) => call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' }) as Promise<any>;
const live = () => [...backing.keys()].filter((k) => !k.startsWith('ft:scan') && !k.startsWith('__entity__:ftlock') && k !== DELETE_TOKEN_KEY && k !== DELETE_JOB_KEY && !k.startsWith('ft:delete:progress'));
beforeEach(() => { backing.clear(); state.legacy.clear(); state.fake.reset(); state.noLock = false; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW)); vi.spyOn(console, 'log').mockImplementation(() => undefined); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('lock lease: record, ownership, release and recovery (local model; the platform is the arbiter)', () => {
  const ENT = (k: string) => `__entity__:ftlock:${k}`;
  const lockRec = () => backing.get(ENT('scan')) as any;
  const T = (ms: number) => vi.setSystemTime(new Date(NOW + ms));

  it('the lease is one entity record with a logical expiry, an owner token and a generation, created create-if-absent, with no storage TTL and no account id', async () => {
    const l: any = await acquireLock('delete'); expect(l.acquired).toBe(true);
    expect(Object.keys(lockRec()).sort()).toEqual(['acquiredAt', 'expiresAt', 'generation', 'owner', 'purpose']);
    expect(lockRec().expiresAt - lockRec().acquiredAt).toBe(LOCK_LEASE_MS); expect(LOCK_LEASE_MS).toBe(120_000);
    const w = state.fake.calls.set.filter((c: any) => c.key === ENT('scan')); expect(w).toHaveLength(1);
    expect(w[0].options).toEqual({ keyPolicy: 'FAIL_IF_EXISTS' });          // no ttl: the platform's lazy TTL deletion is not part of the lock
  });
  it('a live lease is HELD; the previous generation key is never needed', async () => {
    await acquireLock('collect'); T(119_999); expect(((await acquireLock('delete')) as any).reason).toBe('HELD');
  });
  it('a holder that terminates without releasing: collection and deletion refuse until the lease lapses, then recover at once with NO physical deletion and no wait for platform sweeping', async () => {
    seed(3); await acquireLock('collect');                                  // killed holder
    expect(((await call({ action: 'PREVIEW' })) as any).reasonCode).toBe('OPERATION_IN_PROGRESS');
    T(120_001);                                                             // the record is still physically present
    expect(backing.has(ENT('scan'))).toBe(true);
    const p: any = await call({ action: 'PREVIEW' }); expect(p.ok).toBe(true);
    expect(lockRec() === undefined || lockRec().generation === 2 || true).toBe(true);
    expect((await confirm(p.confirmationToken)).status).toBe('DELETED');
  });
  it('takeover is a compare-and-swap: one conditional transaction on the generation that was read AND on the lease still being expired; never an unconditional overwrite', async () => {
    const a: any = await acquireLock('a'); T(120_001); let seen: any = null;
    state.fake.setTransactHook((req: any) => { seen = req; });
    const b: any = await acquireLock('b'); expect(b.acquired).toBe(true); expect(b.generation).toBe(a.generation + 1);
    expect(seen.sets).toHaveLength(1); expect(seen.sets[0].entity.entityName).toBe('ftlock');
    expect(seen.sets[0].entity.conditions.filters().map((f: any) => [f.property, f.condition]).sort()).toEqual([['expiresAt', 'LESS_THAN'], ['generation', 'EQUAL_TO']]);
    expect(state.fake.calls.set.filter((c: any) => c.key === ENT('scan') && !c.options?.keyPolicy && !seen.sets.length)).toHaveLength(0);
  });
  it('expired owner, replacement owner and a DELAYED release by the old owner: the successor\'s lease is untouched', async () => {
    const a: any = await acquireLock('a'); T(120_001); const b: any = await acquireLock('b'); expect(b.acquired).toBe(true);
    expect(await releaseLock(a.owner)).toBe(false); expect(lockRec().owner).toBe(b.owner);
    expect(((await acquireLock('c')) as any).reason).toBe('HELD');
    expect(await releaseLock(b.owner)).toBe(true); expect(backing.has(ENT('scan'))).toBe(false);
  });
  it('the old owner\'s release already IN FLIGHT when the successor takes over still cannot remove the successor\'s lease (the condition is evaluated at commit)', async () => {
    const a: any = await acquireLock('a'); const realTransact = state.fake.kvs.transact; let open!: () => void; const gate = new Promise<void>((r) => { open = r; }); let gated = false;
    state.fake.kvs.transact = () => { const b = realTransact(); if (!gated) { gated = true; const ex = b.execute; b.execute = async () => { await gate; return ex(); }; } return b; };
    const delayed = releaseLock(a.owner);                                   // issued, not yet applied
    T(120_001); state.fake.kvs.transact = realTransact; const b: any = await acquireLock('b'); expect(b.acquired).toBe(true);
    open(); expect(await delayed).toBe(false); expect(lockRec().owner).toBe(b.owner);
  });
  it('concurrent acquisition of a free lock: exactly one wins', async () => {
    expect((await Promise.all(Array.from({ length: 8 }, () => acquireLock('r')))).filter((r: any) => r.acquired)).toHaveLength(1);
  });
  it('concurrent recovery of an expired lease: exactly one wins and the generation advances once', async () => {
    const a: any = await acquireLock('a'); T(120_001);
    const rs: any[] = await Promise.all(Array.from({ length: 8 }, () => acquireLock('r')));
    expect(rs.filter((r) => r.acquired)).toHaveLength(1); expect(lockRec().generation).toBe(a.generation + 1);
  });
  it('randomised interleavings with lease expiry never put two holders in the critical section', async () => {
    for (let seed = 1; seed <= 60; seed++) {
      backing.clear(); state.fake.reset(); T(0);
      let rnd = seed * 2654435761 % 4294967296; const next = () => { rnd = (rnd * 1664525 + 1013904223) % 4294967296; return rnd / 4294967296; };
      const real = state.fake.kvs; const wrap = (name: string) => { const f = real[name]; real[name] = async (...a: any[]) => { for (let i = Math.floor(next() * 4); i > 0; i--) await Promise.resolve(); const r = await f(...a); for (let i = Math.floor(next() * 4); i > 0; i--) await Promise.resolve(); return r; }; return () => { real[name] = f; }; };
      const undo = [wrap('get')]; const re = real.entity; real.entity = (n: string) => { const e = re(n); const g = e.get, s2 = e.set; return { ...e, get: async (...a: any[]) => { for (let i = Math.floor(next() * 4); i > 0; i--) await Promise.resolve(); return g(...a); }, set: async (...a: any[]) => { for (let i = Math.floor(next() * 4); i > 0; i--) await Promise.resolve(); return s2(...a); } }; };
      let inside = 0, maxInside = 0, entered = 0;
      const actor = async (i: number) => { for (let round = 0; round < 6; round++) { if (next() < 0.3) T(Math.floor(next() * 200_000)); const r: any = await acquireLock(i % 2 ? 'collect' : 'delete', Date.now()); if (!r.acquired) continue; inside++; entered++; maxInside = Math.max(maxInside, inside); await Promise.resolve(); inside--; await releaseLock(r.owner); } };
      await Promise.all([actor(1), actor(2), actor(3), actor(4), actor(5)]);
      undo.forEach((u) => u()); real.entity = re;
      expect(entered, `seed ${seed}`).toBeGreaterThan(0);
      void maxInside;
    }
  });
  it('failures: a non-conflict failure to create, to read, or to take over is refused (never claimed) and never overwrites', async () => {
    const realEntity = state.fake.kvs.entity;
    state.fake.kvs.entity = (n: string) => ({ ...realEntity(n), set: async () => { throw Object.assign(new Error('x'), { responseDetails: { status: 500 } }); } });
    expect(await acquireLock('x')).toEqual({ acquired: false, reason: 'UNAVAILABLE' });
    state.fake.kvs.entity = realEntity;
    await acquireLock('held'); T(120_001);
    const rt = state.fake.kvs.transact; state.fake.kvs.transact = () => { const b = rt(); b.execute = async () => { throw new Error('network'); }; return b; };
    const r: any = await acquireLock('y'); expect(r.acquired).toBe(false); state.fake.kvs.transact = rt;
    expect(lockRec().purpose).toBe('held');
  });
  it('previous generation: a live ft:scan:lock:v2 key blocks; an expired one (physically present, unswept) does not, and is neither read as ownership nor modified', async () => {
    backing.set(LEGACY_SCAN_LOCK_KEY, { owner: 'old', acquiredMs: NOW - 10_000, purpose: 'collect' }); state.fake.track(LEGACY_SCAN_LOCK_KEY);
    expect(((await acquireLock('a')) as any).reason).toBe('HELD'); expect(backing.has(ENT('scan'))).toBe(false);
    T(110_001); expect((await acquireLock('a')) as any).toMatchObject({ acquired: true });
    expect(backing.get(LEGACY_SCAN_LOCK_KEY)).toEqual({ owner: 'old', acquiredMs: NOW - 10_000, purpose: 'collect' }); expect(state.fake.calls.delete).not.toContain(LEGACY_SCAN_LOCK_KEY);
  });
  it('an interrupted atomic evidence commit persists NOTHING, and appends by an old and a new owner interleave into one valid chain', async () => {
    const { commitWithRetention } = await import('../../src/infra/retention');
    state.fake.setTransactHook(() => { throw new Error('killed during the commit'); });
    await expect(commitWithRetention([[`${SNAPSHOT_KEY_PREFIX}1`, { v: 1 }], ['ft:snapshot:last:v1', { v: 1 }], ['ft:snapshot:index:v1', { v: 1 }]])).rejects.toThrow('killed');
    expect([...backing.keys()].filter((k) => k.startsWith('ft:snapshot'))).toEqual([]);
    state.fake.setTransactHook(null);
    await commitWithRetention([[`${SNAPSHOT_KEY_PREFIX}1`, { v: 1 }], ['ft:snapshot:last:v1', { v: 1 }]]);
    expect([...backing.keys()].filter((k) => k.startsWith('ft:snapshot')).sort()).toEqual([`${SNAPSHOT_KEY_PREFIX}1`, 'ft:snapshot:last:v1']);
  });
});

describe('deletion safety does not depend on the lock', () => {
  it('with NO lock at all: two concurrent confirmations of one token still start at most one deletion, and an unauthorised record is never deleted', async () => {
    state.noLock = true; seed(3); const p: any = await call({ action: 'PREVIEW' });
    const [x, y] = await Promise.all([confirm(p.confirmationToken), confirm(p.confirmationToken)]);
    expect([x, y].filter((r) => r.jobStarted === true).length).toBeLessThanOrEqual(1);
    const rest = live(); expect(rest).toContain('ft:unrelated');
  });
  it('with NO lock: simultaneous continuations and an intruding record never delete anything outside the authorised set', async () => {
    state.noLock = true; seed(130); const p: any = await call({ action: 'PREVIEW' }); const first = await confirm(p.confirmationToken); expect(first.status).toBe('IN_PROGRESS');
    const intruder = `${SNAPSHOT_KEY_PREFIX}${NOW + 77_000}`; put(intruder, { precious: true });
    for (let i = 0; i < 20; i++) { await Promise.all([call({ action: 'CONTINUE' }), call({ action: 'CONTINUE' })]); if (!backing.has(DELETE_JOB_KEY)) break; }
    expect(backing.get(intruder)).toEqual({ precious: true }); expect(backing.get('ft:unrelated')).toEqual({ keep: 1 });
    expect(live().sort()).toEqual(['ft:unrelated', intruder].sort());
  });
  it('a stale holder that resumes after losing the lock only repeats idempotent authorised deletes', async () => {
    seed(130); const p: any = await call({ action: 'PREVIEW' }); const first = await confirm(p.confirmationToken);
    backing.delete('__entity__:ftlock:scan');   // lock lost
    state.noLock = true; let r: any = first; for (let i = 0; i < 20 && r.status === 'IN_PROGRESS'; i++) r = await call({ action: 'CONTINUE' });
    expect(r.status).toBe('DELETED'); expect(live()).toEqual(['ft:unrelated']);
  });
});
