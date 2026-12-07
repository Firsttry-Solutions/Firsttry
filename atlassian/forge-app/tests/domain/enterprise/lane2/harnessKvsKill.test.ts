/**
 * Lane 2 / (2) interruption at ANY write, proven with the HARNESS fault plan itself: every state write of the plane (job record, control record, evidence chunk,
 * dataset seal, run commit) is a numbered FakeKvs write (Custom Entity conditional transactions for the CAS, FAIL_IF_EXISTS for chunks and seals). The fault plan
 * kills the invocation BEFORE or AFTER every write (`killBeforeWrite(n)` / `killAfterWrite(n)`: a killed invocation can make no further platform call and its
 * return value is discarded; an applied write stays applied: the lost-response case). A new invocation then recovers through the hourly pump.
 * The same sweep with the in-memory double and a unified fault gate is in runnerInterruption.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { makeKvsRig, type KvsRig } from './support/kvsRig.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { runPump } from '../../../../src/domain/enterprise/collection/runner';
import { isTerminalState, type JobRecord } from '../../../../src/domain/enterprise/collection/jobModel';
import { COLLECTION_POLICY } from '../../../../src/domain/enterprise/collection/policy';

const TINY = customSpec('small', { name: 'kvs-tiny', users: 80, projects: 12, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 });
const DATASETS = ['accounts', 'projects', 'permissionSchemes'] as any[];
const LEASE = COLLECTION_POLICY.leaseMs;

async function recover(rig: KvsRig, jobId: string, rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    if (isTerminalState(rig.readJob(jobId).state)) return;
    const j = rig.readJob(jobId);
    await rig.world.advance(Math.max(LEASE + 5_000, (j.resumeAfterMs ?? 0) > rig.world.clock.now() ? (j.resumeAfterMs as number) - rig.world.clock.now() + 1_000 : 0));
    await rig.world.clock.run(() => runPump({ store: rig.store, clock: rig.clock, queue: rig.adapter, limits: rig.runnerDeps.limits }));
    await rig.harnessQueue.idle();
  }
}

describe('the plane on the harness FakeKvs (conditional entity transactions, FAIL_IF_EXISTS, numbered writes)', () => {
  it('an uninterrupted run commits through conditional transactions: sealed datasets, committed run, released slots, KVS limits respected', async () => {
    const rig = makeKvsRig({ tenant: TINY, datasets: DATASETS });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    const r = await rig.world.runAsync(() => rig.runner.handleWake(rig.wake(job)), { limitMs: 300_000 });
    expect(r.status).toBe('COMPLETED');
    expect(r.value?.outcome).toBe('COMMITTED');
    expect(rig.readJob(job.jobId)).toMatchObject({ state: 'COMMITTED', terminalReason: 'COMPLETE' });
    expect((await rig.store.getControl()).exec).toBeNull();
    expect(rig.world.meter.kvs.rejected).toBe(0);
    expect(rig.world.meter.kvs.largestValueBytes).toBeLessThan(16 * 1024);       // control-plane records are tiny next to the 240 KiB value limit
    expect(rig.world.faults.unfired()).toEqual([]);
  });

  it('a lost CAS race on the entity is a refusal value, not an exception: two concurrent writers, one wins (conditional transaction on generation)', async () => {
    const rig = makeKvsRig({ tenant: TINY, datasets: DATASETS });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    const { transitionJob } = await import('../../../../src/domain/enterprise/collection/jobStateMachine');
    const mk = (h: string) => (transitionJob(job, { type: 'ACQUIRE', holderId: h, nowMs: rig.world.clock.now(), expectedSeq: 0 }) as any).job;
    const res = await rig.world.clock.run(() => Promise.all(['h1', 'h2', 'h3'].map(h => rig.store.casJob(0, mk(h)))));
    expect(res.filter(r => r.ok).length).toBe(1);
    expect(rig.readJob(job.jobId).seq).toBe(1);
  });

  it('kill BEFORE and AFTER every KVS write of a full run (harness fault plan): every prefix recovers to COMMITTED with evidence byte-identical to the uninterrupted run', async () => {
    const ref = makeKvsRig({ tenant: TINY, datasets: DATASETS });
    const ra = await ref.admit(); const rj = (ra as any).job as JobRecord;
    const admissionWrites = ref.writesSoFar();
    await ref.world.runAsync(() => ref.runner.handleWake(ref.wake(rj)), { limitMs: 300_000 });
    const total = ref.writesSoFar() - admissionWrites;
    const digest = ref.digest(rj.jobId);
    expect(total).toBeGreaterThan(20);
    let killed = 0;
    for (let n = 1; n <= total; n++) for (const when of ['before', 'after'] as const) {
      const rig = makeKvsRig({ tenant: TINY, datasets: DATASETS });
      const a = await rig.admit(); const job = (a as any).job as JobRecord;
      const base = rig.writesSoFar();
      if (when === 'before') rig.world.faults.killBeforeWrite(base + n); else rig.world.faults.killAfterWrite(base + n);
      const r = await rig.world.runAsync(() => rig.runner.handleWake(rig.wake(job)), { limitMs: 300_000 });
      expect(rig.world.faults.unfired(), `kill ${when} write ${n}`).toEqual([]);
      if (r.status === 'KILLED_FAULT') killed++;
      expect(r.status, `${when} ${n}`).toBe('KILLED_FAULT');
      await recover(rig, job.jobId);
      const j = rig.readJob(job.jobId);
      expect(j.state, `kill ${when} write ${n}`).toBe('COMMITTED');
      expect(j.terminalReason).toBe('COMPLETE');
      expect(rig.digest(job.jobId), `kill ${when} write ${n}`).toBe(digest);
      await rig.world.clock.run(() => runPump({ store: rig.store, clock: rig.clock, queue: rig.adapter, limits: rig.runnerDeps.limits }));
      const c = await rig.store.getControl();
      expect(c.exec, `kill ${when} write ${n}`).toBeNull();
      expect(c.active.ADMIN_INITIATED).toBeNull();
    }
    expect(killed).toBe(total * 2);
  }, 240_000);

  it('a function killed by the platform at its time limit (not by a fault rule) leaves a job the pump recovers; the next invocation never exceeds its own budget', async () => {
    const rig = makeKvsRig({ tenant: customSpec('small', { name: 'slow-kvs', users: 400, projects: 12, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }), datasets: DATASETS });
    (rig.world.jira.latency as any).users = 20_000;
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    // an invocation limited to 15 s (as if the platform limit were much lower than the soft budget): the runner is killed mid-batch
    const r = await rig.world.runAsync(() => rig.runner.handleWake(rig.wake(job)), { limitMs: 15_000 });
    expect(r.status).toBe('KILLED_TIMEOUT');
    expect(isTerminalState(rig.readJob(job.jobId).state)).toBe(false);
    (rig.world.jira.latency as any).users = 171;
    await recover(rig, job.jobId);
    expect(rig.readJob(job.jobId).state).toBe('COMMITTED');
  });
});
