/** Retention (90 days, 100 history entries), administrator deletion, hash-chain pruning, authorisation and isolation. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = { value: unknown; expireTime?: string; ttl?: unknown };
const store = new Map<string, Row>();
const legacy = new Map<string, unknown>();
let failDeleteKeys = new Set<string>();
const logs: string[] = [];

vi.mock('@forge/kvs', () => {
  const kvs = {
    set: vi.fn(async (k: string, v: unknown, o?: { ttl?: { unit: string; value: number } }) => { store.set(k, { value: v, ttl: o?.ttl, expireTime: o?.ttl ? new Date(Date.now() + 86400000 * (o.ttl.unit === 'DAYS' ? o.ttl.value : 0.007)).toISOString() : undefined }); }),
    get: vi.fn(async (k: string, o?: unknown) => { const r = store.get(k); if (!r) return undefined; return o ? { value: r.value, expireTime: r.expireTime } : r.value; }),
    delete: vi.fn(async (k: string) => { if (failDeleteKeys.has(k)) throw new Error('boom'); store.delete(k); }),
    query: vi.fn(() => {
      let prefix = ''; let after: string | undefined;
      const q: any = {
        where: (_f: string, c: string) => { prefix = c; return q; }, limit: () => q, cursor: (c: string) => { after = c; return q; },
        getMany: async () => {
          const all = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
          const start = after ? all.indexOf(after) + 1 : 0;
          const page = all.slice(start, start + 50);
          return { results: page.map((key) => ({ key, value: store.get(key)!.value })), nextCursor: start + 50 < all.length ? page[page.length - 1] : undefined };
        },
      };
      return q;
    }),
  };
  return { kvs, MetadataField: { EXPIRE_TIME: 'expireTime' }, WhereConditions: { beginsWith: (x: string) => x }, default: kvs };
});
vi.mock('@forge/api', () => ({
  storage: { get: vi.fn(async (k: string) => legacy.get(k)), set: vi.fn(async (k: string, v: unknown) => { legacy.set(k, v); }), delete: vi.fn(async (k: string) => { legacy.delete(k); }) },
}));

import { RETENTION_DAYS, HISTORY_MAX, RETENTION_MS, SNAPSHOT_KEY_PREFIX, snapshotCreatedMs, isPastRetention, setWithRetention, readLive, liveHistory, purgeExpiredSnapshots } from '../../src/infra/retention';
import { handler as del, DELETE_TOKEN_KEY } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { verifyChainLinks, GENESIS_HASH, deleteChain, HASH_CHAIN_STORAGE_KEY } from '../../src/governance/hashChain';

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const key = (ms: number) => `${SNAPSHOT_KEY_PREFIX}${ms}`;
const DAY = 86_400_000;

beforeEach(() => {
  store.clear(); legacy.clear(); failDeleteKeys = new Set(); logs.length = 0;
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
});

describe('policy constants', () => {
  it('is 90 days and 100 history entries', () => { expect(RETENTION_DAYS).toBe(90); expect(HISTORY_MAX).toBe(100); expect(RETENTION_MS).toBe(90 * DAY); });
});

describe('expiry boundary', () => {
  it('90 days minus 1 ms is live; exactly 90 days is expired', () => {
    expect(isPastRetention(NOW - RETENTION_MS + 1, NOW)).toBe(false);
    expect(isPastRetention(NOW - RETENTION_MS, NOW)).toBe(true);
  });
  it('reads the creation time only from governance snapshot keys', () => {
    expect(snapshotCreatedMs(key(123))).toBe(123);
    expect(snapshotCreatedMs('ft:snapshot:last:v1')).toBeNull();
    expect(snapshotCreatedMs(`${SNAPSHOT_KEY_PREFIX}12x`)).toBeNull();
  });
});

describe('writes carry a 90-day TTL', () => {
  it('setWithRetention sets ttl 90 DAYS', async () => {
    await setWithRetention('ft:snapshot:last:v1', { a: 1 });
    expect(store.get('ft:snapshot:last:v1')!.ttl).toEqual({ unit: 'DAYS', value: 90 });
  });
});

describe('expired records are excluded immediately, before physical deletion', () => {
  it('refuses a record whose expireTime has passed', async () => {
    store.set('ft:snapshot:last:v1', { value: { x: 1 }, expireTime: new Date(NOW - 1).toISOString() });
    expect(await readLive('ft:snapshot:last:v1', NOW)).toBeUndefined();
  });
  it('returns a record that has not expired', async () => {
    store.set('ft:snapshot:last:v1', { value: { x: 1 }, expireTime: new Date(NOW + 1000).toISOString() });
    expect(await readLive('ft:snapshot:last:v1', NOW)).toEqual({ x: 1 });
  });
  it('refuses a legacy snapshot (no expiry recorded) whose id is 90 days old, and serves one younger', async () => {
    store.set(key(NOW - RETENTION_MS), { value: { old: true } });
    store.set(key(NOW - RETENTION_MS + 1), { value: { young: true } });
    expect(await readLive(key(NOW - RETENTION_MS), NOW)).toBeUndefined();
    expect(await readLive(key(NOW - RETENTION_MS + 1), NOW)).toEqual({ young: true });
  });
  it('returns undefined for a missing key', async () => { expect(await readLive('nope', NOW)).toBeUndefined(); });
});

describe('history bounds', () => {
  it('drops entries older than 90 days and caps at 100 newest-first', () => {
    const entries = [
      ...Array.from({ length: 120 }, (_, i) => ({ snapshotId: key(NOW - i * 1000) })),
      { snapshotId: key(NOW - 91 * DAY) },
    ];
    const out = liveHistory(entries, NOW);
    expect(out).toHaveLength(100);
    expect(out[0].snapshotId).toBe(key(NOW));
    expect(out.every((e) => !isPastRetention(snapshotCreatedMs(e.snapshotId)!, NOW))).toBe(true);
  });
  it('tolerates a non-array index', () => { expect(liveHistory(undefined)).toEqual([]); expect(liveHistory({})).toEqual([]); });
  it('an update cannot extend retention of an old entry: its id still ages it out', () => {
    const e = [{ snapshotId: key(NOW - 91 * DAY), updatedAt: new Date(NOW).toISOString() }];
    expect(liveHistory(e, NOW)).toEqual([]);
  });
});

describe('opportunistic purge of legacy records', () => {
  it('removes only snapshot payloads past retention', async () => {
    store.set(key(Date.now() - 100 * DAY), { value: 1 });
    store.set(key(Date.now() - 1 * DAY), { value: 2 });
    store.set('ft:other', { value: 3 });
    expect(await purgeExpiredSnapshots()).toBe(1);
    expect([...store.keys()].filter((k) => k.startsWith(SNAPSHOT_KEY_PREFIX))).toHaveLength(1);
    expect(store.has('ft:other')).toBe(true);
  });
  it('never throws when storage fails', async () => {
    store.set(key(Date.now() - 100 * DAY), { value: 1 });
    failDeleteKeys.add(key(Date.now() - 100 * DAY));
    await expect(purgeExpiredSnapshots()).resolves.toBeTypeOf('number');
  });
});

describe('hash chain verification across pruning and deletion', () => {
  const h = (c: string) => c.repeat(64).slice(0, 64);
  it('verifies an unpruned chain from genesis', () => {
    const chain: any[] = [{ chainIndex: 0, previousHash: GENESIS_HASH, chainHash: h('a'), snapshotHash: h('1') }, { chainIndex: 1, previousHash: h('a'), chainHash: h('b'), snapshotHash: h('2') }];
    expect(verifyChainLinks({ chain, lastHash: h('b') }).verified).toBe(true);
  });
  it('verifies a pruned chain from its anchor', () => {
    const chain: any[] = [{ chainIndex: 5, previousHash: h('d'), chainHash: h('e'), snapshotHash: h('1') }, { chainIndex: 6, previousHash: h('e'), chainHash: h('f'), snapshotHash: h('2') }];
    expect(verifyChainLinks({ chain, lastHash: h('f'), anchor: { index: 5, previousHash: h('d') } }).verified).toBe(true);
  });
  it('a pruned chain without its anchor does not verify, and a tampered anchor does not verify', () => {
    const chain: any[] = [{ chainIndex: 5, previousHash: h('d'), chainHash: h('e'), snapshotHash: h('1') }];
    expect(verifyChainLinks({ chain, lastHash: h('e') }).verified).toBe(false);
    expect(verifyChainLinks({ chain, lastHash: h('e'), anchor: { index: 5, previousHash: h('c') } }).verified).toBe(false);
  });
  it('an empty or deleted chain reports not-verifiable rather than failing', () => {
    expect(verifyChainLinks(null).verified).toBeNull();
    expect(verifyChainLinks({ chain: [] }).verified).toBeNull();
  });
  it('deleteChain removes the stored chain and is idempotent', async () => {
    legacy.set(HASH_CHAIN_STORAGE_KEY, { chain: [], lastHash: GENESIS_HASH });
    await deleteChain(); await deleteChain();
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(false);
  });
});

describe('administrator deletion', () => {
  const seed = (n = 3) => {
    for (let i = 0; i < n; i++) store.set(key(NOW - i * 1000), { value: { i } });
    for (const k of ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1']) store.set(k, { value: {} });
    store.set('ft:unrelated', { value: 'keep' });
    legacy.set(HASH_CHAIN_STORAGE_KEY, { chain: [], lastHash: GENESIS_HASH });
  };
  const preview = async () => { const r: any = await del({ payload: { action: 'PREVIEW' } }); return r; };

  it('preview deletes nothing, reports counts, and issues a token', async () => {
    seed();
    const r = await preview();
    expect(r).toMatchObject({ ok: true, status: 'PREVIEW', snapshotCount: 3 });
    expect(r.confirmationToken).toMatch(/^[0-9a-f]{32}$/);
    expect(store.size).toBeGreaterThan(5);
  });
  it('rejects unknown actions and malformed input without touching storage', async () => {
    seed();
    const before = store.size;
    for (const p of [{}, { action: 'WIPE' }, { action: 'CONFIRM' }, { action: 'CONFIRM', confirmationToken: 'x', typedConfirmation: 'DELETE' }, { action: 'CONFIRM', confirmationToken: 'a'.repeat(32), typedConfirmation: 'delete' }]) {
      const r: any = await del({ payload: p });
      expect(r.ok).toBe(false);
    }
    expect(store.size).toBe(before);
  });
  it('requires the typed word DELETE', async () => {
    seed(); const t = (await preview()).confirmationToken;
    const r: any = await del({ payload: { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'yes' } });
    expect(r.reasonCode).toBe('CONFIRMATION_REQUIRED');
    expect(store.has(key(NOW))).toBe(true);
  });
  it('rejects a wrong or expired token', async () => {
    seed(); await preview();
    const r: any = await del({ payload: { action: 'CONFIRM', confirmationToken: 'b'.repeat(32), typedConfirmation: 'DELETE' } });
    expect(r.reasonCode).toBe('CONFIRMATION_INVALID');
    expect(store.has(key(NOW))).toBe(true);
    store.delete(DELETE_TOKEN_KEY);
    const t = 'c'.repeat(32);
    expect(((await del({ payload: { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' } })) as any).reasonCode).toBe('CONFIRMATION_INVALID');
  });
  it('deletes pointers, index, payloads and chain, and leaves unrelated keys', async () => {
    seed(); const t = (await preview()).confirmationToken;
    const r: any = await del({ payload: { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' } });
    expect(r).toMatchObject({ ok: true, status: 'DELETED', deleted: 3, remaining: 0 });
    expect(r.note).toMatch(/48 hours/);
    expect([...store.keys()]).toEqual(['ft:unrelated']);
    expect(legacy.has(HASH_CHAIN_STORAGE_KEY)).toBe(false);
    expect(legacy.has('ft:scan:lock:v1')).toBe(false);
  });
  it('is protected against duplicate submission: the token is single use', async () => {
    seed(); const t = (await preview()).confirmationToken;
    const p = { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' };
    expect(((await del({ payload: p })) as any).ok).toBe(true);
    expect(((await del({ payload: p })) as any).reasonCode).toBe('CONFIRMATION_INVALID');
  });
  it('refuses while a collection holds the lock, deleting nothing', async () => {
    seed(); const t = (await preview()).confirmationToken;
    legacy.set('ft:scan:lock:v1', { startedMs: Date.now() });
    const r: any = await del({ payload: { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' } });
    expect(r.reasonCode).toBe('OPERATION_IN_PROGRESS');
    expect(store.has(key(NOW))).toBe(true);
    expect(legacy.get('ft:scan:lock:v1')).toBeDefined();
  });
  it('a stale lock does not block deletion', async () => {
    seed(); const t = (await preview()).confirmationToken;
    legacy.set('ft:scan:lock:v1', { startedMs: Date.now() - 10 * 60_000 });
    expect(((await del({ payload: { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' } })) as any).ok).toBe(true);
  });
  it('partial failure is reported and a repeat run removes the remainder', async () => {
    seed(); failDeleteKeys.add(key(NOW));
    let t = (await preview()).confirmationToken;
    const r1: any = await del({ payload: { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' } });
    expect(r1).toMatchObject({ ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE', remaining: 1 });
    expect(store.has(key(NOW))).toBe(true);
    expect(legacy.has('ft:scan:lock:v1')).toBe(false);
    failDeleteKeys.clear();
    t = (await preview()).confirmationToken;
    const r2: any = await del({ payload: { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' } });
    expect(r2).toMatchObject({ ok: true, remaining: 0 });
    expect(store.has(key(NOW))).toBe(false);
  });
  it('deletes more than one page of snapshots', async () => {
    for (let i = 0; i < 120; i++) store.set(key(NOW - i), { value: i });
    const t = (await preview()).confirmationToken;
    expect(((await del({ payload: { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' } })) as any).deleted).toBe(120);
    expect(store.size).toBe(0);
  });
  it('ignores any tenant or installation identifier supplied by the caller (isolation)', async () => {
    seed(); const t = (await preview()).confirmationToken;
    const r: any = await del({ payload: { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE', cloudId: 'other-site', installationId: 'other', key: 'ft:unrelated' } });
    expect(r.ok).toBe(true);
    expect(store.get('ft:unrelated')?.value).toBe('keep');
  });
  it('logs counts only, never keys, tokens or evidence', async () => {
    seed(); const t = (await preview()).confirmationToken;
    await del({ payload: { action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' } });
    const joined = logs.join('\n');
    expect(joined).toContain('FT_DELETE_SNAPSHOTS');
    expect(joined).not.toContain(t);
    expect(joined).not.toContain(SNAPSHOT_KEY_PREFIX);
  });
  it('uses no scheduled trigger', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('manifest.yml', 'utf8')).not.toMatch(/scheduledTrigger/);
  });
});

describe('scope and egress unchanged', () => {
  it('manifest adds no scope or external fetch for retention', async () => {
    const { readFileSync } = await import('node:fs');
    const m = readFileSync('manifest.yml', 'utf8');
    expect(m).toMatch(/storage:app/);
    expect(m).not.toMatch(/external:\s*\n\s*fetch/);
  });
});
