/** Only STORE reads count against the per-minute read budget (a chunk served from the executor's cache costs nothing); a step of about 1,250 pieces stays under the budget; a batch that can never fit ends with a named reason. */
import { describe, it, expect } from 'vitest';
import { immutableChunkReads } from '../../../../src/infra/enterprise/collectionExecutor';
import { COLLECTION_POLICY } from '../../../../src/domain/enterprise/collection/policy';
import { chunkKeyAddr } from '../../../../src/domain/enterprise/storageKeys';
import { makeAcceptance } from '../../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../../support/scale/index.mts';

const who = { accountId: 'SYN_admin' };
const kvOf = (store: Map<string, unknown>, counter: { gets: number }) => ({ get: async (k: string) => { counter.gets++; return store.get(k); }, set: async () => undefined, delete: async () => undefined, list: async () => ({ keys: [], nextCursor: null }) }) as never;

describe('only store reads are counted', () => {
  it('a seal of 1,250 pieces costs exactly 1,250 store reads (below the policy budget of 2,500); reading them again (interim, commit, verification) costs 0 more', async () => {
    const store = new Map<string, unknown>(); const keys: string[] = [];
    for (let i = 0; i < 1250; i++) { const k = chunkKeyAddr('ds1', i, i.toString(16).padStart(8, '0')); store.set(k, { items: [i] }); keys.push(k); }
    const c = { gets: 0 }; let counted = 0; const kv: any = immutableChunkReads(kvOf(store, c), { onStoreRead: () => { counted++; } });
    for (const k of keys) await kv.get(k);
    expect(counted).toBe(1250); expect(c.gets).toBe(1250); expect(counted).toBeLessThan(COLLECTION_POLICY.kvReadBudgetPerMinute);
    for (const k of keys) await kv.get(k);   // second pass: from the cache
    expect(counted, 'cached reads cost nothing').toBe(1250); expect(c.gets).toBe(1250);
  });
  it('the largest possible step (the checkpoint holds at most 16,000 characters of piece ids = 2,000 pieces) is below the budget, so a fresh minute always lets one step finish: no livelock', () => {
    expect(16_000 / 8).toBeLessThan(COLLECTION_POLICY.kvReadBudgetPerMinute);
  });
});

describe('a batch that can never fit ends with a named reason', () => {
  it('a budget of 1 read per minute: every list ends FAILED with KV_READ_BUDGET_BATCH_TOO_LARGE (job NOTHING_SEALED) after a bounded number of steps, never looping through pauses', async () => {
    const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('medium', { name: 'kvl', users: 700, projects: 260, hiddenFromApp: 0, schemes: 12, shortPageRate: 0 } as any), sizeClass: 'medium', firstSlice: true, kvReadBudget: 1 } as never);
    let last: any; let n = 0;
    for (; n < 300; n++) {
      last = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'kvl-0001', collectionKind: 'FULL' }, who);
      if (last?.data?.job?.terminal) break;
      const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
      await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
    }
    expect(n, 'terminal after a bounded number of calls').toBeLessThan(300);
    const job: any = await a.rt.store.getJob(last.data.job.jobId);
    // Changed assertion, item 2: a list that can never fit fails THAT list, named; with every list too big for the budget nothing is sealed, so the job ends NOTHING_SEALED and each list carries the name
    expect(job.terminalReason).toBe('NOTHING_SEALED');
    const codes = Object.values(job.checkpoint.datasets).filter((d: any) => d.status === 'FAILED').map((d: any) => d.failureCode);
    expect(codes.length).toBeGreaterThan(0); expect(new Set(codes)).toEqual(new Set(['KV_READ_BUDGET_BATCH_TOO_LARGE']));
    expect(job.waits, 'no quota wait was used up by the budget').toBe(0);
  }, 300_000);
});
