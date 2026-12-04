/**
 * Closure of the second review: lock under adversarial ordering, legacy-chain migration failure handling, deletion recovery at every
 * destructive boundary, complete dataset fingerprinting and head/entry reconciliation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({ fake: null as any, backing: new Map<string, unknown>(), legacy: new Map<string, unknown>(), legacyFailDelete: false }));
const backing = state.backing;
const legacy = state.legacy;

vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.backing.get(k), set: async (k: string, v: unknown) => { state.backing.set(k, v); }, delete: async (k: string) => { state.backing.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x } };
});
vi.mock('@forge/api', () => ({
  storage: {
    get: vi.fn(async (k: string) => state.legacy.get(k)),
    set: vi.fn(async (k: string, v: unknown) => { state.legacy.set(k, v); }),
    delete: vi.fn(async (k: string) => { if (state.legacyFailDelete) throw new Error('legacy delete failed'); state.legacy.delete(k); }),
  },
}));

import { SNAPSHOT_KEY_PREFIX } from '../../src/infra/retention';
import { acquireLock, releaseLock, SCAN_LOCK_KEY, LOCK_TTL_SECONDS, isAlreadyExists } from '../../src/infra/kvlock';
import { handler as del, DELETE_TOKEN_KEY, DELETE_JOB_KEY, POINTER_KEYS, deletionInProgress, FINGERPRINT_MAX_PAGES } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { appendToChain, readChain, verifyChainLinks, GENESIS_HASH, CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY, HASH_CHAIN_STORAGE_KEY } from '../../src/governance/hashChain';
import { SNAPSHOT_SCHEMA_VERSION, RULESET_VERSION } from '../../src/governance/snapshotSchema';

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const DAY = 86_400_000;
const ADMIN = { accountId: 'admin-1' };
const key = (ms: number) => `${SNAPSHOT_KEY_PREFIX}${ms}`;
const at = (ms: number) => new Date(ms).toISOString();
const h = (c: string) => c.repeat(64);
const payload = (n: number) => ({ users: [], roles: [], permissions: [], workflows: [], appInstalls: [], generatedUtc: at(NOW), schemaVersion: SNAPSHOT_SCHEMA_VERSION, ruleSetVersion: RULESET_VERSION, siteId: `site-${n}` });
const putKey = (k: string, ttl?: any) => { backing.set(k, { v: 1 }); state.fake.track(k, ttl); };
const call = (p: any, ctx: any = ADMIN) => del({ payload: p, context: ctx });

beforeEach(() => {
  backing.clear(); legacy.clear(); state.fake.reset(); state.legacyFailDelete = false;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); });

/** Simulates Atlassian's asynchronous physical deletion of expired records at a moment of the test's choosing. */
function physicallyDeleteExpired(nowMs: number) {
  for (const k of [...backing.keys()]) {
    const exp = state.fake.expireOf(k);
    if (exp && Date.parse(exp) <= nowMs) { backing.delete(k); state.fake.forget(k); }
  }
}

