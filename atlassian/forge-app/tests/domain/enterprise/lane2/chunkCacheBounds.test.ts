/** The per-executor chunk read cache is bounded by entries AND bytes, caches only content-addressed chunk keys, and never changes a read result. */
import { describe, it, expect } from 'vitest';
import { immutableChunkReads, CHUNK_CACHE_MAX_BYTES } from '../../../../src/infra/enterprise/collectionExecutor';
import { KEY_FAMILIES } from '../../../../src/domain/enterprise/storageKeys';

const P = KEY_FAMILIES.DATASET_CHUNK.prefix;
const key = (i: number) => `${P}ds_x:${String(i).padStart(10, '0')}:${(i % 0xffffffff).toString(16).padStart(8, '0')}`;
function store(values: Map<string, unknown>) { const reads: string[] = []; return { reads, kv: { get: async (k: string) => { reads.push(k); return values.get(k); }, set: async () => undefined, delete: async () => undefined, list: async () => ({ keys: [], nextCursor: null }) } as never }; }
const stats = (kv: any) => kv.__cacheStats() as { entries: number; bytes: number };

describe('chunk read cache bounds', () => {
  it('the default byte allowance is about 50 MB', () => { expect(CHUNK_CACHE_MAX_BYTES).toBe(50 * 1024 * 1024); });
  it('stays under the byte limit with few, large chunks (the entry count alone would not)', async () => {
    const big = { items: ['x'.repeat(400_000)] }; const values = new Map<string, unknown>(); for (let i = 0; i < 40; i++) values.set(key(i), big);
    const s = store(values); const kv: any = immutableChunkReads(s.kv, { bytes: 2_000_000 });
    for (let i = 0; i < 40; i++) { expect(await kv.get(key(i))).toBe(big); expect(stats(kv).bytes).toBeLessThanOrEqual(2_000_000); }
  });
  it('a value larger than the whole allowance is returned but never cached; reads always return the stored value', async () => {
    const huge = { items: ['y'.repeat(300_000)] }; const s = store(new Map([[key(1), huge]])); const kv: any = immutableChunkReads(s.kv, { bytes: 100_000 });
    expect(await kv.get(key(1))).toBe(huge); expect(await kv.get(key(1))).toBe(huge);
    expect(stats(kv)).toEqual({ entries: 0, bytes: 0 }); expect(s.reads.length).toBe(2);
  });
  it('the entry count is bounded too, hits do not reach the store, and non-chunk keys are never cached', async () => {
    const values = new Map<string, unknown>(); for (let i = 0; i < 30; i++) values.set(key(i), { items: [i] }); values.set('ft:gov:v1:other', { a: 1 });
    const s = store(values); const kv: any = immutableChunkReads(s.kv, { entries: 10 });
    for (let i = 0; i < 30; i++) await kv.get(key(i));
    expect(stats(kv).entries).toBeLessThanOrEqual(10);
    const before = s.reads.length; await kv.get(key(29)); expect(s.reads.length, 'a cached chunk is not re-read').toBe(before);
    await kv.get('ft:gov:v1:other'); await kv.get('ft:gov:v1:other'); expect(s.reads.filter((k) => k === 'ft:gov:v1:other').length, 'non-chunk keys pass straight through').toBe(2);
    expect(await kv.get(key(999))).toBeUndefined();
  });
});
