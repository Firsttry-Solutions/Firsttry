/** Export / presentation / resolver reads: a piece read claims its storage units from the installation ledger BEFORE it reads; an unknown size claims the maximum (24), a small value gives the difference back to the same reader, and a minute with too few units left is a NAMED wait with nothing read. */
import { describe, it, expect } from 'vitest';
import { unitClaimingReads, StorageReadBudgetWait, StorageReadTooLarge, assertFitsOneMinute } from '../../../../src/infra/enterprise/readBudgetLedger';
import { chunkKeyAddr } from '../../../../src/domain/enterprise/storageKeys';

function store() {
  const m = new Map<string, unknown>(); const reads: string[] = []; const writes: string[] = [];
  const kv = {
    async get(k: string) { reads.push(k); return m.get(k); },
    async set(k: string, v: unknown, o?: { failIfExists?: boolean }) { if (o?.failIfExists && m.has(k)) { const e: any = new Error('exists'); e.code = 'ALREADY_EXISTS'; throw e; } writes.push(k); m.set(k, v); },
    async list() { return { keys: [] as string[], nextCursor: null as string | null }; },
    other() { return 'bound'; },
  };
  return { kv, m, reads, writes };
}
const pieceKey = (i: number) => chunkKeyAddr('ds_a', i, '0123abcd');
const BIG = 'x'.repeat(200_000);   // 20 units

describe('resolver read units (round 7)', () => {
  it('an unknown-size piece read claims 24 units first; a budget of 100 allows 4 big reads and the 5th is a named wait BEFORE any read', async () => {
    const s = store(); let now = 5 * 60_000 + 1_000; for (let i = 0; i < 6; i++) s.m.set(pieceKey(i), BIG);
    const kv = unitClaimingReads(s.kv as any, { nowMs: () => now, budget: 100, tag: 't' });
    const got = []; for (let i = 0; i < 4; i++) got.push(((await kv.get(pieceKey(i))) as string).length);
    expect(got).toEqual([200_000, 200_000, 200_000, 200_000]);
    const before = s.reads.filter((k) => k === pieceKey(4)).length;
    await expect(kv.get(pieceKey(4))).rejects.toMatchObject({ code: 'KV_READ_BUDGET', retryable: true, name: 'StorageReadBudgetWait' });
    expect(s.reads.filter((k) => k === pieceKey(4)).length, 'nothing was read for the refused call').toBe(before);
    now += 60_000;   // the next minute has units again
    expect(((await kv.get(pieceKey(4))) as string).length).toBe(200_000);
  });
  it('a small value gives the unused units back to the same reader: 100 tiny pieces fit a budget of 200 although each claimed 24 up front (24 + 99 single units)', async () => {
    const s = store(); const now = 7 * 60_000 + 1_000; for (let i = 0; i < 100; i++) s.m.set(pieceKey(i), 'tiny');
    const kv = unitClaimingReads(s.kv as any, { nowMs: () => now, budget: 200, tag: 't' });
    for (let i = 0; i < 100; i++) expect(await kv.get(pieceKey(i))).toBe('tiny');
  });
  it('a wait carries the next minute as its retry time; other keys and members pass through untouched and the storage view keeps its methods', async () => {
    const s = store(); const now = 9 * 60_000 + 1_000; for (let i = 0; i < 3; i++) s.m.set(pieceKey(i), BIG);
    const kv: any = unitClaimingReads(s.kv as any, { nowMs: () => now, budget: 48, tag: 't' });
    await kv.get(pieceKey(0)); await kv.get(pieceKey(1));
    const e: any = await kv.get(pieceKey(2)).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(StorageReadBudgetWait); expect(e.resumeAfterMs).toBe(10 * 60_000 + 1_000);
    expect(kv.other()).toBe('bound'); expect(await kv.get('ft:gov:v1:other')).toBeUndefined();
  });
  it('a claim larger than the whole minute, and a ceiling check, refuse before reading and name the ceiling', async () => {
    const s = store(); s.m.set(pieceKey(0), BIG);
    const kv = unitClaimingReads(s.kv as any, { nowMs: () => 60_000, budget: 10, tag: 't' });
    await expect(kv.get(pieceKey(0))).rejects.toBeInstanceOf(StorageReadTooLarge);
    expect(s.reads, 'no read happened').toEqual([]);
    expect(() => assertFitsOneMinute(4_001, 4_000, 'EXPORT_READ_TOO_LARGE')).toThrowError('EXPORT_READ_TOO_LARGE');
    expect(() => assertFitsOneMinute(4_000, 4_000, 'EXPORT_READ_TOO_LARGE')).not.toThrow();
  });
});
