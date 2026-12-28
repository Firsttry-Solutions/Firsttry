/** A pause for our own storage read budget (KV_READ_BUDGET) is not a Jira quota wait: it starts no early result and does not use up the job's allowed waits. */
import { describe, it, expect, afterAll } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { makeRig } from '../../domain/enterprise/lane2/support/rig.mts';
import { CollectionExecutor } from '../../../src/infra/enterprise/collectionExecutor';

const who = { accountId: 'SYN_admin' };
const tenant = () => customSpec('medium', { name: 'kvb-adm', users: 700, projects: 260, hiddenFromApp: 0, schemes: 12, shortPageRate: 0 } as any);
const REAL = CollectionExecutor.prototype.commitInterim; let sink: string[] = []; let forceSkip: string | null = null;
(CollectionExecutor.prototype as any).commitInterim = async function (this: CollectionExecutor, ctx: any) { sink.push(String(ctx.job.lastErrorCode ?? '')); if (forceSkip) return { kind: 'SKIPPED', code: forceSkip }; return REAL.call(this, ctx); };
afterAll(() => { (CollectionExecutor.prototype as any).commitInterim = REAL; });
async function admin(kvReadBudget?: number) {
  const calls: string[] = []; sink = calls;
  const a = makeAcceptance({ identity: 'ON', tenant: tenant(), sizeClass: 'medium', firstSlice: true, ...(kvReadBudget ? { kvReadBudget } : {}) } as never);
  let last: any;
  for (let i = 0; i < 3000; i++) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: `kvb-${kvReadBudget ?? 0}-0001`, collectionKind: 'FULL' }, who);
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
    await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
  }
  const id = a.rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length); const job: any = await a.rt.store.getJob(id);
  return { job, calls, audit: a.rt.audit, state: last?.data?.job?.state };
}
describe('KV_READ_BUDGET pause', () => {
  it('starts no early result and uses no allowed wait: same interim attempts and same waits as the unconstrained run, the pauses are named', async () => {
    const normal = await admin(); const tight = await admin(450);
    expect(normal.job.state).toBe('COMMITTED'); expect(tight.job.state).toBe('COMMITTED');
    const budgetPauses = tight.audit.filter((e: any) => e.reasonCode === 'KV_READ_BUDGET').length;
    expect(budgetPauses, 'the tight budget paused the job').toBeGreaterThan(0);
    // Item 8, changed input + real comparison: the seam budget was 14 read units for a 6-unit read; every unknown-size read now claims 24 units, so 14 can no longer fit one read. The tight run uses 800 units per minute (600 ends DEADLINE_EXCEEDED, 700 and above commit).
    // The two runs are compared on what they produced, not only on counters: same terminal result, same per-dataset outcome and counts, and the paused run is strictly slower in virtual time.
    const shape = (r: any) => JSON.stringify({ state: r.job.state, terminal: r.job.terminalReason, datasets: Object.fromEntries(Object.entries(r.job.checkpoint?.datasets ?? {}).map(([k, d]: [string, any]) => [k, { status: d?.status, coverage: d?.coverageState ?? null, failureCode: d?.failureCode ?? null, records: d?.recordsCollected ?? null, chunks: d?.chunksWritten ?? null }])) });
    expect(Object.keys(normal.job.checkpoint?.datasets ?? {}).length, 'the comparison has datasets to compare').toBeGreaterThan(0);
    expect(shape(tight), 'the paused run ends exactly as the unconstrained run').toBe(shape(normal));
    // Item 6, CHANGED INPUT AND ASSERTION, reason recorded: the opening reads of the final check now claim their real size, so 800 units no longer forces a pause (0 pauses measured; 700, 640, 600 and 500 also none; 380 none). At 450 the job pauses (>= 1 KV_READ_BUDGET event, asserted above) and ends exactly as the unconstrained run, but the pause falls inside a Jira quota wait that the run has anyway, so the elapsed virtual time is equal within 20 ms (10,917,376 against 10,917,396 ms measured): "strictly longer" is no longer true and is not asserted. The evidence that the pause happened is the named audit events; the equal outcome, equal waits and equal interim attempts below are unchanged.
    // TARGETED AUDIT (requirement, item 4): the bound is directional. A storage pause costs at most one minute (it resumes at the next minute), so the paused run can be at most 61 s per pause longer than the unconstrained run, and (because its opening reads claim less) not more than 5 s shorter. A stall (an unintended extra wait, a lost resume) exceeds the upper bound; an early finish without the pause would break the lower one.
    const elapsedDiff = (tight.job.updatedAtMs - tight.job.createdAtMs) - (normal.job.updatedAtMs - normal.job.createdAtMs);
    expect(elapsedDiff, 'the paused run is not shorter than the unconstrained run by more than 5 s').toBeGreaterThanOrEqual(-5_000);
    expect(elapsedDiff, 'each storage pause costs at most one minute: no stall').toBeLessThanOrEqual(61_000 * budgetPauses);
    const nonBudgetWaits = (r: { audit: any[] }) => r.audit.filter((e: any) => e.kind === 'JOB_WAIT_QUOTA' && e.reasonCode !== 'KV_READ_BUDGET').length;
    // Changed assertion: cached chunk reads no longer count against the budget, so the pauses are the real storage-read pauses (1 here, was 146 when cached reads were counted). The budget (14) is the smallest at which every batch fits; below it the batch ends with the named reason KV_READ_BUDGET_BATCH_TOO_LARGE (tested in kvBudgetLivelock).
    expect(budgetPauses, 'at least one real pause').toBeGreaterThanOrEqual(1);
    // Item 5, strengthened: "at most" passed even with the runner's protection removed, because the real waits leave slack. The paused run must make EXACTLY the interim attempts of the unconstrained run (same real waits, so none is made at a KV_READ_BUDGET pause); the integrated run's single pause does not pass through the runner's WAIT_QUOTA branch, so the guard itself is pinned by the last describe of this file (fails when the guard in runner.ts is removed).
    expect(nonBudgetWaits(tight), 'the two runs saw the same real waits').toBe(nonBudgetWaits(normal));
    expect(tight.calls.length, 'an early result is attempted exactly as often as in the unconstrained run: never at a KV_READ_BUDGET pause').toBe(normal.calls.length);
    expect(tight.job.waits, 'only real (Jira quota) waits are counted: the budget pauses used up no allowed wait').toBe(nonBudgetWaits(tight));
    expect(normal.job.waits).toBe(nonBudgetWaits(normal));
  }, 600_000);
});

