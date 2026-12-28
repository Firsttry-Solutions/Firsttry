/**
 * Companion to def42QueueRetry.test.ts (20a there is unchanged and stays RED: it is an acceptance failure for the missing product-side delivery limit).
 * Added here, measured on the same documented-retry model (FakeQueue.enablePlatformRetry): (c) how many deliveries WORK (touch Jira or storage) when a consumer keeps failing after real work,
 * (d) what the later ones cost in time, (e)/(f) a worker that hangs BEFORE it takes the job and one that hangs AFTER it took it. Each assertion message carries the measured values.
 * Where the product has no limit yet the assertion is red; none of them is weakened or skipped.
 */
import { describe, it, expect } from 'vitest';
import { makeRuntime, type Runtime } from './support/runtimeRig.mts';

const MAX_WORKING = 12, LATER_MAX_MS = 5_000;
async function scheduledJob(rt: Runtime) {
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  rt.queue.enablePlatformRetry();
  const r = await rt.pump(); expect(r.status).toBe('COMPLETED');
}
type Row = { n: number; jira: number; writes: number; ms: number };
/** Wraps the real consumer; records for every delivery the Jira calls, storage writes and virtual time it used. */
function measured(rt: Runtime, rows: Row[], around: (n: number, run: () => Promise<unknown>) => Promise<unknown>) {
  const real = rt.consumer; let n = 0;
  rt.queue.setConsumer(async ({ body, attempt }) => {
    const i = ++n; const j0 = rt.world.meter.jira.calls, w0 = rt.writes(), t0 = rt.world.clock.now();
    try { return await around(i, () => real({ payload: body, retryContext: { retryCount: attempt - 1 } } as any, { cloudId: 'x' }) as any) as any; }
    finally { rows.push({ n: i, jira: rt.world.meter.jira.calls - j0, writes: rt.writes() - w0, ms: rt.world.clock.now() - t0 }); }
  });
}
const working = (rows: Row[]) => rows.filter((r) => r.jira > 0 || r.writes > 0);

describe('DEF-42 round 7: a consumer that keeps failing, and workers that hang', () => {
  it('20c. a consumer that throws after real work: at most 12 deliveries do any work (Jira call or storage write)', async () => {
    const rt = makeRuntime(); await scheduledJob(rt); const rows: Row[] = [];
    measured(rt, rows, async (_n, run) => { await run(); throw new Error('simulated timeout after work'); });
    await rt.drain();
    expect(rows.length, 'the consumer was delivered to').toBeGreaterThan(0);
    expect(working(rows).length, `working deliveries=${working(rows).length} of ${rows.length}; jira=${rows.reduce((s, r) => s + r.jira, 0)} writes=${rows.reduce((s, r) => s + r.writes, 0)}`).toBeLessThanOrEqual(MAX_WORKING);
  });
  it('20d. deliveries after the 12th working one are refused quickly: each takes at most 5 s of run time and makes no Jira call', async () => {
    const rt = makeRuntime(); await scheduledJob(rt); const rows: Row[] = [];
    measured(rt, rows, async (_n, run) => { await run(); throw new Error('simulated timeout after work'); });
    await rt.drain();
    const later = rows.slice(MAX_WORKING);
    const slow = later.filter((r) => r.ms > LATER_MAX_MS || r.jira > 0);
    expect(slow.length, `later deliveries=${later.length}; slow-or-working=${slow.length}; totalLaterSeconds=${later.reduce((s, r) => s + r.ms, 0) / 1000}`).toBe(0);
  });
  it('20e. a worker that hangs BEFORE it takes the job (killed at the invocation limit, three times): no Jira call is made by a hung delivery, then the job commits exactly once', async () => {
    const rt = makeRuntime(); await scheduledJob(rt); const rows: Row[] = [];
    measured(rt, rows, async (n, run) => { if (n <= 3) { await rt.world.clock.sleep(10 * 60_000); return undefined; } return run(); });
    await rt.drain();
    const hung = rows.filter((r) => r.n <= 3);   // a delivery killed at the platform limit may leave no row at all (its finally does not run)
    expect(hung.reduce((s, r) => s + r.jira, 0), `hung deliveries: ${JSON.stringify(hung)}`).toBe(0);
    expect(hung.length, 'the hung deliveries ran for the whole hang (virtual) and were then cut by the platform').toBeLessThanOrEqual(3);
    const id = rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length);
    let st = (await rt.store.getJob(id))?.state; let hours = 0;
    while (st !== 'COMMITTED' && hours < 6) { await rt.world.clock.run(rt.world.clock.sleep(3_600_000)); await rt.pump(); await rt.drain(); st = (await rt.store.getJob(id))?.state; hours++; }
    expect(rt.jobKeys().length, 'one job').toBe(1);
    expect(st, `state after ${hours} extra hours; deliveries=${rows.length}`).toBe('COMMITTED');
    expect(rows.length, 'deliveries stay bounded').toBeLessThanOrEqual(MAX_WORKING);
  });
  it('20f. a worker that hangs AFTER it took the job and did real work (killed, twice): the next delivery recovers it, one job, one committed run, Jira work not repeated beyond 1.5x an undisturbed run', async () => {
    const base = makeRuntime(); await scheduledJob(base); const baseRows: Row[] = []; measured(base, baseRows, (_n, run) => run() as Promise<unknown>); await base.drain();
    const baseJira = base.world.meter.jira.calls;
    const rt = makeRuntime(); await scheduledJob(rt); const rows: Row[] = [];
    measured(rt, rows, async (n, run) => { const v = await run(); if (n <= 2) await rt.world.clock.sleep(10 * 60_000); return v; });
    await rt.drain();
    const id = rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length);
    let st = (await rt.store.getJob(id))?.state; let hours = 0;
    while (st !== 'COMMITTED' && hours < 6) { await rt.world.clock.run(rt.world.clock.sleep(3_600_000)); await rt.pump(); await rt.drain(); st = (await rt.store.getJob(id))?.state; hours++; }
    const manifests = (rt.world.kvs as any).rawKeys('ft:gov:v1:rman:').length;
    expect(rt.jobKeys().length, 'one job').toBe(1);
    expect(st, `state after ${hours} extra hours`).toBe('COMMITTED');
    expect(manifests, 'one run manifest').toBe(1);
    expect(rt.world.meter.jira.calls, `jira calls ${rt.world.meter.jira.calls} vs undisturbed ${baseJira}`).toBeLessThanOrEqual(Math.ceil(baseJira * 1.5));
  });
});
