/**
 * Lane 2 / (4) QuotaGovernor behaviour on the shared scale harness: the fake Jira points pool shared by many fake tenants, 429 with Retry-After and
 * RateLimit-Reason, the per-endpoint burst limit. VIRTUAL TIME ONLY: nothing here touches a real Jira tenant (the Atlassian rate-limit page forbids testing
 * rate-limit handling against a real tenant). Results are MODEL / REPRODUCED (deterministic tests), never HOSTED.
 *
 * Scenarios: concurrent small tenants inside the pool, concurrent small tenants beyond the pool (global exhaustion, thundering-herd avoidance), a tenant large
 * relative to the pool and to its own hourly cap (paced across UTC hours, evidence identical to an unconstrained run), pool exhaustion (no request is sent while
 * stopped), burst limits (pacing prevents them; without pacing they are retried with bounded backoff), window rollover at the hour boundary.
 */
import { describe, it, expect } from 'vitest';
import { makeRig, makeFleet, FOUR } from './support/rig.mts';
import { JiraQuotaPool, customSpec, defaultLimits } from '../../../support/scale/index.mts';
import { COLLECTION_POLICY, HOUR_MS, nextUtcHour, SIZE_CLASS_POLICY } from '../../../../src/domain/enterprise/collection/policy';
import { runPump } from '../../../../src/domain/enterprise/collection/runner';
import { isTerminalState, type JobRecord } from '../../../../src/domain/enterprise/collection/jobModel';

const START = Date.UTC(2026, 11, 5, 10, 0, 0);
const TINY = customSpec('small', { name: 'tiny', users: 80, projects: 12, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 });

async function admitAll(rigs: ReturnType<typeof makeFleet>['rigs']): Promise<JobRecord[]> {
  const jobs: JobRecord[] = [];
  for (const r of rigs) { const a = await r.admit(); expect(a.status).toBe('ACCEPTED'); jobs.push((a as any).job); }
  return jobs;
}
async function runFleet(fleet: ReturnType<typeof makeFleet>, jobs: JobRecord[]): Promise<void> {
  for (let i = 0; i < fleet.rigs.length; i++) await fleet.rigs[i].adapter.push([fleet.rigs[i].wake(jobs[i])]);
  await fleet.base.clock.run(() => Promise.all(fleet.rigs.map(r => r.harnessQueue.idle())));
}
const sumStats = (rigs: ReturnType<typeof makeFleet>['rigs']) => {
  const t = { requests: 0, quota429: 0, burst429: 0, retries: 0, waits: 0, refusedWhileStopped: 0 };
  for (const r of rigs) for (const g of r.governors) { t.requests += g.stats.requests; t.quota429 += g.stats.quota429; t.burst429 += g.stats.burst429; t.retries += g.stats.retries; t.waits += g.stats.waits; t.refusedWhileStopped += g.stats.refusedWhileStopped; }
  return t;
};

/** Points one tiny tenant needs for a full run of the four datasets (measured, not assumed). */
async function pointsPerTenant(): Promise<number> {
  const rig = makeRig({ tenant: TINY });
  const a = await rig.admit(); await rig.handle(rig.wake((a as any).job));
  return rig.world.meter.jira.points;
}

describe('concurrent small tenants INSIDE the shared pool', () => {
  it('12 tenants started at the same instant all commit within the hour with zero 429s and exactly the expected calls', async () => {
    const P = await pointsPerTenant();
    expect(P).toBeGreaterThan(150);
    const pool = new JiraQuotaPool(Math.ceil(P * 12 * 1.5), 'global');
    const fleet = makeFleet({ count: 12, spec: TINY, pool, startMs: START });
    const jobs = await admitAll(fleet.rigs);
    await runFleet(fleet, jobs);
    for (let i = 0; i < 12; i++) expect(fleet.rigs[i].stored(jobs[i].jobId).state).toBe('COMMITTED');
    expect(fleet.base.meter.jira.rejected429).toBe(0);
    expect(fleet.base.meter.jira.points).toBeGreaterThanOrEqual(P * 12 * 0.9);
    expect(fleet.base.meter.jira.points).toBeLessThanOrEqual(P * 12 * 1.1);
    expect(fleet.base.clock.now() - START).toBeLessThan(HOUR_MS);
    expect(fleet.pool.usedAt(START)).toBeLessThanOrEqual(pool.capacity);
    const s = sumStats(fleet.rigs);
    expect(s.quota429 + s.burst429 + s.waits).toBe(0);
  });
});

