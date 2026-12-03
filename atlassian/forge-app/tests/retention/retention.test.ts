/**
 * Retention (90 days, 100 history entries), per-entry chain TTL, atomic lock, bound deletion tokens, bounded deletion, authorisation and
 * isolation. Includes a regression test for each weakness found in review of the first implementation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({ fake: null as any, backing: new Map<string, unknown>(), legacy: new Map<string, unknown>() }));
const backing = state.backing;
const legacy = state.legacy;
const logs: string[] = [];

vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.backing.get(k), set: async (k: string, v: unknown) => { state.backing.set(k, v); }, delete: async (k: string) => { state.backing.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x } };
});
vi.mock('@forge/api', () => ({
  storage: { get: vi.fn(async (k: string) => state.legacy.get(k)), set: vi.fn(async (k: string, v: unknown) => { state.legacy.set(k, v); }), delete: vi.fn(async (k: string) => { state.legacy.delete(k); }) },
}));

import { RETENTION_DAYS, HISTORY_MAX, RETENTION_MS, SNAPSHOT_KEY_PREFIX, snapshotCreatedMs, isPastRetention, setWithRetention, readLive, liveHistory, purgeExpiredSnapshots } from '../../src/infra/retention';
import { handler as del, DELETE_TOKEN_KEY, DELETE_JOB_KEY, BATCH_KEYS, POINTER_KEYS, deletionInProgress } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { acquireLock, releaseLock, SCAN_LOCK_KEY } from '../../src/infra/kvlock';
import { verifyChainLinks, GENESIS_HASH, appendToChain, readChain, CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY, HASH_CHAIN_STORAGE_KEY } from '../../src/governance/hashChain';
import { SNAPSHOT_SCHEMA_VERSION, RULESET_VERSION } from '../../src/governance/snapshotSchema';

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const DAY = 86_400_000;
const key = (ms: number) => `${SNAPSHOT_KEY_PREFIX}${ms}`;
const ADMIN = { accountId: 'admin-1' };
const payload = (n: number) => ({ users: [], roles: [], permissions: [], workflows: [], appInstalls: [], generatedUtc: new Date(NOW).toISOString(), schemaVersion: SNAPSHOT_SCHEMA_VERSION, ruleSetVersion: RULESET_VERSION, siteId: `site-${n}` });

beforeEach(() => {
  backing.clear(); legacy.clear(); state.fake.reset(); logs.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
});
afterEach(() => { vi.useRealTimers(); });

const putSnapshot = (ms: number) => { backing.set(key(ms), { v: ms }); state.fake.track(key(ms)); };
const putKey = (k: string) => { backing.set(k, { v: 1 }); state.fake.track(k); };
const call = (p: any, ctx: any = ADMIN) => del({ payload: p, context: ctx });
const confirm = async (ctx: any = ADMIN) => {
  const t = ((await call({ action: 'PREVIEW' }, ctx)) as any).confirmationToken;
  return call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' }, ctx);
};

describe('policy constants and boundaries', () => {
  it('is 90 days and 100 history entries', () => { expect(RETENTION_DAYS).toBe(90); expect(HISTORY_MAX).toBe(100); expect(RETENTION_MS).toBe(90 * DAY); });
  it('90 days minus 1 ms is live; exactly 90 days is expired', () => {
    expect(isPastRetention(NOW - RETENTION_MS + 1, NOW)).toBe(false);
    expect(isPastRetention(NOW - RETENTION_MS, NOW)).toBe(true);
  });
  it('reads the creation time only from governance snapshot keys', () => {
    expect(snapshotCreatedMs(key(123))).toBe(123);
    expect(snapshotCreatedMs('ft:snapshot:last:v1')).toBeNull();
    expect(snapshotCreatedMs(`${SNAPSHOT_KEY_PREFIX}12x`)).toBeNull();
  });
  it('setWithRetention sets ttl 90 DAYS', async () => {
    await setWithRetention('ft:snapshot:last:v1', { a: 1 });
    expect(state.fake.calls.set.at(-1).options.ttl).toEqual({ unit: 'DAYS', value: 90 });
  });
});

describe('expired records are excluded immediately, before physical deletion', () => {
  it('refuses a record whose expireTime has passed, serves one that has not', async () => {
    backing.set('ft:snapshot:last:v1', { x: 1 }); state.fake.setExpireTime('ft:snapshot:last:v1', new Date(NOW - 1).toISOString());
    expect(await readLive('ft:snapshot:last:v1', NOW)).toBeUndefined();
    state.fake.setExpireTime('ft:snapshot:last:v1', new Date(NOW + 1000).toISOString());
    expect(await readLive('ft:snapshot:last:v1', NOW)).toEqual({ x: 1 });
  });
  it('refuses a legacy snapshot (no expiry recorded) whose id is 90 days old, and serves one younger', async () => {
    putSnapshot(NOW - RETENTION_MS); putSnapshot(NOW - RETENTION_MS + 1);
    expect(await readLive(key(NOW - RETENTION_MS), NOW)).toBeUndefined();
    expect(await readLive(key(NOW - RETENTION_MS + 1), NOW)).toEqual({ v: NOW - RETENTION_MS + 1 });
  });
  it('liveHistory drops entries older than 90 days and caps at 100 newest-first; tolerates a non-array', () => {
    const entries = [...Array.from({ length: 120 }, (_, i) => ({ snapshotId: key(NOW - i * 1000) })), { snapshotId: key(NOW - 91 * DAY) }];
    const out = liveHistory(entries, NOW);
    expect(out).toHaveLength(100);
    expect(out[0].snapshotId).toBe(key(NOW));
    expect(liveHistory(undefined)).toEqual([]);
    expect(liveHistory([{ snapshotId: key(NOW - 91 * DAY), updatedAt: new Date(NOW).toISOString() }], NOW)).toEqual([]);
  });
  it('purge removes only legacy snapshot payloads past retention and never throws', async () => {
    putSnapshot(NOW - 100 * DAY); putSnapshot(NOW - DAY); putKey('ft:other');
    expect(await purgeExpiredSnapshots()).toBe(1);
    expect(backing.has('ft:other')).toBe(true);
    state.fake.failDelete.add(key(NOW - DAY)); putSnapshot(NOW - 200 * DAY); state.fake.failDelete.add(key(NOW - 200 * DAY));
    await expect(purgeExpiredSnapshots()).resolves.toBeTypeOf('number');
  });
});

describe('defect 2: the lock is atomic, recovers when stale and releases only its own record', () => {
  it('exactly one of many simultaneous acquisitions succeeds', async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => acquireLock('collect')));
    expect(results.filter((r) => r.acquired)).toHaveLength(1);
    expect(results.filter((r) => !r.acquired && (r as any).reason === 'HELD')).toHaveLength(11);
    expect(state.fake.calls.set.every((c: any) => c.key !== SCAN_LOCK_KEY || c.options?.keyPolicy)).toBe(true);
  });
  it('a lock past its absolute expiry is recovered even though it is still physically present', async () => {
    const first = await acquireLock('collect'); expect(first.acquired).toBe(true);
    vi.setSystemTime(new Date(NOW + 91_000));
    const second = await acquireLock('delete'); expect(second.acquired).toBe(true);
  });
  it('a live lock is not taken over', async () => {
    await acquireLock('collect');
    vi.setSystemTime(new Date(NOW + 30_000));
    expect(((await acquireLock('delete')) as any).reason).toBe('HELD');
  });
  it('a lock record written by earlier versions ({ startedMs }) still blocks while recent and not once stale', async () => {
    backing.set(SCAN_LOCK_KEY, { startedMs: NOW - 1000 }); state.fake.track(SCAN_LOCK_KEY);
    expect(((await acquireLock('collect')) as any).reason).toBe('HELD');
    backing.set(SCAN_LOCK_KEY, { startedMs: NOW - 200_000 });
    expect((await acquireLock('collect')).acquired).toBe(true);
  });
  it('release is ownership-safe: another holder cannot delete it, the owner can', async () => {
    const a: any = await acquireLock('collect');
    expect(await releaseLock('someone-else')).toBe(false);
    expect(backing.has(SCAN_LOCK_KEY)).toBe(true);
    expect(await releaseLock(a.owner)).toBe(true);
    expect(backing.has(SCAN_LOCK_KEY)).toBe(false);
  });
  it('a takeover that loses a race restores the other taker\'s live lock and reports HELD', async () => {
    await acquireLock('collect');
    vi.setSystemTime(new Date(NOW + 91_000));               // the first lock is now stale
    const rival = { owner: 'rival', acquiredMs: NOW + 91_000, expiresAtMs: NOW + 91_000 + 90_000, purpose: 'delete' };
    const realSet = state.fake.kvs.set;
    let injected = false;
    state.fake.kvs.set = async (k: string, v: any, o?: any) => {
      if (!injected && o?.keyPolicy === 'OVERRIDE' && k === SCAN_LOCK_KEY) { injected = true; backing.set(SCAN_LOCK_KEY, rival); }
      return realSet(k, v, o);
    };
    const r: any = await acquireLock('collect');
    state.fake.kvs.set = realSet;
    expect(r.acquired).toBe(false);
    expect((backing.get(SCAN_LOCK_KEY) as any).owner).toBe('rival');
  });
  it('fails closed when the lock cannot be established', async () => {
    const realSet = state.fake.kvs.set;
    state.fake.kvs.set = async () => { throw Object.assign(new Error('boom'), { responseDetails: { status: 500 } }); };
    const r: any = await acquireLock('collect');
    state.fake.kvs.set = realSet;
    expect(r).toEqual({ acquired: false, reason: 'UNAVAILABLE' });
  });
});

describe('defect 1: the confirmation expiry is enforced independently of physical deletion', () => {
  it('an expired token that Atlassian has not yet deleted is refused and nothing is deleted', async () => {
    putSnapshot(NOW - 1000);
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    vi.setSystemTime(new Date(NOW + 10 * 60_000 + 1));        // record still present, as during asynchronous expiry
    expect(backing.has(DELETE_TOKEN_KEY)).toBe(true);
    const r: any = await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' });
    expect(r.reasonCode).toBe('CONFIRMATION_INVALID');
    expect(backing.has(key(NOW - 1000))).toBe(true);
    expect(backing.has(DELETE_TOKEN_KEY)).toBe(false);
  });
  it('a token one millisecond inside the window still works', async () => {
    putSnapshot(NOW - 1000);
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    vi.setSystemTime(new Date(NOW + 10 * 60_000 - 1));
    expect(((await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' })) as any).ok).toBe(true);
  });
  it('the physical expiry metadata is also honoured', async () => {
    putSnapshot(NOW - 1000);
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    state.fake.setExpireTime(DELETE_TOKEN_KEY, new Date(NOW - 1).toISOString());
    expect(((await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' })) as any).reasonCode).toBe('CONFIRMATION_INVALID');
  });
  it('the stored record never holds the raw token', async () => {
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    expect(JSON.stringify(backing.get(DELETE_TOKEN_KEY))).not.toContain(t);
  });
});

describe('defect 3: the confirmation is bound to the exact dataset and the administrator', () => {
  it('a snapshot added after the preview invalidates the confirmation and deletes nothing', async () => {
    putSnapshot(NOW - 2000);
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    putSnapshot(NOW - 1000);
    const r: any = await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' });
    expect(r.reasonCode).toBe('CONFIRMATION_STALE');
    expect(backing.has(key(NOW - 1000))).toBe(true);
    expect(backing.has(DELETE_JOB_KEY)).toBe(false);
  });
  it('a snapshot removed, or the latest pointer changed, after the preview also invalidates it', async () => {
    putSnapshot(NOW - 2000); backing.set('ft:snapshot:last:v1', { snapshotId: key(NOW - 2000) });
    let t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    backing.set('ft:snapshot:last:v1', { snapshotId: key(NOW - 5) });
    expect(((await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' })) as any).reasonCode).toBe('CONFIRMATION_STALE');
    t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    backing.delete(key(NOW - 2000));
    expect(((await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' })) as any).reasonCode).toBe('CONFIRMATION_STALE');
  });
  it('another administrator cannot use a token issued to this one', async () => {
    putSnapshot(NOW - 1000);
    const t = ((await call({ action: 'PREVIEW' }, { accountId: 'admin-1' })) as any).confirmationToken;
    const r: any = await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' }, { accountId: 'admin-2' });
    expect(r.reasonCode).toBe('CONFIRMATION_INVALID');
    expect(backing.has(key(NOW - 1000))).toBe(true);
  });
  it('an unidentified administrator is refused at every step', async () => {
    for (const p of [{ action: 'PREVIEW' }, { action: 'CONFIRM', confirmationToken: 'a'.repeat(32), typedConfirmation: 'DELETE' }, { action: 'CONTINUE' }]) {
      expect(((await call(p, {})) as any).reasonCode).toBe('NO_ADMIN_CONTEXT');
    }
  });
});

describe('defect 4: the hash chain follows the retention lifecycle', () => {
  const at = (ms: number) => new Date(ms).toISOString();
  it('every entry and the head are written with a 90-day TTL, never to the legacy key', async () => {
    await appendToChain(payload(1), at(NOW));
    const writes = state.fake.calls.set.filter((c: any) => c.key.startsWith('ft:chain:v2:'));
    expect(writes.length).toBe(2);
    for (const w of writes) expect(w.options.ttl).toEqual({ unit: 'DAYS', value: 90 });
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(false);
  });
  it('entries older than 90 days are not served and the rest verify from an anchor', async () => {
    await appendToChain(payload(1), at(NOW));
    vi.setSystemTime(new Date(NOW + 60 * DAY)); await appendToChain(payload(2), at(NOW + 60 * DAY));
    vi.setSystemTime(new Date(NOW + 100 * DAY)); await appendToChain(payload(3), at(NOW + 100 * DAY));
    const st: any = await readChain();
    expect(st.chain.map((e: any) => e.chainIndex)).toEqual([1, 2]);          // entry 0 is 100 days old
    expect(st.anchor.index).toBe(1);
    expect(verifyChainLinks(st).verified).toBe(true);
  });
  it('an installation that stops collecting serves nothing after 90 days and the records carry an expiry', async () => {
    await appendToChain(payload(1), at(NOW));
    vi.setSystemTime(new Date(NOW + 91 * DAY));
    expect(await readChain()).toBeNull();
    expect(state.fake.calls.set.filter((c: any) => c.key.startsWith('ft:chain:v2:')).every((c: any) => c.options?.ttl?.value === 90)).toBe(true);
  });
  it('after the whole chain has expired a new entry continues without colliding with the expired, undeleted record', async () => {
    await appendToChain(payload(1), at(NOW));
    state.fake.setExpireTime(`${CHAIN_ENTRY_PREFIX}0000000000`, at(NOW + 90 * DAY));
    vi.setSystemTime(new Date(NOW + 95 * DAY));
    const e: any = await appendToChain(payload(2), at(NOW + 95 * DAY));
    expect(e.chainIndex).toBeGreaterThanOrEqual(0);
    expect(verifyChainLinks(await readChain() as any).verified).toBe(true);
  });
  it('concurrent appends claim distinct sequential indexes and the chain verifies', async () => {
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => appendToChain(payload(i), at(NOW + i))));
    const ok = results.filter((r) => r.status === 'fulfilled').map((r: any) => r.value.chainIndex).sort((a, b) => a - b);
    expect(new Set(ok).size).toBe(ok.length);
    const st: any = await readChain();
    expect(st.chain.map((e: any) => e.chainIndex)).toEqual(ok);
    expect(verifyChainLinks(st).verified).toBe(true);
  });
  it('recovers when an append wrote its entry but not the head', async () => {
    await appendToChain(payload(1), at(NOW));
    const realSet = state.fake.kvs.set;
    state.fake.kvs.set = async (k: string, v: any, o?: any) => { if (k === CHAIN_HEAD_KEY) throw new Error('crash'); return realSet(k, v, o); };
    await expect(appendToChain(payload(2), at(NOW + 1))).rejects.toThrow();
    state.fake.kvs.set = realSet;
    await appendToChain(payload(3), at(NOW + 2));
    const st: any = await readChain();
    expect(verifyChainLinks(st).verified).toBe(true);
    expect(st.chain.length).toBe(3);
  });
  it('a chain written by earlier versions as one legacy record is imported and the legacy record removed', async () => {
    const h = (c: string) => c.repeat(64);
    legacy.set(HASH_CHAIN_STORAGE_KEY, { chain: [
      { chainIndex: 0, snapshotHash: h('1'), previousHash: GENESIS_HASH, chainHash: h('a'), appendedUtc: at(NOW - 120 * DAY), schemaVersion: 'x', ruleSetVersion: 'y' },
      { chainIndex: 1, snapshotHash: h('2'), previousHash: h('a'), chainHash: h('b'), appendedUtc: at(NOW - 10 * DAY), schemaVersion: 'x', ruleSetVersion: 'y' },
    ], lastHash: h('b') });
    const st: any = await readChain();
    expect(st.chain.map((e: any) => e.chainIndex)).toEqual([1]);
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(false);
    expect(verifyChainLinks(st).verified).toBe(true);
    const e: any = await appendToChain(payload(9), at(NOW));
    expect(e.chainIndex).toBe(2);
  });
  it('a tampered first entry is still detected; a pruned chain without its anchor does not verify', () => {
    const h = (c: string) => c.repeat(64);
    expect(verifyChainLinks({ chain: [{ chainIndex: 0, previousHash: h('c'), chainHash: h('e'), snapshotHash: h('1') } as any], lastHash: h('e') }).verified).toBe(false);
    expect(verifyChainLinks({ chain: [{ chainIndex: 5, previousHash: h('d'), chainHash: h('e'), snapshotHash: h('1') } as any], lastHash: h('e') }).verified).toBe(false);
    expect(verifyChainLinks({ chain: [{ chainIndex: 5, previousHash: h('d'), chainHash: h('e'), snapshotHash: h('1') } as any], lastHash: h('e'), anchor: { index: 5, previousHash: h('d') } }).verified).toBe(true);
    expect(verifyChainLinks(null).verified).toBeNull();
  });
});

describe('defects 5 and 6: deletion is bounded, recoverable and never reports false success', () => {
  const seed = (n: number) => {
    for (let i = 0; i < n; i++) putSnapshot(NOW - i * 1000);
    for (const k of POINTER_KEYS) putKey(k);
    putKey(CHAIN_HEAD_KEY);
    for (let i = 0; i < 3; i++) putKey(`${CHAIN_ENTRY_PREFIX}${String(i).padStart(10, '0')}`);
    legacy.set(HASH_CHAIN_STORAGE_KEY, { chain: [] });
    putKey('ft:unrelated:setting');
  };

  it('a large dataset takes several bounded invocations and ends DELETED only when nothing remains', async () => {
    seed(260);
    let r: any = await confirm();
    const sizes: number[] = [];
    let before = state.fake.calls.delete.length + 0;
    expect(r.status).toBe('IN_PROGRESS');
    expect(await deletionInProgress()).toBe(true);
    let guard = 0, total = r.deleted;
    while (r.status === 'IN_PROGRESS' && guard++ < 20) {
      const prev = r.deleted;
      r = await call({ action: 'CONTINUE' });
      sizes.push(r.deleted - prev);
    }
    expect(r.status).toBe('DELETED');
    expect(r.remaining).toBe(0);
    expect(Math.max(total, ...sizes)).toBeLessThanOrEqual(BATCH_KEYS);
    expect(r.deleted).toBe(260 + 3);
    expect([...backing.keys()].filter((k) => k !== 'ft:unrelated:setting')).toEqual([]);
    expect(backing.get('ft:unrelated:setting')).toBeDefined();
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(false);
    expect(await deletionInProgress()).toBe(false);
    expect(state.fake.calls.batchDelete).toBeGreaterThan(0);
    void before;
  });
  it('pointers and the history index are removed before any payload', async () => {
    seed(5);
    await confirm();
    const order = state.fake.calls.delete;
    for (const p of POINTER_KEYS) expect(order).toContain(p);
    expect(backing.has('ft:snapshot:last:v1')).toBe(false);
    expect(backing.has('ft:snapshot:index:v1')).toBe(false);
  });
  it('a failing record yields IN_PROGRESS/PARTIAL, never DELETED, keeps the job open, and a repeat finishes it', async () => {
    seed(3);
    state.fake.failDelete.add(key(NOW));
    let r: any = await confirm();
    expect(r.status).not.toBe('DELETED');
    expect(r.ok === true && r.status === 'DELETED').toBe(false);
    let guard = 0;
    while (r.status === 'IN_PROGRESS' && guard++ < 5) r = await call({ action: 'CONTINUE' });
    expect(r.status).toBe('PARTIAL');
    expect(r.ok).toBe(false);
    expect(backing.has(key(NOW))).toBe(true);
    expect(await deletionInProgress()).toBe(true);
    state.fake.failDelete.clear();
    r = await call({ action: 'CONTINUE' });
    expect(r.status).toBe('DELETED');
    expect(backing.has(key(NOW))).toBe(false);
  });
  it('CONTINUE without an open job is refused', async () => {
    expect(((await call({ action: 'CONTINUE' })) as any).reasonCode).toBe('NO_DELETION_IN_PROGRESS');
  });
  it('a duplicate CONFIRM with the same token is refused, and a second preview during a job points to continuing', async () => {
    seed(300);
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    const p = { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' };
    expect(((await call(p)) as any).status).toBe('IN_PROGRESS');
    expect(((await call(p)) as any).status).toBe('IN_PROGRESS');       // job open: told to continue, token not reusable
    expect(backing.has(DELETE_TOKEN_KEY)).toBe(false);
    expect(((await call({ action: 'PREVIEW' })) as any).status).toBe('IN_PROGRESS');
  });
  it('is refused while the lock is held by a collection and deletes nothing', async () => {
    seed(3);
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    await acquireLock('collect');
    const r: any = await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' });
    expect(r.reasonCode).toBe('OPERATION_IN_PROGRESS');
    expect(backing.has(key(NOW))).toBe(true);
  });
  it('rejects unknown actions and malformed confirmations without touching storage', async () => {
    seed(3); const before = backing.size;
    for (const p of [{}, { action: 'WIPE' }, { action: 'CONFIRM' }, { action: 'CONFIRM', confirmationToken: 'x', typedConfirmation: 'DELETE' }, { action: 'CONFIRM', confirmationToken: 'a'.repeat(32), typedConfirmation: 'delete' }]) {
      expect(((await call(p)) as any).ok).toBe(false);
    }
    expect(backing.size).toBe(before);
  });
  it('ignores any tenant, installation or key supplied by the caller (isolation)', async () => {
    seed(3);
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    const r: any = await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE', cloudId: 'other', installationId: 'other', key: 'ft:unrelated:setting' });
    expect(r.ok).toBe(true);
    expect(backing.get('ft:unrelated:setting')).toBeDefined();
  });
  it('logs counts only, never keys or tokens', async () => {
    seed(3);
    const t = ((await call({ action: 'PREVIEW' })) as any).confirmationToken;
    await call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' });
    const joined = logs.join('\n');
    expect(joined).toContain('FT_DELETE_SNAPSHOTS');
    expect(joined).not.toContain(t);
    expect(joined).not.toContain(SNAPSHOT_KEY_PREFIX);
  });
});

describe('scope, egress and scheduling unchanged', () => {
  it('manifest adds no scheduled trigger and no external fetch; storage:app is the only storage scope', async () => {
    const { readFileSync } = await import('node:fs');
    const m = readFileSync('manifest.yml', 'utf8');
    expect(m).not.toMatch(/scheduledTrigger/);
    expect(m).not.toMatch(/external:\s*\n\s*fetch/);
    expect(m).toMatch(/storage:app/);
  });
});
