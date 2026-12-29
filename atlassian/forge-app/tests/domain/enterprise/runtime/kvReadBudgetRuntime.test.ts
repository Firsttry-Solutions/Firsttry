/** Storage read budget through the real runner and executor: near the per-minute limit a batch WAITS for the next minute (KV_READ_BUDGET), it never fails, and what is collected is identical. */
import { describe, it, expect } from 'vitest';
import { makeRuntime } from './support/runtimeRig.mts';
import { customSpec } from '../../../support/scale/index.mts';

const tenant = () => customSpec('medium', { name: 'kvb-medium', users: 700, projects: 260, hiddenFromApp: 0, schemes: 12, shortPageRate: 0 } as any);
async function run(kvReadBudget?: number) {
  const rt = makeRuntime({ sizeClass: 'medium', tenant: tenant(), ...(kvReadBudget ? { kvReadBudget } : {}) });
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  let reasons: string[] = [];
  for (let i = 0; i < 400; i++) {
    await rt.pump(); await rt.drain();
    const id = rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length); const job: any = id ? await rt.store.getJob(id) : null;
    if (job) { if (job.lastErrorCode) reasons.push(String(job.lastErrorCode)); if (['COMMITTED', 'FAILED', 'PARTIAL'].includes(job.state)) return { job, rt, reasons }; }
    await rt.world.clock.run(rt.world.clock.sleep(61_000));
  }
  const id = rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length); return { job: id ? await rt.store.getJob(id) : null, rt, reasons };
}
describe('storage read budget', () => {
  it('a tiny per-minute budget makes the batch wait (job still COMMITTED, never FAILED), with the same collected data as the normal budget', async () => {
    const normal = await run(); const tight = await run(200);   // Changed INPUT, no assertion changed: the opening manifest reads claim their real size bound instead of 24 units each, so 400 units no longer forces a pause (measured: 300 none, 200 pauses and commits, 120 does not finish in this test); earlier: an earlier change 400 (was 6 reads)
    // (previous note) // Changed INPUT, no assertion changed: only store reads are counted now, so a budget of 1 is below what one batch needs (that case ends with the named reason KV_READ_BUDGET_BATCH_TOO_LARGE, see kvBudgetLivelock); 6 is the smallest budget at which every batch fits and the job still pauses
    expect(normal.job?.state).toBe('COMMITTED'); expect(tight.job?.state).toBe('COMMITTED');
    const ds = (j: any) => Object.fromEntries(Object.entries(j.checkpoint.datasets).map(([k, v]: any) => [k, `${v.status}/${v.recordsCollected}`]));
    expect(ds(tight.job)).toEqual(ds(normal.job));
    expect(tight.job.waits, 'a storage-budget pause does not use up the allowed waits').toBe(normal.job.waits);
    expect(tight.job.terminalReason).toBe(normal.job.terminalReason);
    // the platform never refused a READ (refusedReads counts per-minute and per-second read refusals only; meter.kvs.rejected also counts WRITE validation/conflict rejections, so it is not used here)
    expect(normal.rt.world.meter.kvs.refusedReads, 'normal budget: reads refused by the platform').toBe(0);
    expect(tight.rt.world.meter.kvs.refusedReads, 'tight budget: reads refused by the platform').toBe(0);
    expect(tight.rt.world.meter.kvs.refusedWrites, 'tight budget: writes refused by the platform').toBe(0);
    const budgetWaits = (r: any) => r.rt.audit.filter((e: any) => e.reasonCode === 'KV_READ_BUDGET').length;
    expect(budgetWaits(tight), 'the waits are named KV_READ_BUDGET').toBeGreaterThan(0); expect(budgetWaits(normal)).toBe(0);
  }, 300_000);
});