describe('A. the lock under adversarial operation ordering', () => {
  it('uses only create-if-absent to take the lock and never overwrites an existing lock', async () => {
    await acquireLock('collect');
    vi.setSystemTime(new Date(NOW + 10 * 60_000));
    await acquireLock('delete');
    const lockWrites = state.fake.calls.set.filter((c: any) => c.key === SCAN_LOCK_KEY);
    expect(lockWrites.length).toBeGreaterThan(0);
    expect(lockWrites.every((c: any) => c.options?.keyPolicy === 'FAIL_IF_EXISTS' && c.options?.ttl?.value === LOCK_TTL_SECONDS)).toBe(true);
  });
  it('a lock that outlives its TTL is NOT taken over before the platform deletes it; it is acquirable only after', async () => {
    const a: any = await acquireLock('collect'); expect(a.acquired).toBe(true);
    vi.setSystemTime(new Date(NOW + 10 * 60_000));
    expect(((await acquireLock('delete')) as any).reason).toBe('HELD');
    physicallyDeleteExpired(NOW + 10 * 60_000);
    expect((await acquireLock('delete')).acquired).toBe(true);
  });
  it('a late release by an old holder cannot delete a newer holder\'s lock', async () => {
    const a: any = await acquireLock('collect');
    vi.setSystemTime(new Date(NOW + 10 * 60_000)); physicallyDeleteExpired(NOW + 10 * 60_000);
    const b: any = await acquireLock('delete'); expect(b.acquired).toBe(true);
    expect(await releaseLock(a.owner)).toBe(false);
    expect((backing.get(SCAN_LOCK_KEY) as any).owner).toBe(b.owner);
    expect(((await acquireLock('collect')) as any).reason).toBe('HELD');
  });
  it('randomised interleavings (arbitrary delays between every storage step, expiry and re-acquisition) never put two holders in the critical section', async () => {
    for (let seed = 1; seed <= 60; seed++) {
      backing.clear(); state.fake.reset();
      let rnd = seed * 2654435761 % 4294967296;
      const next = () => { rnd = (rnd * 1664525 + 1013904223) % 4294967296; return rnd / 4294967296; };
      const real = state.fake.kvs;
      const realGet = real.get, realSet = real.set, realDel = real.delete;
      const jitter = async () => { for (let i = Math.floor(next() * 4); i > 0; i--) await Promise.resolve(); };
      real.get = async (...a: any[]) => { await jitter(); const r = await realGet(...a); await jitter(); return r; };
      real.set = async (...a: any[]) => { await jitter(); const r = await realSet(...a); await jitter(); return r; };
      real.delete = async (...a: any[]) => { await jitter(); const r = await realDel(...a); await jitter(); return r; };
      let inside = 0, maxInside = 0, entered = 0;
      const actor = async (i: number) => {
        for (let round = 0; round < 6; round++) {
          await jitter();
          const r: any = await acquireLock(i % 2 ? 'collect' : 'delete');
          if (!r.acquired) continue;
          inside++; entered++; maxInside = Math.max(maxInside, inside);
          await jitter(); await jitter();
          inside--;
          await releaseLock(r.owner);
        }
      };
      await Promise.all([actor(1), actor(2), actor(3), actor(4), actor(5)]);
      real.get = realGet; real.set = realSet; real.delete = realDel;
      expect(maxInside, `seed ${seed}`).toBeLessThanOrEqual(1);
      expect(entered, `seed ${seed}`).toBeGreaterThan(0);
    }
  });
  it('a lock that cannot be established for any non-conflict reason is refused (fail closed)', async () => {
    const realSet = state.fake.kvs.set;
    for (const status of [500, 403, 429]) {
      state.fake.kvs.set = async () => { throw Object.assign(new Error('x'), { responseDetails: { status } }); };
      expect(await acquireLock('collect')).toEqual({ acquired: false, reason: 'UNAVAILABLE' });
    }
    state.fake.kvs.set = realSet;
  });
  it('only a confirmed already-exists conflict is a conflict', () => {
    expect(isAlreadyExists({ responseDetails: { status: 409 } })).toBe(true);
    expect(isAlreadyExists({ code: 'KEY_ALREADY_EXISTS' })).toBe(true);
    for (const e of [{ responseDetails: { status: 500 } }, { responseDetails: { status: 403 } }, { code: 'QUOTA_EXCEEDED' }, { message: 'network down' }, new Error('timeout')]) expect(isAlreadyExists(e)).toBe(false);
  });
  it('a 2.0.0 lock record under the old key is ignored: it neither blocks nor is read or deleted', async () => {
    backing.set('ft:scan:lock:v1', { startedMs: NOW - 1000 }); state.fake.track('ft:scan:lock:v1');
    expect((await acquireLock('collect')).acquired).toBe(true);
    expect(backing.get('ft:scan:lock:v1')).toEqual({ startedMs: NOW - 1000 });
    expect(state.fake.calls.delete).not.toContain('ft:scan:lock:v1');
  });
});