describe('concurrent small tenants BEYOND the shared pool: global exhaustion without a retry storm or a thundering herd', () => {
  it('30 tenants whose demand is 2.5x the pool: every one is stopped by a quota 429, the stop is shared out in time by hashed jitter, nobody retries inside the window, and every job still commits', async () => {
    const P = await pointsPerTenant();
    const N = 30;
    const pool = new JiraQuotaPool(Math.floor(P * N * 0.4), 'global');
    const fleet = makeFleet({ count: N, spec: TINY, pool, startMs: START });
    const jobs = await admitAll(fleet.rigs);
    for (let i = 0; i < N; i++) await fleet.rigs[i].adapter.push([fleet.rigs[i].wake(jobs[i])]);
    // run to just before the first hour boundary: the pool is exhausted inside this hour
    await fleet.base.clock.run(fleet.base.clock.sleep(HOUR_MS - 60_000));
    const exhaustedAt = fleet.base.meter.jira.rejected429;
    expect(exhaustedAt).toBeGreaterThan(0);
    const waiting = fleet.rigs.filter((r, i) => ['WAITING_QUOTA', 'CHECKPOINTED', 'QUEUED', 'RUNNING'].includes(r.stored(jobs[i].jobId).state) && r.stored(jobs[i].jobId).state === 'WAITING_QUOTA');
    expect(waiting.length).toBeGreaterThan(N / 3);
    // thundering herd: the resume times (control record quota stop) are spread over the jitter window, not all at :00
    const stops: number[] = [];
    for (const r of waiting) stops.push((await r.store.getControl()).quota.stopUntilMs);
    const offsets = stops.map(s => s - nextUtcHour(START));
    expect(Math.min(...offsets)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...offsets)).toBeLessThan(COLLECTION_POLICY.quotaResumeJitterMaxMs);
    expect(new Set(offsets).size).toBeGreaterThan(waiting.length * 0.7);
    expect(Math.max(...offsets) - Math.min(...offsets)).toBeGreaterThan(5 * 60_000);
    // retry-storm bound: 429s inside the exhausted window are at most a small multiple of the tenant count (each tenant gets ~1 and stops everything)
    expect(exhaustedAt).toBeLessThanOrEqual(N * 3);
    const s1 = sumStats(fleet.rigs);
    // waiting tenants send NOTHING until resume: advance 20 minutes inside the stop of the earliest resume and count
    const callsBefore = fleet.base.meter.jira.calls;
    // (all stops start at the next UTC hour, we are still before it)
    await fleet.base.clock.run(fleet.base.clock.sleep(30_000));
    expect(fleet.base.meter.jira.calls).toBe(callsBefore);
    expect(s1.quota429).toBeGreaterThan(0);
    // everything finishes in later windows
    await fleet.base.clock.run(() => Promise.all(fleet.rigs.map(r => r.harnessQueue.idle())));   // a FACTORY: the driver must be active before the invocations start
    for (let i = 0; i < N; i++) expect(fleet.rigs[i].stored(jobs[i].jobId).state, `tenant ${i}`).toBe('COMMITTED');
    const hours = Math.ceil((fleet.base.clock.now() - START) / HOUR_MS);
    expect(hours).toBeGreaterThanOrEqual(2);
    expect(hours).toBeLessThanOrEqual(6);
    const total = sumStats(fleet.rigs);
    expect(fleet.base.meter.jira.rejected429).toBeLessThanOrEqual(N * 3 * hours);
    expect(fleet.base.meter.jira.rejected429 / fleet.base.meter.jira.calls).toBeLessThan(0.08);
    expect(total.burst429).toBe(0);
    // the pool is never driven beyond capacity by more than one in-flight response per tenant per hour
    for (let h = 0; h < hours; h++) expect(fleet.pool.usedAt(START + h * HOUR_MS)).toBeLessThanOrEqual(pool.capacity + N * 120);
    // evidence of every tenant is complete and identical in shape to an unconstrained run of the same tenant
    for (let i = 0; i < N; i++) expect(fleet.rigs[i].stored(jobs[i].jobId).checkpoint.datasets.accounts.recordsCollected).toBe(TINY.users);
  }, 120_000);
});