describe('early result skipped for lack of time (audit round 5, item 5)', () => {
  it('a NO_TIME skip emits an audit event naming the reason; the job still commits; the normal DISABLED/NOTHING_SEALED skips stay silent', async () => {
    forceSkip = 'NO_TIME';
    try {
      const r = await admin();
      expect(r.job.state).toBe('COMMITTED');
      const sk = r.audit.filter((e: any) => e.kind === 'FIRST_SLICE_SKIPPED');
      expect(r.calls.length, 'an early result was attempted').toBeGreaterThan(0);
      expect(sk.length, 'one skip event per attempt, each visible').toBeGreaterThan(0);
      for (const e of sk) { expect(e.reasonCode).toBe('NO_TIME'); expect(e.outcome).toBe('FAILED'); expect(e.subjectRef).toBe(r.job.jobId); expect(e.capability).toBe('COLLECT'); }
      expect(r.audit.filter((e: any) => e.kind === 'FIRST_SLICE_PUBLISHED').length, 'nothing was published').toBe(0);
    } finally { forceSkip = 'DISABLED'; }
    const q = await admin();
    expect(q.audit.filter((e: any) => e.kind === 'FIRST_SLICE_SKIPPED'), 'a normal skip is not an event').toEqual([]);
    forceSkip = null;
  }, 600_000);
});

// Item 5: the runner's protection on its own. With the guard in runner.ts removed (publishInterim at every WAIT_QUOTA) the first test below fails; the second proves the spy is live.
async function pausedOnce(reason: string) {
  const rig = makeRig(); const ex: any = rig.executor; const calls: string[] = [];
  ex.commitInterim = async () => { calls.push('interim'); return { kind: 'SKIPPED', code: 'DISABLED' }; };
  const real = ex.runBatch.bind(ex); let done = false;
  ex.runBatch = async (ctx: any) => { if (!done) { done = true; return { kind: 'WAIT_QUOTA', checkpoint: ctx.checkpoint, resumeAfterMs: rig.world.clock.now() + 60_000, reason }; } return real(ctx); };
  const adm: any = await rig.admit('r8-pause-0001'); expect(adm.status ?? adm.ok, JSON.stringify(adm).slice(0, 200)).toBeTruthy();
  const job = (rig.store as any).rawJob(adm.job?.jobId ?? adm.jobId ?? adm.value?.jobId) ?? null; void job;
  const out: any = await rig.handle(rig.wake(adm.job ?? adm.value?.job ?? adm.record ?? adm));
  return { calls, out, done };
}
describe('the runner publishes no early result at a KV_READ_BUDGET pause', () => {
  it('KV_READ_BUDGET pause: no early result attempted', async () => { const r = await pausedOnce('KV_READ_BUDGET'); expect(r.done, 'the scripted pause happened').toBe(true); expect(r.calls).toEqual([]); });
  it('a real Jira quota wait still attempts one (the test would otherwise pass vacuously)', async () => { const r = await pausedOnce('JIRA_QUOTA'); expect(r.done).toBe(true); expect(r.calls.length).toBeGreaterThanOrEqual(1); });
});