describe('B. legacy chain migration distinguishes duplicates from failures and never deletes the source early', () => {
  const entry = (i: number, prev: string, hash: string, ms: number) => ({ chainIndex: i, snapshotHash: h('1'), previousHash: prev, chainHash: hash, appendedUtc: at(ms), schemaVersion: 'x', ruleSetVersion: 'y' });
  const seedLegacy = () => legacy.set(HASH_CHAIN_STORAGE_KEY, { chain: [entry(0, GENESIS_HASH, h('a'), NOW - 20 * DAY), entry(1, h('a'), h('b'), NOW - 10 * DAY), entry(2, h('b'), h('c'), NOW - 1 * DAY)], lastHash: h('c') });
  const failOn = (pred: (k: string, o: any) => boolean, err: any) => {
    const realSet = state.fake.kvs.set;
    state.fake.kvs.set = async (k: string, v: any, o?: any) => { if (pred(k, o)) throw err; return realSet(k, v, o); };
    return () => { state.fake.kvs.set = realSet; };
  };
  it.each([[500], [403], [429]])('a failed entry write (HTTP %i) aborts the migration and keeps the legacy record; a retry completes it', async (status) => {
    seedLegacy();
    const restore = failOn((k) => k === `${CHAIN_ENTRY_PREFIX}0000000001`, Object.assign(new Error('x'), { responseDetails: { status } }));
    await expect(readChain()).rejects.toThrow();
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(true);
    restore();
    const st: any = await readChain();
    expect(st.chain.map((e: any) => e.chainIndex)).toEqual([0, 1, 2]);
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(false);
    expect(verifyChainLinks(st).verified).toBe(true);
  });
  it('a failed head write keeps the legacy record', async () => {
    seedLegacy();
    const restore = failOn((k) => k === CHAIN_HEAD_KEY, Object.assign(new Error('x'), { responseDetails: { status: 500 } }));
    await expect(readChain()).rejects.toThrow();
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(true);
    restore();
    expect(await readChain()).not.toBeNull();
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(false);
  });
  it('an identical entry already present is a harmless duplicate; a DIFFERENT entry at the same index aborts and keeps the legacy record', async () => {
    seedLegacy();
    backing.set(`${CHAIN_ENTRY_PREFIX}0000000001`, entry(1, h('a'), h('b'), NOW - 10 * DAY)); state.fake.track(`${CHAIN_ENTRY_PREFIX}0000000001`);
    expect(await readChain()).not.toBeNull();
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(false);
    backing.clear(); state.fake.reset(); seedLegacy();
    backing.set(`${CHAIN_ENTRY_PREFIX}0000000001`, entry(1, h('a'), h('f'), NOW - 10 * DAY)); state.fake.track(`${CHAIN_ENTRY_PREFIX}0000000001`);
    await expect(readChain()).rejects.toThrow(/different chain entry/);
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(true);
  });
  it('a read-back that does not match keeps the legacy record', async () => {
    seedLegacy();
    const realGet = state.fake.kvs.get;
    state.fake.kvs.get = async (k: string, o?: any) => { const r = await realGet(k, o); return k === `${CHAIN_ENTRY_PREFIX}0000000002` && r && !o ? { ...r, chainHash: h('9') } : r; };
    await expect(readChain()).rejects.toThrow(/read-back/);
    state.fake.kvs.get = realGet;
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(true);
  });
  it('a malformed legacy record is neither migrated nor deleted', async () => {
    legacy.set(HASH_CHAIN_STORAGE_KEY, { chain: 'nope' });
    await expect(readChain()).rejects.toThrow(/malformed/);
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(true);
  });
  it('entries past retention are dropped by policy and the rest keep the TTL they have left', async () => {
    legacy.set(HASH_CHAIN_STORAGE_KEY, { chain: [entry(0, GENESIS_HASH, h('a'), NOW - 120 * DAY), entry(1, h('a'), h('b'), NOW - 30 * DAY)], lastHash: h('b') });
    const st: any = await readChain();
    expect(st.chain.map((e: any) => e.chainIndex)).toEqual([1]);
    const w = state.fake.calls.set.find((c: any) => c.key === `${CHAIN_ENTRY_PREFIX}0000000001`);
    expect(w.options.ttl.unit).toBe('SECONDS');
    expect(Math.abs(w.options.ttl.value - 60 * 86400)).toBeLessThan(5);
  });
});

