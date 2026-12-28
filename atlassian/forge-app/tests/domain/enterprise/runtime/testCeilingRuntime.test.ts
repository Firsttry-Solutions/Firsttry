/** AUTHORISED-TEST ceiling through the real runner and executor: it speeds an administrator FULL run of an xl site only when configured, never changes what is collected, and the production default is unchanged. */
import { describe, it, expect } from 'vitest';
import { makeRuntime } from './support/runtimeRig.mts';
import { customSpec } from '../../../support/scale/index.mts';

async function run(testCeiling?: number) {
  const rt = makeRuntime({ sizeClass: 'xl', ...(testCeiling ? { testCeiling } : {}), tenant: customSpec('xl', { name: 'tc-xl', users: 50000, projects: 10000, hiddenFromApp: 0, schemes: 200, shortPageRate: 0 }) });
  const a: any = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'req-admin-0201', collectionKind: 'FULL' });
  let hours = -1; let spent = 0;
  for (let i = 0; i < 400; i++) {
    const st: any = await rt.call('ft_getCollectionJobStatus_v1', { jobId: a.data?.job?.jobId });
    if (st?.data?.terminal) { hours = i; break; }
    await rt.world.clock.run(rt.world.clock.sleep(3_600_000));
    await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'req-admin-0201', collectionKind: 'FULL' }); await rt.drain();
  }
  const id = rt.jobKeys()[0].slice('ft:gov:v1:ejob:'.length); const job: any = await rt.store.getJob(id);
  const ds = Object.fromEntries(Object.entries(job.checkpoint.datasets).map(([k, v]: any) => [k, `${v.status}/${v.recordsCollected}/${v.coverageState}`]));
  return { hours, terminalReason: job.terminalReason, ds, state: job.state };
}

describe('authorised-test point ceiling, xl administrator FULL run (the run is still driven by one administrator call per simulated hour)', () => {
  it('24,000 ceiling finishes in far fewer hours than the 3,000 production cap, with identical collected data and coverage', async () => {
    const base = await run(); const fast = await run(24_000);
    console.log('TESTCEILING base', JSON.stringify(base), 'fast', JSON.stringify(fast));
    expect(fast.ds).toEqual(base.ds);
    expect(fast.hours).toBeGreaterThan(0); expect(fast.hours).toBeLessThan(base.hours);
    expect(fast.terminalReason).toBe(base.terminalReason);
  }, 500_000);
});
