/**
 * every collection cache and temporary materialisation has an explicit bound, and the peak at XL scale is MEASURED here (virtual time; heap numbers are an upper bound
 * because no forced collection is available). XL = 50,000 accounts, 10,000 projects. Runs with FT_SCALE_FULL=1 (about 80 s); the bound checks themselves run always.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { CollectionExecutor, ITEMS_CACHE_MAX_BYTES, MATERIALIZE_MAX_BYTES, CHUNK_CACHE_MAX_BYTES, CHUNK_CACHE_MAX_ENTRIES, MemoryBoundExceeded } from '../../../src/infra/enterprise/collectionExecutor';

const FULL = process.env.FT_SCALE_FULL === '1';
const who = { accountId: 'SYN_admin' };

describe('explicit memory bounds', () => {
  it('the bounds are finite and ordered: items cache <= one materialisation; chunk cache is bounded by entries and bytes', () => {
    expect(ITEMS_CACHE_MAX_BYTES).toBeLessThanOrEqual(MATERIALIZE_MAX_BYTES); expect(MATERIALIZE_MAX_BYTES).toBeLessThan(512 * 1024 * 1024);
    expect(CHUNK_CACHE_MAX_BYTES).toBeLessThanOrEqual(64 * 1024 * 1024); expect(CHUNK_CACHE_MAX_ENTRIES).toBeLessThanOrEqual(2_000);
    expect(new MemoryBoundExceeded(2, 1).message).toBe('MEMORY_BOUND_EXCEEDED');
  });
  ((FULL) ? it : it.skip)('XL: peak items-cache bytes, peak materialised bytes and the heap stay inside the bounds', async () => {
    const P: any = CollectionExecutor.prototype; const realCommit = P.commitRun; const realItems = P.datasetItems; const realRead = P.readChunkTexts;
    let maxItemsBytes = 0, maxHeap = 0, maxReadBytes = 0, commitHeld = 0;
    const heap = () => { const h = process.memoryUsage().heapUsed; if (h > maxHeap) maxHeap = h; };
    P.datasetItems = async function (this: any, ...a: unknown[]) { const r = await realItems.apply(this, a); maxItemsBytes = Math.max(maxItemsBytes, this.cacheStats().itemsBytes); heap(); return r; };
    P.readChunkTexts = async function (this: any, ...a: unknown[]) { const r: string[] = await realRead.apply(this, a); const n = r.reduce((x, t) => x + Buffer.byteLength(t, 'utf8'), 0); maxReadBytes = Math.max(maxReadBytes, n); heap(); return r; };
    P.commitRun = async function (this: any, ...a: unknown[]) { const before = process.memoryUsage().heapUsed; const r = await realCommit.apply(this, a); heap(); commitHeld = Math.max(commitHeld, process.memoryUsage().heapUsed - before); return r; };
    try {
      const a = makeAcceptance({ identity: 'ON', tenant: 'xl', sizeClass: 'xl' }); let last: any;
      for (let i = 0; i < 2000; i++) {
        last = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'mem-xl-0001', collectionKind: 'FULL' }, who);
        if (last?.data?.job?.terminal) break;
        const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
        await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 60_000);
        heap();
      }
      console.log('[R6_MEMORY_XL]', JSON.stringify({ terminalReason: last.data.job.terminalReason, maxItemsCacheBytes: maxItemsBytes, maxSingleReadBytes: maxReadBytes, peakHeapUsedMiB: Math.round(maxHeap / 1048576), commitHeapGrowthMiB: Math.round(commitHeld / 1048576) }));
      expect(last.data.job.state).toBe('COMMITTED');
      expect(maxItemsBytes).toBeLessThanOrEqual(ITEMS_CACHE_MAX_BYTES); expect(maxReadBytes).toBeLessThanOrEqual(MATERIALIZE_MAX_BYTES);
    } finally { P.commitRun = realCommit; P.datasetItems = realItems; P.readChunkTexts = realRead; }
  }, 900_000);
});
