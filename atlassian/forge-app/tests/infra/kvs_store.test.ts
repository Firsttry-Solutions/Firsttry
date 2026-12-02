/** Simulated @forge/kvs per its documentation (NOT a Forge verification). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const setCalls: any[] = [];
let getReturn: any;
let pages: any[] = [];
let pageIdx = 0;
vi.mock('@forge/kvs', () => ({
  MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' },
  WhereConditions: { beginsWith: (p: string) => ({ prefix: p }) },
  kvs: {
    set: vi.fn(async (k: string, v: unknown, o: unknown) => { setCalls.push([k, v, o]); }),
    get: vi.fn(async () => getReturn),
    query: vi.fn(() => { const b: any = { where: () => b, limit: () => b, cursor: () => b, getMany: async () => pages[pageIdx++] ?? { results: [] } }; return b; }),
  },
}));
import { ttlFromDays, isExpired, setWithRetention, getUnexpired, listUnexpiredByPrefix, MAX_TTL_DAYS } from '../../src/infra/kvs_store';

const NOW = Date.parse('2026-12-02T00:00:00.000Z');
beforeEach(() => { setCalls.length = 0; getReturn = undefined; pages = []; pageIdx = 0; });

describe('ttl option (documented shape: { unit, value }, maximum one year)', () => {
  it('accepts 1..365 days and rejects zero, negative, fractional, NaN, over one year and strings', () => {
    expect(ttlFromDays(90)).toEqual({ unit: 'DAYS', value: 90 });
    expect(ttlFromDays(MAX_TTL_DAYS).value).toBe(365);
    for (const bad of [0, -1, 1.5, NaN, 366, '90' as any]) expect(() => ttlFromDays(bad)).toThrow(/KVS_TTL_INVALID/);
  });
  it('setWithRetention passes { ttl: { unit: DAYS, value } } to kvs.set (not the legacy bare-seconds number)', async () => {
    await setWithRetention('k', { a: 1 }, 90);
    expect(setCalls).toEqual([['k', { a: 1 }, { ttl: { unit: 'DAYS', value: 90 } }]]);
  });
  it('the plan maximums (90, 180, 365 days) are all within the platform maximum; a longer plan would not be', () => {
    for (const d of [90, 180, 365]) expect(() => ttlFromDays(d)).not.toThrow();
    expect(() => ttlFromDays(366)).toThrow();
  });
});
describe('expiry visibility (deletion is asynchronous, up to 48 hours)', () => {
  it('isExpired: past, equal and unparseable are expired; future and absent are not', () => {
    expect(isExpired('2026-12-01T23:59:59.000Z', NOW)).toBe(true);
    expect(isExpired('2026-12-02T00:00:00.000Z', NOW)).toBe(true);
    expect(isExpired('garbage', NOW)).toBe(true);
    expect(isExpired(12345 as any, NOW)).toBe(true);
    expect(isExpired('2026-12-02T00:00:01.000Z', NOW)).toBe(false);
    expect(isExpired(undefined, NOW)).toBe(false);
  });
  it('getUnexpired hides a value whose expireTime has passed even though the platform still returned it', async () => {
    getReturn = { key: 'k', value: 'v', expireTime: '2026-12-01T00:00:00.000Z' };
    expect(await getUnexpired('k', NOW)).toBeUndefined();
    getReturn = { key: 'k', value: 'v', expireTime: '2027-01-01T00:00:00.000Z' };
    expect(await getUnexpired('k', NOW)).toBe('v');
    getReturn = 'bare'; expect(await getUnexpired('k', NOW)).toBe('bare');
    getReturn = undefined; expect(await getUnexpired('k', NOW)).toBeUndefined();
  });
  it('listUnexpiredByPrefix follows cursors across pages and drops expired records', async () => {
    pages = [
      { results: [{ key: 'a:1', value: 1, expireTime: '2027-01-01T00:00:00.000Z' }, { key: 'a:2', value: 2, expireTime: '2026-11-01T00:00:00.000Z' }], nextCursor: 'c1' },
      { results: [{ key: 'a:3', value: 3 }], nextCursor: undefined },
    ];
    const out = await listUnexpiredByPrefix('a:', NOW);
    expect(out.map((r) => r.key)).toEqual(['a:1', 'a:3']);
  });
  it('a failing page propagates (no silent partial list)', async () => {
    pages = [{ results: [], nextCursor: 'c1' }]; pageIdx = 0;
    const kvsMod: any = await import('@forge/kvs');
    kvsMod.kvs.query.mockImplementationOnce(() => { const b: any = { where: () => b, limit: () => b, cursor: () => b, getMany: async () => { throw new Error('page failed'); } }; return b; });
    await expect(listUnexpiredByPrefix('a:', NOW)).rejects.toThrow(/page failed/);
  });
});
