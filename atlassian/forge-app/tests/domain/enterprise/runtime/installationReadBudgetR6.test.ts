/**
 * the per-minute storage-read budget is shared by EVERY executor of the installation. Reads are claimed in blocks from create-only ledger keys, so two executors
 * (a worker and a restarted/stale one) in the same minute can never together read more than the budget; cached reads are not physical reads and are not counted.
 */
import { describe, it, expect } from 'vitest';
import { claimReadBlock, blockSizeFor } from '../../../../src/infra/enterprise/readBudgetLedger';
import { immutableChunkReads, effectiveKvReadBudget, KvReadBudgetWait } from '../../../../src/infra/enterprise/collectionExecutor';
import { COLLECTION_POLICY } from '../../../../src/domain/enterprise/collection/policy';
import { readBudgetKey, KEY_FAMILIES, ttlFor } from '../../../../src/domain/enterprise/storageKeys';

const mem = () => { const m = new Map<string, unknown>(); const kv = { set: async (k: string, v: unknown, o?: { failIfExists?: boolean }) => { if (o?.failIfExists && m.has(k)) { const e: any = new Error('key already exists'); e.code = 'KEY_ALREADY_EXISTS'; throw e; } m.set(k, v); } }; return { m, kv }; };

describe('installation-wide read budget ledger', () => {
  it('the production budget is 25 blocks of 100 per minute; N executors together can claim 25 blocks and no more', async () => {
    const { m, kv } = mem(); const budget = COLLECTION_POLICY.kvReadBudgetPerMinute; expect(blockSizeFor(budget)).toBe(100);
    let total = 0; const executors = 7;
    for (let round = 0; round < 40; round++) for (let e = 0; e < executors; e++) { const c = await claimReadBlock(kv, 29_000_000, budget, `e${e}`, e * 3); total += c.granted; }
    expect(total, 'all executors together, one minute').toBe(budget); expect(m.size).toBe(25);
    const next = await claimReadBlock(kv, 29_000_001, budget, 'e0'); expect(next.granted, 'the next minute has its own blocks').toBe(100);
  });
  it('a small test budget keeps its exact value (one read per block)', async () => {
    const { kv } = mem(); let total = 0; for (let i = 0; i < 50; i++) total += (await claimReadBlock(kv, 1, 14, 'x')).granted; expect(total).toBe(14);
  });
  it('the ledger keys are a registered family with a short TTL and hold no data', () => {
    expect(KEY_FAMILIES.READ_BUDGET.prefix).toBe('ft:gov:v1:rbud:'); expect(ttlFor('READ_BUDGET')).toEqual({ unit: 'DAYS', value: 1 }); expect(readBudgetKey(5, 2)).toMatch(/^ft:gov:v1:rbud:5:0002$/);
  });
  it('cached reads are not physical reads: 3,000 reads of 1,250 distinct chunks claim exactly 13 blocks (1,250 reads), never 30', async () => {
    const { m, kv } = mem(); let physical = 0; const store = new Map<string, unknown>();
    const keys = Array.from({ length: 1250 }, (_, i) => `ft:gov:v1:chunk:ds_x:${String(i).padStart(10, '0')}:${i.toString(16).padStart(8, '0')}`); keys.forEach((k) => store.set(k, { i: 1 }));
    let allow = 0, block = 0; const minute = 7; const budget = COLLECTION_POLICY.kvReadBudgetPerMinute;
    const cached: any = immutableChunkReads({ get: async (k: string) => { physical++; return store.get(k); }, set: async () => undefined, delete: async () => undefined, list: async () => ({ keys: [], nextCursor: null }) } as never, { onStoreRead: async () => { if (allow < 1) { const c = await claimReadBlock(kv, minute, budget, 'w', block); if (c.granted === 0) throw new KvReadBudgetWait(0); allow += c.granted; block = c.block + 1; } allow--; } });
    for (let pass = 0; pass < 3; pass++) for (const k of keys.concat(keys.slice(0, 250))) await cached.get(k);
    expect(physical).toBe(1250); expect(m.size).toBe(13);
  });
  it('two executors with the production budget: the second is parked (KvReadBudgetWait) once the first has claimed every block; the effective budget can still only be lowered', async () => {
    const { kv } = mem(); const budget = effectiveKvReadBudget(1_000_000); expect(budget).toBe(COLLECTION_POLICY.kvReadBudgetPerMinute);
    for (let i = 0; i < 25; i++) expect((await claimReadBlock(kv, 9, budget, 'first')).granted).toBe(100);
    expect((await claimReadBlock(kv, 9, budget, 'second')).granted, 'nothing left for the second executor in this minute').toBe(0);
  });
});

import { CollectionExecutor } from '../../../../src/infra/enterprise/collectionExecutor';
import { chunkKeyAddr } from '../../../../src/domain/enterprise/storageKeys';

describe('two real executors of one installation in one minute (worker + stale/restarted worker)', () => {
  it('together they perform at most the budget of physical reads; the second one is parked, not served over the budget', async () => {
    const ds = 'ds_' + 'b'.repeat(32); const N = 2000; const store = new Map<string, unknown>(); let physical = 0;
    // An entry is the 8-hex address plus one digit, the piece's size in 10 KB storage units (here 1 unit: the pieces are tiny)
    const shas = Array.from({ length: N }, (_, i) => (i + 1).toString(16).padStart(8, '0') + '1').join('');
    for (let i = 0; i < N; i++) store.set(chunkKeyAddr(ds, i, shas.slice(i * 9, i * 9 + 8)), { items: [i] });
    const kv: any = { get: async (k: string) => { if (!k.includes(':rbud:')) physical++; return store.get(k); }, list: async () => ({ keys: [], nextCursor: null }), delete: async () => undefined,
      set: async (k: string, v: unknown, o?: { failIfExists?: boolean }) => { if (o?.failIfExists && store.has(k)) { const e: any = new Error('key already exists'); e.code = 'KEY_ALREADY_EXISTS'; throw e; } store.set(k, v); } };
    const mk = () => { const e: any = new CollectionExecutor({ kv, store: {} as never, clock: { nowMs: () => 61 * 60_000 + 5 }, chain: {} as never, jira: {} as never } as never); e.pacing = true; return e; };
    const a = mk(), b = mk(); let outcomeA = 'ok', outcomeB = 'ok';
    try { await a.readChunkTexts(ds, N, shas); } catch (e: any) { outcomeA = e.name; }
    try { await b.readChunkTexts(ds, N, shas); } catch (e: any) { outcomeB = e.name; }
    expect(outcomeA).toBe('ok'); expect(outcomeB, 'the second executor is parked by the shared budget').toBe('KvReadBudgetWait');
    expect(physical, 'physical reads of both executors together in this minute').toBeLessThanOrEqual(COLLECTION_POLICY.kvReadBudgetPerMinute);
  });
});