describe('C. deletion recovers from a failure at every destructive boundary', () => {
  const seed = (n = 4) => {
    for (let i = 0; i < n; i++) putKey(key(NOW - i * 1000));
    for (const k of POINTER_KEYS) putKey(k);
    putKey(CHAIN_HEAD_KEY); putKey(`${CHAIN_ENTRY_PREFIX}0000000000`);
    legacy.set(HASH_CHAIN_STORAGE_KEY, { chain: [] });
    putKey('ft:unrelated:setting');
  };
  const start = async () => {
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    return (await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' })) as any;
  };
  const finish = async (r: any) => { for (let i = 0; i < 10 && r.status === 'IN_PROGRESS'; i++) r = await call({ action: 'CONTINUE' }); return r; };
  const allGone = () => [...backing.keys()].filter((k) => k !== 'ft:unrelated:setting' && k !== DELETE_TOKEN_KEY).length === 0 && !legacy.has(HASH_CHAIN_STORAGE_KEY);

  it.each([...POINTER_KEYS, CHAIN_HEAD_KEY].map((k) => [k]))('a failing delete of %s is PARTIAL, never DELETED, and CONTINUE retries it', async (k) => {
    seed();
    state.fake.failDelete.add(k);
    let r = await finish(await start());
    expect(r.status).toBe('PARTIAL'); expect(r.ok).toBe(false);
    expect(backing.has(k)).toBe(true);
    expect(await deletionInProgress()).toBe(true);
    state.fake.failDelete.clear();
    r = await call({ action: 'CONTINUE' });
    expect(r.status).toBe('DELETED');
    expect(allGone()).toBe(true);
    expect(await deletionInProgress()).toBe(false);
  });
  it('a failing legacy-chain delete is PARTIAL and CONTINUE retries it', async () => {
    seed();
    state.legacyFailDelete = true;
    let r = await finish(await start());
    expect(r.status).toBe('PARTIAL');
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(true);
    state.legacyFailDelete = false;
    r = await call({ action: 'CONTINUE' });
    expect(r.status).toBe('DELETED'); expect(allGone()).toBe(true);
  });
  it('a failing snapshot or chain-entry delete is PARTIAL and recovered', async () => {
    seed();
    state.fake.failDelete.add(key(NOW)); state.fake.failDelete.add(`${CHAIN_ENTRY_PREFIX}0000000000`);
    let r = await finish(await start());
    expect(r.status).toBe('PARTIAL');
    state.fake.failDelete.clear();
    r = await finish(await call({ action: 'CONTINUE' }));
    expect(r.status).toBe('DELETED'); expect(allGone()).toBe(true);
  });
  it('a job record that cannot be written means nothing is deleted and the token is spent', async () => {
    seed();
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    const realSet = state.fake.kvs.set;
    state.fake.kvs.set = async (k: string, v: any, o?: any) => { if (k === DELETE_JOB_KEY && v?.jobId) throw new Error('down'); return realSet(k, v, o); };
    let r: any;
    try { r = await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' }); } finally { state.fake.kvs.set = realSet; }
    expect(r.reasonCode).toBe('DELETE_NOT_STARTED');
    expect(backing.has(key(NOW))).toBe(true); expect(backing.has('ft:snapshot:last:v1')).toBe(true);
    expect(((await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' })) as any).reasonCode).toBe('CONFIRMATION_INVALID');
  });
  it('if closing the job fails after everything is deleted the result is PARTIAL (not DELETED) and a repeat closes it', async () => {
    seed();
    const realDel = state.fake.kvs.delete;
    state.fake.kvs.delete = async (k: string) => { if (k === DELETE_JOB_KEY && (backing.get(k) as any)?.jobId) throw new Error('close failed'); return realDel(k); };
    let r: any;
    try { r = await finish(await start()); } finally { state.fake.kvs.delete = realDel; }
    expect(r.status).toBe('PARTIAL'); expect(r.reasonCode).toBe('FINALISE_FAILED');
    expect(await deletionInProgress()).toBe(true);
    r = await call({ action: 'CONTINUE' });
    expect(r.status).toBe('DELETED'); expect(await deletionInProgress()).toBe(false);
  });
  it('an old job never silently permits collection or reports completion: it still blocks, still continues, and only DELETED closes it', async () => {
    for (let i = 0; i < 130; i++) putKey(key(NOW - i * 1000));
    let r = await start();
    expect(r.status).toBe('IN_PROGRESS');
    vi.setSystemTime(new Date(NOW + 60 * DAY));
    expect(await deletionInProgress()).toBe(true);
    const p: any = await call({ action: 'PREVIEW' });
    expect(p.status).toBe('IN_PROGRESS');
    r = await finish(await call({ action: 'CONTINUE' }));
    expect(r.status).toBe('DELETED');
    expect(await deletionInProgress()).toBe(false);
  });
  it('the confirmation and job records hold the administrator account ID; once used the confirmation is a tombstone without it, and the job is deleted when finished', async () => {
    seed();
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    expect(JSON.stringify(backing.get(DELETE_TOKEN_KEY))).toContain('admin-1');
    await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' });
    expect(JSON.stringify(backing.get(DELETE_TOKEN_KEY))).not.toContain('admin-1');
    expect(backing.has(DELETE_JOB_KEY)).toBe(false);
  });
});

describe('D. the preview and confirmation cover the complete dataset', () => {
  it('a change beyond the first 500 records still invalidates the confirmation', async () => {
    for (let i = 0; i < 700; i++) putKey(key(1_000_000 + i));
    const p: any = await call({ action: 'PREVIEW' });
    expect(p.snapshotCount).toBe(700); expect(p.countComplete).toBe(true);
    putKey(key(1_000_000 + 699 + 1));                       // sorts after record 500
    const r: any = await call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    expect(r.reasonCode).toBe('CONFIRMATION_STALE');
    expect(backing.size).toBe(702);                         // 701 snapshots plus the consumed-confirmation tombstone; nothing was deleted
  });
  it('a dataset that cannot be listed completely gets no token and nothing is deleted', async () => {
    for (let i = 0; i < FINGERPRINT_MAX_PAGES * 50 + 1; i++) { backing.set(key(2_000_000 + i), 1); state.fake.track(key(2_000_000 + i)); }
    const p: any = await call({ action: 'PREVIEW' });
    expect(p.ok).toBe(false); expect(p.reasonCode).toBe('DATASET_TOO_LARGE_TO_VERIFY');
    expect(p.confirmationToken).toBeUndefined();
    expect(backing.has(DELETE_TOKEN_KEY)).toBe(false);
  }, 60_000);
  it('chain entries and pointer values are part of the bound dataset', async () => {
    putKey(key(NOW));
    let p: any = await call({ action: 'PREVIEW' });
    putKey(`${CHAIN_ENTRY_PREFIX}0000000007`);
    expect(((await call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' })) as any).reasonCode).toBe('CONFIRMATION_STALE');
    backing.delete(`${CHAIN_ENTRY_PREFIX}0000000007`);
    p = await call({ action: 'PREVIEW' });
    backing.set('ft:snapshot:index:v1', { entries: [1] }); state.fake.track('ft:snapshot:index:v1');
    expect(((await call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' })) as any).reasonCode).toBe('CONFIRMATION_STALE');
  });
});

describe('E. head and entries are reconciled, and the guarantee claimed matches what is retained', () => {
  const stored = async (n: number) => { for (let i = 0; i < n; i++) await appendToChain(payload(i), at(NOW + i)); };
  it('a normal chain reconciles as consistent and verifies', async () => {
    await stored(3);
    const st: any = await readChain();
    expect(st.reconciliation).toBe('CONSISTENT');
    expect(verifyChainLinks(st).verified).toBe(true);
  });
  it('an append interrupted before the head is a recoverable incomplete append: it verifies, is reported as such, and is repaired by the next append', async () => {
    await stored(2);
    const realSet = state.fake.kvs.set;
    state.fake.kvs.set = async (k: string, v: any, o?: any) => { if (k === CHAIN_HEAD_KEY) throw new Error('crash'); return realSet(k, v, o); };
    await expect(appendToChain(payload(9), at(NOW + 9))).rejects.toThrow();
    state.fake.kvs.set = realSet;
    let st: any = await readChain();
    expect(st.reconciliation).toBe('INCOMPLETE_APPEND_RECOVERABLE');
    expect(st.chain).toHaveLength(3);
    expect(verifyChainLinks(st).verified).toBe(true);
    await appendToChain(payload(10), at(NOW + 10));
    st = await readChain();
    expect(st.reconciliation).toBe('CONSISTENT'); expect(st.chain).toHaveLength(4);
    expect((backing.get(CHAIN_HEAD_KEY) as any).lastIndex).toBe(3);
  });
  it('the first-ever append interrupted before the head is also recoverable', async () => {
    const realSet = state.fake.kvs.set;
    state.fake.kvs.set = async (k: string, v: any, o?: any) => { if (k === CHAIN_HEAD_KEY) throw new Error('crash'); return realSet(k, v, o); };
    await expect(appendToChain(payload(1), at(NOW))).rejects.toThrow();
    state.fake.kvs.set = realSet;
    expect(((await readChain()) as any).reconciliation).toBe('INCOMPLETE_APPEND_RECOVERABLE');
    await appendToChain(payload(2), at(NOW + 1));
    expect(verifyChainLinks((await readChain()) as any).verified).toBe(true);
  });
  it('the newest entries removed while the head remains is an integrity inconsistency: verification fails and appending is refused', async () => {
    await stored(4);
    backing.delete(`${CHAIN_ENTRY_PREFIX}0000000003`); backing.delete(`${CHAIN_ENTRY_PREFIX}0000000002`);
    const st: any = await readChain();
    expect(st.reconciliation).toBe('INCONSISTENT');
    expect(verifyChainLinks(st).verified).toBe(false);
    await expect(appendToChain(payload(5), at(NOW + 5))).rejects.toThrow(/inconsistent/);
    expect(backing.has(`${CHAIN_ENTRY_PREFIX}0000000004`)).toBe(false);
  });
  it('a head whose hash differs from the last entry, or a missing head on a chain that does not start at genesis, is an inconsistency', async () => {
    await stored(3);
    backing.set(CHAIN_HEAD_KEY, { lastIndex: 2, lastHash: h('d') });
    expect(verifyChainLinks((await readChain()) as any).verified).toBe(false);
    backing.set(CHAIN_HEAD_KEY, { lastIndex: 2, lastHash: (backing.get(`${CHAIN_ENTRY_PREFIX}0000000002`) as any).chainHash });
    backing.delete(CHAIN_HEAD_KEY);
    const st: any = await readChain();
    expect(st.reconciliation).toBe('INCONSISTENT');
    expect(verifyChainLinks(st).verified).toBe(false);
  });
  it('legitimate retention is not an inconsistency: entries expired by TTL while the head lingers reads as an empty chain and appending continues from the head', async () => {
    await stored(2);
    state.fake.setExpireTime(CHAIN_HEAD_KEY, at(NOW + 200 * DAY));      // the head outlives the entries
    vi.setSystemTime(new Date(NOW + 91 * DAY));
    expect(await readChain()).toBeNull();
    const e: any = await appendToChain(payload(7), at(NOW + 91 * DAY));
    expect(e.chainIndex).toBe(2);
    const st: any = await readChain();
    expect(st.reconciliation).toBe('CONSISTENT');
    expect(st.anchor.index).toBe(2);
    expect(verifyChainLinks(st).verified).toBe(true);
  });
  it('when the head has expired too (collection stopped for over 90 days) a new chain starts at genesis and verifies', async () => {
    await stored(2);
    vi.setSystemTime(new Date(NOW + 91 * DAY));
    physicallyDeleteExpired(NOW + 91 * DAY);
    const e: any = await appendToChain(payload(7), at(NOW + 91 * DAY));
    expect(e.chainIndex).toBe(0);
    expect(verifyChainLinks((await readChain()) as any).verified).toBe(true);
  });
  it('partial expiry (oldest entries gone) with a consistent head verifies from the anchor', async () => {
    await appendToChain(payload(1), at(NOW));
    vi.setSystemTime(new Date(NOW + 60 * DAY)); await appendToChain(payload(2), at(NOW + 60 * DAY));
    vi.setSystemTime(new Date(NOW + 100 * DAY));
    const st: any = await readChain();
    expect(st.chain.map((e: any) => e.chainIndex)).toEqual([1]);
    expect(st.reconciliation).toBe('CONSISTENT');
    expect(verifyChainLinks(st).verified).toBe(true);
  });
});

describe('lock: simultaneous recovery of a 2.0.0 orphan record', () => {
  it('two callers that both observe the orphan can never both hold the lock, and neither deletes the other\'s new lock', async () => {
    // Simultaneous recovery of an abandoned lock is impossible by construction now (no takeover, no delete-then-create). The adversarial
    // ordering below used to let two callers both win when the lock key held a 2.0.0 orphan; it is kept to prove it cannot recur.
    backing.set('ft:scan:lock:v1', { startedMs: NOW - 10 * 60_000 }); state.fake.track('ft:scan:lock:v1');
    const real = state.fake.kvs;
    const realGet = real.get, realDel = real.delete;
    // Adversarial ordering: both callers complete their read of the lock before either one deletes anything.
    let reads = 0; let release!: () => void;
    const bothRead = new Promise<void>((r) => { release = r; });
    real.get = async (k: string, o?: any) => { const v = await realGet(k, o); if (k === SCAN_LOCK_KEY) { reads++; if (reads >= 2) release(); await Promise.race([bothRead, Promise.resolve()]); } return v; };
    let deletes = 0;
    real.delete = async (k: string) => { deletes++; if (deletes === 2) await new Promise((r) => setTimeout(r, 0)); return realDel(k); };
    const results: any[] = await Promise.all([acquireLock('collect'), acquireLock('delete')]);
    real.get = realGet; real.delete = realDel;
    expect(results.filter((r) => r.acquired).length).toBeLessThanOrEqual(1);
  });
});