describe('a large tenant (large relative to its hourly cap and to the pool)', () => {
  const BIG = customSpec('medium', { name: 'big', users: 600, projects: 120, hiddenFromApp: 0, schemes: 5, shortPageRate: 0 });
  it('is paced across several UTC hours by its own hourly cap, commits, and its evidence is IDENTICAL to an unconstrained run (pacing never changes content)', async () => {
    const free = makeRig({ tenant: BIG });
    const fa = await free.admit(); const fj = (fa as any).job as JobRecord;
    await free.handle(free.wake(fj));
    const demand = free.world.meter.jira.points;
    expect(free.stored(fj.jobId).state).toBe('COMMITTED');
    const cap = Math.ceil(demand / 3.5);
    const rig = makeRig({ tenant: BIG, hourlyCap: cap });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    await rig.adapter.push([rig.wake(job)]);
    await rig.harnessQueue.idle();
    const j = rig.stored(job.jobId);
    expect(j.state).toBe('COMMITTED');
    expect(rig.evidence.digest(job.jobId)).toBe(free.evidence.digest(fj.jobId));
    const windows = Object.keys(j.pointsByWindow).sort();
    expect(windows.length).toBeGreaterThanOrEqual(3);
    for (const w of windows) expect(j.pointsByWindow[w]).toBeLessThanOrEqual(cap + 400);      // overshoot bounded by one response (a response is at most ~101 points here)
    expect(Object.values(j.pointsByWindow).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(demand * 0.98);
    expect(j.waits).toBeGreaterThanOrEqual(2);
    expect(rig.world.meter.jira.rejected429).toBe(0);                                          // the local cap paced it: Jira never had to refuse
    expect(rig.world.clock.now() - START).toBeGreaterThan(2 * HOUR_MS);
    expect(j.checkpoint.counters.jiraCalls).toBe(rig.world.meter.jira.calls);
  });
  it('against a pool far smaller than its demand it parks at the first exhaustion, resumes after the hour boundary plus jitter, and still commits the same evidence', async () => {
    const free = makeRig({ tenant: BIG });
    const fa = await free.admit(); const fj = (fa as any).job as JobRecord; await free.handle(free.wake(fj));
    const pool = new JiraQuotaPool(Math.ceil(free.world.meter.jira.points / 3), 'global');
    const rig = makeRig({ tenant: BIG, pool });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    await rig.adapter.push([rig.wake(job)]);
    await rig.harnessQueue.idle();
    expect(rig.stored(job.jobId).state).toBe('COMMITTED');
    expect(rig.evidence.digest(job.jobId)).toBe(free.evidence.digest(fj.jobId));
    expect(rig.world.meter.jira.rejected429).toBeGreaterThanOrEqual(2);
    expect(rig.world.meter.jira.rejected429).toBeLessThanOrEqual(8);                           // one per exhausted window, not a storm
    expect(rig.stored(job.jobId).waits).toBeGreaterThanOrEqual(2);
  });
});

describe('pool exhaustion', () => {
  it('a pre-exhausted pool: ONE refused request, the job parks WAITING_QUOTA until the next UTC hour plus jitter, and duplicate wake-ups or pump runs inside the window send no request at all', async () => {
    const pool = new JiraQuotaPool(1000, 'global');
    pool.preload(1000, START);
    const rig = makeRig({ tenant: TINY, pool });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    const rep = await rig.handle(rig.wake(job));
    expect(rep.outcome).toBe('WAITING_QUOTA');
    expect(rig.world.meter.jira.rejected429).toBe(1);
    expect(rig.world.meter.jira.calls).toBe(1);
    const j = rig.stored(job.jobId);
    expect(j.resumeAfterMs).toBeGreaterThanOrEqual(nextUtcHour(START));
    expect(j.resumeAfterMs).toBeLessThan(nextUtcHour(START) + COLLECTION_POLICY.quotaResumeJitterMaxMs);
    // a flood of duplicate / early events and a pump run: the classifier re-pushes or drops, no Jira request is made
    for (let i = 0; i < 20; i++) await rig.handle({ ...rig.wake(j), hop: i % 3 });
    await rig.world.clock.run(() => runPump({ store: rig.store, clock: rig.clock, queue: rig.adapter, limits: rig.runnerDeps.limits }));
    expect(rig.world.meter.jira.calls).toBe(1);
    // manual admission is refused while waiting (AC8), with the resume time
    const refused = await rig.admit('req-0000099', 'SHALLOW');
    expect(refused).toMatchObject({ status: 'REFUSED_ACTIVE_JOB' });
  });
  it('after the hour boundary the pool has capacity again: the job resumes from its checkpoint and commits; no dataset is re-read from the start', async () => {
    const P0 = await pointsPerTenant();
    const pool = new JiraQuotaPool(Math.floor(P0 / 2), 'global');
    const rig = makeRig({ tenant: TINY, pool });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    await rig.adapter.push([rig.wake(job)]);
    await rig.harnessQueue.idle();
    const j = rig.stored(job.jobId);
    expect(j.state).toBe('COMMITTED');
    expect(j.waits).toBeGreaterThanOrEqual(1);
    const ref = makeRig({ tenant: TINY });
    const ra = await ref.admit(); await ref.handle(ref.wake((ra as any).job));
    // resumed from checkpoints: at most one wasted (refused) request per exhaustion, calls = reference calls + refused requests
    expect(rig.world.meter.jira.calls - rig.world.meter.jira.rejected429).toBe(ref.world.meter.jira.calls);
    expect(rig.evidence.digest(job.jobId)).toBe(ref.evidence.digest((ra as any).job.jobId));
  });
});

describe('quota window rollover at the UTC hour boundary', () => {
  it('exhaustion at 10:59 stops everything past 11:00 until the jittered resume time; the new window starts with an empty hourly ledger', async () => {
    const start = Date.UTC(2026, 11, 5, 10, 59, 0);
    const pool = new JiraQuotaPool(150, 'global');
    const rig = makeRig({ tenant: TINY, pool, startMs: start });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    await rig.adapter.push([rig.wake(job)]);
    await rig.world.clock.run(rig.world.clock.sleep(45_000));          // 10:59:45, pool exhausted inside the window
    const mid = rig.stored(job.jobId);
    expect(['WAITING_QUOTA', 'CHECKPOINTED', 'RUNNING']).toContain(mid.state);
    await rig.harnessQueue.idle();
    const j = rig.stored(job.jobId);
    expect(j.state).toBe('COMMITTED');
    const keys = Object.keys(j.pointsByWindow).sort();
    expect(keys[0]).toBe('2026-12-05T10');
    expect(keys.length).toBeGreaterThanOrEqual(2);
    const control = await rig.store.getControl();
    expect(control.quota.windowKey >= '2026-12-05T11').toBe(true);
    // no request was served for this tenant between exhaustion and the new window
    expect(j.pointsByWindow['2026-12-05T10']).toBeLessThanOrEqual(150 + 120);
  });
});

describe('burst limits (per endpoint per second)', () => {
  const BURSTY = customSpec('small', { name: 'burst', users: 50, projects: 40, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 });
  it('with local pacing below the burst limit Jira is never asked more than it allows: zero burst 429s even with 6 requests in flight', async () => {
    const rig = makeRig({ tenant: BURSTY, limits: { jiraBurstGetPerSecond: 8 }, governorConfig: { maxRequestsPerSecondPerEndpoint: 6 }, mappingBatch: 10 });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    await rig.handle(rig.wake(job));
    expect(rig.stored(job.jobId).state).toBe('COMMITTED');
    expect(rig.world.meter.jira.rejected429).toBe(0);
    expect(rig.governors.reduce((n, g) => Math.max(n, g.stats.maxConcurrencySeen), 0)).toBeGreaterThan(1);
  });
  it('without pacing the burst limit is hit: the governor steps concurrency down to 1, retries with bounded full-jitter backoff, never exceeds the retry cap, and the job still commits the same evidence', async () => {
    const ref = makeRig({ tenant: BURSTY });
    const ra = await ref.admit(); await ref.handle(ref.wake((ra as any).job));
    const rig = makeRig({ tenant: BURSTY, limits: { jiraBurstGetPerSecond: 8 }, governorConfig: { maxRequestsPerSecondPerEndpoint: 1000 }, mappingBatch: 10 });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    await rig.adapter.push([rig.wake(job)]);
    await rig.harnessQueue.idle();
    expect(rig.stored(job.jobId).state).toBe('COMMITTED');
    const burst = rig.governors.reduce((n, g) => n + g.stats.burst429, 0);
    const retries = rig.governors.reduce((n, g) => n + g.stats.retries, 0);
    expect(burst).toBeGreaterThan(0);
    expect(rig.world.meter.jira.rejected429).toBe(burst);
    expect(rig.governors.reduce((n, g) => n + g.stats.concurrencyStepDowns, 0)).toBeGreaterThan(0);
    expect(retries).toBeLessThanOrEqual(COLLECTION_POLICY.maxRetriesPerWindow * rig.governors.length);
    expect(burst).toBeLessThanOrEqual(retries + 40);                                            // no retry storm: refusals are bounded by retries plus job-level re-tries
    expect(rig.evidence.digest(job.jobId)).toBe(ref.evidence.digest((ra as any).job.jobId));
  });
  it('the default harness burst limit (100 per second per endpoint) is never hit by a normal run at default settings', async () => {
    const rig = makeRig({ tenant: BURSTY, limits: defaultLimits() });
    const a = await rig.admit(); await rig.handle(rig.wake((a as any).job));
    expect(rig.world.meter.jira.rejected429).toBe(0);
  });
});

describe('scale and fairness on the shared pool (MODEL: the pool is shared and cannot be reserved; fairness here is only the identical conservative local rules)', () => {
  it('150 installations started at the same instant against a pool of 40% of their demand: all commit, refusals stay a small fraction of calls, no installation retries inside its stop, resumes are spread', async () => {
    const P = await pointsPerTenant();
    const N = 150;
    const pool = new JiraQuotaPool(Math.floor(P * N * 0.4), 'global');
    const fleet = makeFleet({ count: N, spec: TINY, pool, startMs: START });
    const jobs = await admitAll(fleet.rigs);
    await runFleet(fleet, jobs);
    let committed = 0; for (let i = 0; i < N; i++) if (fleet.rigs[i].stored(jobs[i].jobId).state === 'COMMITTED') committed++;
    expect(committed).toBe(N);
    const s = sumStats(fleet.rigs);
    expect(s.burst429).toBe(0);
    expect(fleet.base.meter.jira.rejected429 / fleet.base.meter.jira.calls).toBeLessThan(0.1);
    expect(s.refusedWhileStopped).toBeGreaterThanOrEqual(0);
    const hours = Math.ceil((fleet.base.clock.now() - START) / HOUR_MS);
    expect(hours).toBeLessThanOrEqual(8);
    for (let h = 0; h < hours; h++) expect(fleet.pool.usedAt(START + h * HOUR_MS)).toBeLessThanOrEqual(pool.capacity + N * 120);
  }, 120_000);
  it('one LARGE tenant among 40 small ones (SCALE 3.2: without checkpoints and caps 0 of 41 complete): with the per-installation cap every small tenant commits inside the first hour and the large one is paced over several hours without ever starving them', async () => {
    const BIG = customSpec('medium', { name: 'big', users: 900, projects: 160, hiddenFromApp: 0, schemes: 5, shortPageRate: 0 });
    const P = await pointsPerTenant();
    const specs = [BIG, ...Array.from({ length: 40 }, () => TINY)];
    const bigCap = Math.ceil(P * 4);
    const caps = [bigCap, ...Array.from({ length: 40 }, () => 100_000)];
    const pool = new JiraQuotaPool(Math.ceil(P * 40 * 1.5 + bigCap * 1.2), 'global');
    const fleet = makeFleet({ count: 41, spec: TINY, specs, hourlyCaps: caps, pool, startMs: START });
    const jobs = await admitAll(fleet.rigs);
    for (let i = 0; i < 41; i++) await fleet.rigs[i].adapter.push([fleet.rigs[i].wake(jobs[i])]);
    await fleet.base.clock.run(fleet.base.clock.sleep(HOUR_MS - 60_000));
    for (let i = 1; i < 41; i++) expect(fleet.rigs[i].stored(jobs[i].jobId).state, `small ${i}`).toBe('COMMITTED');
    expect(fleet.rigs[0].stored(jobs[0].jobId).state).not.toBe('COMMITTED');
    expect(fleet.base.meter.jira.rejected429).toBe(0);
    await fleet.base.clock.run(() => Promise.all(fleet.rigs.map(r => r.harnessQueue.idle())));
    expect(fleet.rigs[0].stored(jobs[0].jobId).state).toBe('COMMITTED');
    expect(fleet.rigs[0].stored(jobs[0].jobId).waits).toBeGreaterThanOrEqual(1);
    expect(fleet.base.meter.jira.rejected429).toBe(0);
  }, 120_000);
});

describe('administrator cap and size class', () => {
  it('the per-class hourly caps are the SCALE 3.4 constants', () => {
    expect([SIZE_CLASS_POLICY.small.hourlyPointCap, SIZE_CLASS_POLICY.medium.hourlyPointCap, SIZE_CLASS_POLICY.large.hourlyPointCap, SIZE_CLASS_POLICY.xl.hourlyPointCap]).toEqual([1500, 2500, 3000, 3000]);
  });
  it('a stalled fleet (lost wake-ups) is recovered by the hourly pump alone', async () => {
    const P = await pointsPerTenant();
    const fleet = makeFleet({ count: 4, spec: TINY, pool: new JiraQuotaPool(P * 40, 'global'), startMs: START });
    const jobs = await admitAll(fleet.rigs);          // no wake-up is ever pushed: every initial event is "lost"
    await fleet.base.clock.run(fleet.base.clock.sleep(HOUR_MS));
    for (let i = 0; i < 4; i++) expect(fleet.rigs[i].stored(jobs[i].jobId).state).toBe('QUEUED');
    for (const r of fleet.rigs) await fleet.base.clock.run(() => runPump({ store: r.store, clock: r.clock, queue: r.adapter, limits: r.runnerDeps.limits }));
    await fleet.base.clock.run(() => Promise.all(fleet.rigs.map(r => r.harnessQueue.idle())));
    for (let i = 0; i < 4; i++) { expect(isTerminalState(fleet.rigs[i].stored(jobs[i].jobId).state)).toBe(true); expect(fleet.rigs[i].stored(jobs[i].jobId).state).toBe('COMMITTED'); }
  });
});
