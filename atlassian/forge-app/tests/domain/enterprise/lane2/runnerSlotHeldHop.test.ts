/**
 * The runner pushes a NEW message when the single execution slot is taken (outcome DEFERRED). That push is bounded: the message carries hop + 1 and, beyond the job attempt limit,
 * the wake is handed to the scheduled pump instead (no push). Measured over 24 and 48 simulated hours with the slot held, and the scheduled job still finishes exactly once.
 */
import { describe, it, expect } from 'vitest';
import { makeRig, type Rig } from './support/rig.mts';
import { runPump } from '../../../../src/domain/enterprise/collection/runner';
import { acquireExec } from '../../../../src/domain/enterprise/collection/installationControl';
import { COLLECTION_POLICY, HOUR_MS } from '../../../../src/domain/enterprise/collection/policy';
import { isTerminalState, type JobRecord } from '../../../../src/domain/enterprise/collection/jobModel';

async function holdSlot(rig: Rig, forMs: number): Promise<void> {
  const c = await rig.store.getControl();
  const r = acquireExec(c, 'job-holdslot1', 'holder-other', rig.world.clock.now(), forMs) as any;
  expect(r.ok).toBe(true); const cas = await rig.store.casControl(c.version, r.control); expect(cas.ok).toBe(true);
}
const MAX = COLLECTION_POLICY.maxJobAttempts;

describe('slot taken: the deferral push is bounded by the job attempt limit', () => {
  it('hop at the limit is handed to the pump with no push; one below the limit pushes hop + 1', async () => {
    const rig = makeRig(); const a = await rig.admit(); const job = (a as any).job as JobRecord;
    await holdSlot(rig, 3 * HOUR_MS);
    const before = rig.harnessQueue.deliveries.length;
    const atLimit = await rig.world.clock.run(() => rig.runner.handleWake({ ...rig.wake(job), hop: MAX }));
    expect(atLimit.outcome).toBe('HANDED_TO_PUMP'); await rig.harnessQueue.idle();
    expect(rig.harnessQueue.deliveries.length, 'nothing pushed at the limit').toBe(before);
    const below = await rig.world.clock.run(() => rig.runner.handleWake({ ...rig.wake(job), hop: MAX - 1 }));
    expect(below.outcome).toBe('DEFERRED');
  });
  for (const hours of [24, 48]) it(`slot held for ${hours} h: at most ${MAX + 1} messages per hourly wake-up, day 2 no more than day 1`, async () => {
    const rig = makeRig(); const a = await rig.admit(); const job = (a as any).job as JobRecord;
    let perHour: number[] = []; let last = rig.harnessQueue.deliveries.length;
    for (let h = 0; h < hours; h++) {
      await holdSlot(rig, 2 * HOUR_MS);
      await rig.world.advance(HOUR_MS);
      await rig.adapter.push([rig.wake(rig.store.rawJob(job.jobId) as JobRecord)]);   // the hourly wake-up (the pump pushes one new message per due job)
      await rig.harnessQueue.idle();
      const n = rig.harnessQueue.deliveries.length; perHour.push(n - last); last = n;
    }
    expect(Math.max(...perHour), `messages per hourly wake-up: ${perHour.join(',')}`).toBeLessThanOrEqual(MAX + 1);
    const day1 = perHour.slice(0, 24).reduce((x, y) => x + y, 0), day2 = perHour.slice(24, 48).reduce((x, y) => x + y, 0);
    if (hours === 48) expect(day2, `day 1 ${day1}, day 2 ${day2}`).toBeLessThanOrEqual(day1);
    expect(isTerminalState(rig.store.rawJob(job.jobId)!.state), 'the job waits while the slot is held').toBe(false);
  }, 600_000);
  it('slot held for 3 h: the scheduled job still finishes, exactly once', async () => {
    const rig = makeRig(); const a = await rig.admit(); const job = (a as any).job as JobRecord;
    await holdSlot(rig, 3 * HOUR_MS - 1_000);
    for (let h = 0; h < 5; h++) {
      await rig.world.advance(HOUR_MS);
      if (h < 3) await rig.adapter.push([rig.wake(rig.store.rawJob(job.jobId) as JobRecord)]); else await rig.world.clock.run(() => runPump({ store: rig.store, clock: rig.clock, queue: rig.adapter, limits: rig.runnerDeps.limits }));
      await rig.harnessQueue.idle();
    }
    expect(rig.stored(job.jobId).state).toBe('COMMITTED'); expect(rig.evidence.counters.commits).toBe(1);
  }, 600_000);
});
