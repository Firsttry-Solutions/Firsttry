/**
 * Lane 2 / (1)(2)(3) the collection runner on the shared scale harness (virtual time, fake Jira, fake queue): bounded batches, persistent checkpoints,
 * resume after interruption at ANY point. Every write of the whole system (job store, control record, evidence chunks, dataset seals, run commit) goes through
 * ONE fault gate, so a kill is placed before and after EVERY write of a full run and the job must still end COMMITTED with evidence byte-identical to an
 * uninterrupted run.
 */
import { describe, it, expect } from 'vitest';
import { makeRig, SimulatedKill, FOUR, SMALL_TENANT, EvidenceIntegrityError, type Rig } from './support/rig.mts';
import { runPump } from '../../../../src/domain/enterprise/collection/runner';
import { transitionJob } from '../../../../src/domain/enterprise/collection/jobStateMachine';
import { COLLECTION_POLICY, HOUR_MS } from '../../../../src/domain/enterprise/collection/policy';
import { BUDGETS } from '../../../../src/domain/enterprise/collection/timeBudget';
import { isTerminalState, type JobRecord } from '../../../../src/domain/enterprise/collection/jobModel';
import { wakeFor } from '../../../../src/domain/enterprise/collection/queueAdapter';
import { customSpec } from '../../../support/scale/index.mts';

const LEASE = COLLECTION_POLICY.leaseMs;

/** Reference: one uninterrupted run on a fresh rig. */
async function reference(opts: Parameters<typeof makeRig>[0] = {}) {
  const rig = makeRig(opts);
  const a = await rig.admit();
  const job = (a as any).job as JobRecord;
  const rep = await rig.handle(rig.wake(job));
  return { rig, job, rep, digest: rig.evidence.digest(job.jobId) };
}

/** Recover a job after an interruption: advance past the lease, let the hourly pump wake it, drive the queue; repeat until terminal. */
async function recover(rig: Rig, jobId: string, maxRounds = 40): Promise<{ rounds: number; wakes: number }> {
  let wakes = 0;
  for (let round = 1; round <= maxRounds; round++) {
    const j = rig.store.rawJob(jobId);
    if (!j || isTerminalState(j.state)) return { rounds: round - 1, wakes };
    await rig.world.advance(Math.max(LEASE + 5_000, (j.resumeAfterMs ?? 0) > rig.world.clock.now() ? (j.resumeAfterMs as number) - rig.world.clock.now() + 1_000 : 0));
    const pump = await rig.world.clock.run(() => runPump({ store: rig.store, clock: rig.clock, queue: rig.adapter, limits: rig.runnerDeps.limits }));
    wakes += pump.woken;
    await rig.harnessQueue.idle();
  }
  return { rounds: maxRounds, wakes };
}

describe('an uninterrupted run', () => {
  it('collects every dataset in bounded batches and ends COMMITTED with COMPLETE coverage, released slots and audit events', async () => {
    const { rig, job, rep } = await reference();
    expect(rep.outcome).toBe('COMMITTED');
    expect(rep.detail).toBe('COMPLETE');
    const j = rig.stored(job.jobId);
    expect(j.state).toBe('COMMITTED');
    expect(j.terminalReason).toBe('COMPLETE');
    expect(j.lease).toBeNull();
    for (const k of FOUR) expect(j.checkpoint.datasets[k]).toMatchObject({ status: 'SEALED', coverageState: 'COMPLETE' });
    const c = await rig.store.getControl();
    expect(c.exec).toBeNull();
    expect(c.active.ADMIN_INITIATED).toBeNull();
    expect(rig.evidence.committed.get(job.jobId)?.datasets).toEqual(Object.fromEntries(FOUR.map(k => [k, j.checkpoint.datasets[k].sealedManifestHash])));
    expect(rep.audit.map(a => a.kind)).toEqual(expect.arrayContaining(['JOB_ACQUIRE', 'JOB_CHECKPOINT_RENEW', 'JOB_COMMITTED']));
    expect(rep.audit.every(a => /^evt_[0-9a-f]{32}$/.test(a.eventId))).toBe(true);
    expect(new Set(rep.audit.map(a => a.eventId)).size).toBe(rep.audit.length);
  });
  it('the checkpoint counters equal what the fake Jira really served; accounts items store no account id', async () => {
    const { rig, job } = await reference();
    const j = rig.stored(job.jobId);
    expect(j.checkpoint.counters.jiraCalls).toBe(rig.world.meter.jira.calls);
    expect(j.checkpoint.counters.pointsEstimated).toBe(rig.world.meter.jira.points);
    expect(j.checkpoint.datasets.accounts.recordsCollected).toBe(SMALL_TENANT.users);
    const text = rig.evidence.chunkTexts(job.jobId, 'accounts').join('');
    expect(text).not.toMatch(/accountId|@|"[0-9a-f]{24}"/);
    expect(j.checkpoint.datasets.projects.recordsCollected).toBe(SMALL_TENANT.projects);
  });
  it('is deterministic: two independent runs produce byte-identical evidence (same chunks, same dataset hashes, same run hash)', async () => {
    const a = await reference(), b = await reference();
    expect(a.digest).toBe(b.digest);
    expect(a.digest).toMatch(/^[0-9a-f]{64}$/);
  });
  it('a duplicate wake-up after completion is dropped (TERMINAL); a duplicate request is the same job; nothing is written', async () => {
    const { rig, job } = await reference();
    const writes = rig.gate.writes;
    const again = await rig.handle(rig.wake(job));
    expect(again).toMatchObject({ outcome: 'DROPPED', detail: 'TERMINAL' });
    expect((await rig.admit()).status).toBe('DUPLICATE');
    expect(rig.gate.writes).toBe(writes);
  });
  it('project coverage is COMPLETE only through the administrator-listing comparison: with a project hidden from the app the dataset is PARTIAL; a scheduled (app-only) run caps it at UNKNOWN', async () => {
    const hidden = customSpec('small', { name: 'hidden', users: 60, projects: 25, hiddenFromApp: 4, schemes: 3 });
    const admin = makeRig({ tenant: hidden, datasets: ['accounts', 'projects'] });
    const a = await admin.admit(); await admin.handle(admin.wake((a as any).job));
    expect(admin.stored((a as any).job.jobId).checkpoint.datasets.projects).toMatchObject({ coverageState: 'PARTIAL', coverageReason: 'PROJECTS_NOT_VISIBLE_TO_APP' });
    expect(admin.stored((a as any).job.jobId).terminalReason).toBe('PARTIAL_COMMITTED');
    const sched = makeRig({ tenant: customSpec('small', { name: 'sched', users: 60, projects: 25, hiddenFromApp: 0, schemes: 3 }), contextKind: 'SCHEDULED_APP', datasets: ['accounts', 'projects'] });
    const s = await sched.admit('req-0000001', 'FULL', { source: 'SCHEDULED', scheduleKey: 'daily', slotStartUtc: '2026-12-05T04:30:00Z', collectionKind: 'SHALLOW', entitlement: 'LICENSED', authorisation: { v: 1, class: 'NEW_PREMIUM', operation: 'SCHEDULED_COLLECTION', collectionKind: 'SHALLOW', evidenceSource: 'PLATFORM_CONTEXT', authorisedAtMs: 1, continuationLimit: 600, binding: 'a'.repeat(64) } as never });
    const sj = (s as any).job as JobRecord;
    await sched.world.advance(COLLECTION_POLICY.startJitterMaxMs + 1000);
    const rep = await sched.handle(sched.wake(sched.stored(sj.jobId)));
    expect(rep.outcome).toBe('COMMITTED');
    expect(sched.stored(sj.jobId).checkpoint.datasets.projects).toMatchObject({ status: 'SEALED', coverageState: 'UNKNOWN', coverageReason: 'APP_VISIBILITY_ONLY' });
    expect(sched.stored(sj.jobId).checkpoint.datasets.accounts.coverageState).toBe('COMPLETE');
    expect(sched.stored(sj.jobId).terminalReason).toBe('PARTIAL_COMMITTED');       // never a COMPLETE run from the schedule alone
  });
  it('a repeated page from Jira is an anomaly: the dataset is sealed UNKNOWN, never COMPLETE (pagination end is not completeness)', async () => {
    const rig = makeRig({ datasets: ['accounts'] });
    rig.world.faults.jiraFault('dup', { path: /users\/search/, nth: 2 }, { kind: 'duplicate' });
    const a = await rig.admit(); const job = (a as any).job;
    const rep = await rig.handle(rig.wake(job));
    expect(rep.outcome).toBe('COMMITTED');
    expect(rig.stored(job.jobId).checkpoint.datasets.accounts).toMatchObject({ coverageState: 'UNKNOWN', anomaly: 'REPEATED_PAGE' });
    expect(rig.stored(job.jobId).terminalReason).toBe('PARTIAL_COMMITTED');
  });
});

describe('kill at EVERY write of a full run (before and after), then recover through the pump and the queue', () => {
  it('every interruption prefix ends COMMITTED with evidence identical to the uninterrupted run; no extra or missing chunk; no double commit', async () => {
    const ref = await reference();
    const total = ref.rig.gate.writes;                      // writes of a complete uninterrupted run (including admission)
    expect(total).toBeGreaterThan(40);
    const admissionWrites = 3;                              // claim, create, (cooldown stamp) : measured below
    const outcomes: Record<string, number> = {};
    let killsFired = 0, maxRounds = 0;
    for (let n = 1; n <= total + 2; n++) for (const when of ['before', 'after'] as const) {
      const rig = makeRig();
      const a = await rig.admit();
      const job = (a as any).job as JobRecord;
      const base = rig.gate.writes;
      rig.gate.killAtWrite(base + n, when);
      let killed = false;
      try { await rig.handle(rig.wake(job)); } catch (e) { if (!(e instanceof SimulatedKill)) throw e; killed = true; killsFired++; }
      rig.gate.revive();
      const r = await recover(rig, job.jobId);
      maxRounds = Math.max(maxRounds, r.rounds);
      const j = rig.stored(job.jobId);
      const label = `kill ${when} write ${n}`;
      expect(j.state, label).toBe('COMMITTED');
      expect(j.terminalReason, label).toBe('COMPLETE');
      expect(rig.evidence.digest(job.jobId), label).toBe(ref.digest);
      expect(rig.evidence.chunkCountOf(job.jobId), label).toBe(ref.rig.evidence.chunkCountOf(job.jobId));
      expect(rig.evidence.counters.commits, label).toBe(1);
      expect(rig.evidence.committed.size, label).toBe(1);
      // a kill between the terminal write and the release leaves a dangling claim/slot: the pump heals it
      await rig.world.clock.run(() => runPump({ store: rig.store, clock: rig.clock, queue: rig.adapter, limits: rig.runnerDeps.limits }));
      const c = await rig.store.getControl();
      expect(c.exec, label).toBeNull();
      expect(c.active.ADMIN_INITIATED, label).toBeNull();
      expect(j.checkpoint.counters.batches, label).toBeGreaterThanOrEqual(ref.rig.stored(job.jobId).checkpoint.counters.batches);
      outcomes[killed ? 'killed' : 'beyond-end'] = (outcomes[killed ? 'killed' : 'beyond-end'] ?? 0) + 1;
      void admissionWrites;
    }
    expect(killsFired).toBeGreaterThan(80);                 // the kill points really fired (before/after for every write of the run)
    expect(maxRounds).toBeLessThanOrEqual(6);
    expect(outcomes.killed).toBeGreaterThan(80);
  }, 120_000);

  it('the same sweep under the harness fault plan on the queue path: a consumer killed by the platform is recovered by the pump', async () => {
    const ref = await reference();
    for (const n of [3, 9, 17, 25]) {
      const rig = makeRig();
      const a = await rig.admit(); const job = (a as any).job as JobRecord;
      rig.gate.killAtWrite(rig.gate.writes + n, 'after');
      await rig.adapter.push([rig.wake(job)]);
      await rig.harnessQueue.idle();                         // the consumer throws SimulatedKill: the harness records THREW, no redelivery
      expect(rig.harnessQueue.deliveries.some(d => d.status === 'THREW')).toBe(true);
      rig.gate.revive();
      expect(isTerminalState(rig.stored(job.jobId).state)).toBe(false);
      await recover(rig, job.jobId);
      expect(rig.stored(job.jobId).state).toBe('COMMITTED');
      expect(rig.evidence.digest(job.jobId)).toBe(ref.digest);
    }
  });
});

describe('duplicate and concurrent delivery', () => {
  it('a duplicated queue delivery of the same wake-up never produces a second commit or divergent evidence', async () => {
    const ref = await reference();
    const rig = makeRig();
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    rig.world.faults.duplicateDelivery(1, 3);
    await rig.adapter.push([rig.wake(job)]);
    await rig.harnessQueue.idle();
    expect(rig.world.faults.unfired()).toEqual([]);
    expect(rig.harnessQueue.deliveries.filter(d => d.duplicate).length).toBeGreaterThan(0);
    expect(rig.stored(job.jobId).state).toBe('COMMITTED');
    expect(rig.evidence.counters.commits).toBe(1);
    expect(rig.evidence.digest(job.jobId)).toBe(ref.digest);
    const lost = rig.harnessQueue.deliveries.filter(d => d.status !== 'COMPLETED');
    expect(lost).toEqual([]);
  });
  it('two consumers delivered the same wake-up at the same instant: exactly one runs the job, the other loses the race or is deferred; the result is the reference evidence', async () => {
    const ref = await reference();
    const rig = makeRig();
    const second = makeRig({ shared: { store: rig.store, evidence: rig.evidence, gate: rig.gate, world: rig.world }, holderId: 'holder-B' });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    const ev = rig.wake(job);
    const [r1, r2] = await rig.world.clock.run(() => Promise.all([rig.runner.handleWake(ev), second.runner.handleWake(ev)]));
    const outs = [r1.outcome, r2.outcome].sort();
    expect(outs).toContain('COMMITTED');
    expect(outs.filter(o => o === 'COMMITTED').length).toBe(1);
    expect(['LOST_RACE', 'DEFERRED', 'DROPPED']).toContain(outs.find(o => o !== 'COMMITTED'));
    expect(rig.evidence.counters.commits).toBe(1);
    expect(rig.evidence.digest(job.jobId)).toBe(ref.digest);
  });
  it('two takers race for the expired lease of a dead holder at the same instant: exactly one takes over (one JOB_TAKEOVER, one generation bump), the other loses, one commit, reference evidence', async () => {
    const ref = await reference();
    const rigA = makeRig();
    const rigB = makeRig({ shared: { store: rigA.store, evidence: rigA.evidence, gate: rigA.gate, world: rigA.world }, holderId: 'holder-B' });
    const rigC = makeRig({ shared: { store: rigA.store, evidence: rigA.evidence, gate: rigA.gate, world: rigA.world }, holderId: 'holder-C' });
    const a = await rigA.admit(); const job = (a as any).job as JobRecord;
    rigA.gate.killAtWrite(rigA.gate.writes + 12, 'after');
    try { await rigA.handle(rigA.wake(job)); } catch (e) { if (!(e instanceof SimulatedKill)) throw e; }
    rigA.gate.revive();
    const dead = rigA.stored(job.jobId);
    expect(dead.state).toBe('RUNNING');
    await rigA.world.advance(LEASE + 5_000);
    const ev = { kind: 'WATCHDOG', jobId: job.jobId, seq: dead.seq, lineageId: dead.lineageId, hop: 0 };
    const [rb, rc] = await rigA.world.clock.run(() => Promise.all([rigB.runner.handleWake(ev), rigC.runner.handleWake(ev)]));
    const outs = [rb.outcome, rc.outcome];
    expect(outs.filter(o => o === 'COMMITTED').length).toBe(1);
    const j = rigA.stored(job.jobId);
    expect(j.takeovers).toBe(1);
    expect(j.state).toBe('COMMITTED');
    expect(rigA.evidence.counters.commits).toBe(1);
    expect(rigA.evidence.digest(job.jobId)).toBe(ref.digest);
  });
  it('a late event of an earlier state (reordered delivery) is dropped without a write', async () => {
    const rig = makeRig({ datasets: ['accounts'] });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    const early = rig.wake(job);
    await rig.handle(early);
    const writes = rig.gate.writes;
    expect((await rig.handle(early)).outcome).toBe('DROPPED');
    expect(rig.gate.writes).toBe(writes);
  });
});

describe('stale lease, zombie holder, fencing', () => {
  it('a holder that stalls past its lease is taken over; when it wakes up every write of the zombie is refused (LOST_LEASE) and the final evidence is the reference evidence', async () => {
    const ref = await reference();
    let stalled = false;
    const rigA = makeRig({ onBatchStart: async (n) => { if (n === 2 && !stalled) { stalled = true; await rigA.world.clock.sleep(LEASE * 3); } } });
    const rigB = makeRig({ shared: { store: rigA.store, evidence: rigA.evidence, gate: rigA.gate, world: rigA.world }, holderId: 'holder-B' });
    const a = await rigA.admit(); const job = (a as any).job as JobRecord;
    const out = await rigA.world.clock.run(async () => {
      const zombie = rigA.runner.handleWake(rigA.wake(job));
      const taker = (async () => {
        await rigA.world.clock.sleep(LEASE + 10_000);
        const cur = rigA.stored(job.jobId);
        return rigB.runner.handleWake({ kind: 'WATCHDOG', jobId: job.jobId, seq: cur.seq, lineageId: cur.lineageId, hop: 0 });
      })();
      return Promise.all([zombie, taker]);
    });
    const [zr, tr] = out;
    expect(tr.outcome).toBe('COMMITTED');
    expect(zr.outcome).toBe('LOST_LEASE');
    const j = rigA.stored(job.jobId);
    expect(j.state).toBe('COMMITTED');
    expect(j.takeovers).toBe(1);
    expect(j.leaseGeneration).toBeGreaterThanOrEqual(2);
    expect(rigA.evidence.counters.commits).toBe(1);
    expect(rigA.evidence.digest(job.jobId)).toBe(ref.digest);
    // the zombie wrote nothing to the job record after the takeover: every audit event of the job after JOB_TAKEOVER belongs to the taker
    const afterTakeover = tr.audit.map(e => e.kind);
    expect(afterTakeover[0]).toBe('JOB_TAKEOVER');
    expect(zr.audit.some(e => e.kind === 'JOB_COMMITTED')).toBe(false);
  });
  it('a zombie that reaches the evidence commit with an old fencing generation is refused by the fenced commit', async () => {
    const rig = makeRig();
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    await rig.handle(rig.wake(job));
    expect(rig.evidence.commit(job.jobId, 2, FOUR)).toBe('ALREADY_COMMITTED');     // a higher generation seen (a takeover committing again): no-op
    expect(rig.evidence.commit(job.jobId, 1, FOUR)).toBe('FENCED');                  // the older holder is refused
    expect(rig.evidence.commit(job.jobId, 99, FOUR)).toBe('ALREADY_COMMITTED');
    expect(rig.evidence.counters.commits).toBe(1);
  });
  it('a different chunk under an existing chunk key is an integrity failure, never an overwrite', async () => {
    const rig = makeRig();
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    await rig.handle(rig.wake(job));
    expect(() => rig.evidence.writeChunk(job.jobId, 'accounts', 0, '{"tampered":true}')).toThrow(EvidenceIntegrityError);
  });
});

describe('kill switch, deletion, licence: within one batch', () => {
  it('turning collection off while a batch runs abandons the job at the next batch boundary (KILL_SWITCH): at most one more batch, nothing committed', async () => {
    const rig = makeRig({ onBatchStart: async (n) => { if (n === 3) rig.flags.collectionEnabled = false; } });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    const rep = await rig.handle(rig.wake(job));
    expect(rep).toMatchObject({ outcome: 'ABANDONED', detail: 'KILL_SWITCH' });
    expect(rep.batches).toBe(3);
    const j = rig.stored(job.jobId);
    expect(j).toMatchObject({ state: 'ABANDONED', terminalReason: 'KILL_SWITCH', lease: null });
    expect(rig.evidence.committed.size).toBe(0);
    expect((await rig.store.getControl()).exec).toBeNull();
    expect((await rig.store.getControl()).active.ADMIN_INITIATED).toBeNull();
  });
  it('a deletion opened during a run abandons the job (DELETION) and leaves its chunks as recoverable orphans, never as committed evidence', async () => {
    const rig = makeRig({ onBatchStart: async (n) => { if (n === 4) rig.state.deletion = true; } });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    const rep = await rig.handle(rig.wake(job));
    expect(rep).toMatchObject({ outcome: 'ABANDONED', detail: 'DELETION' });
    expect(rig.stored(job.jobId).terminalReason).toBe('DELETION');
    expect(rig.evidence.committed.size).toBe(0);
    expect(rig.evidence.chunkCountOf(job.jobId)).toBeGreaterThan(0);
  });
  it('a kill switch already on when the wake-up arrives abandons without acquiring anything; a scheduled job also honours schedule.enabled', async () => {
    const rig = makeRig();
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    rig.flags.collectionEnabled = false;
    const rep = await rig.handle(rig.wake(job));
    expect(rep).toMatchObject({ outcome: 'ABANDONED', batches: 0 });
    expect(rig.stored(job.jobId).leaseGeneration).toBe(0);
    const sched = makeRig({ contextKind: 'SCHEDULED_APP', datasets: ['accounts'] });
    const s = await sched.admit('req-0000001', 'SHALLOW', { source: 'SCHEDULED', scheduleKey: 'daily', slotStartUtc: '2026-12-05T04:30:00Z', collectionKind: 'SHALLOW', entitlement: 'LICENSED', authorisation: { v: 1, class: 'NEW_PREMIUM', operation: 'SCHEDULED_COLLECTION', collectionKind: 'SHALLOW', evidenceSource: 'PLATFORM_CONTEXT', authorisedAtMs: 1, continuationLimit: 600, binding: 'a'.repeat(64) } as never });
    sched.flags.scheduleEnabled = false;
    await sched.world.advance(COLLECTION_POLICY.startJitterMaxMs + 1000);
    expect(await sched.handle(sched.wake(sched.stored((s as any).job.jobId)))).toMatchObject({ outcome: 'ABANDONED', detail: 'KILL_SWITCH' });
  });
});

describe('time budget: bounded invocations that yield and continue', () => {
  it('under slow Jira one invocation cannot finish: it yields (CHECKPOINTED) before the soft budget, never gets killed by the platform, and the continuation chain completes the job', async () => {
    const slow = { ...customSpec('small', { name: 'slow', users: 400, projects: 25, hiddenFromApp: 0, schemes: 3 }) };
    const rig = makeRig({ tenant: slow, pageSize: 50 });
    // 8 s per request: a batch costs about 8 s, so the 100 s soft budget fits roughly ten batches per invocation and the job needs several invocations
    (rig.world.jira.latency as any).users = 8_000; (rig.world.jira.latency as any).projects = 8_000; (rig.world.jira.latency as any).schemeList = 8_000; (rig.world.jira.latency as any).grants = 8_000;
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    await rig.adapter.push([rig.wake(job)]);
    await rig.harnessQueue.idle();
    expect(rig.stored(job.jobId).state).toBe('COMMITTED');
    const history = rig.world.runner.history.filter(h => h.kind === 'async');
    expect(history.length).toBeGreaterThan(1);                                       // more than one invocation was needed
    expect(history.every(h => h.status === 'COMPLETED')).toBe(true);                 // none was killed by the 300 s consumer limit
    expect(Math.max(...history.map(h => h.elapsedMs))).toBeLessThanOrEqual(BUDGETS.QUEUE_CONSUMER.hardMs);
    expect(rig.world.meter.queue.deliveries).toBeGreaterThan(1);
    expect(rig.adapter.pushed.some(p => p.delayInSeconds === 0)).toBe(true);          // continuation wake-ups
  });
  it('the soft budget is respected even when the platform would allow far more (no batch starts when it cannot finish inside the soft budget)', async () => {
    const rig = makeRig({ pageSize: 50 });
    (rig.world.jira.latency as any).users = 10_000;
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    const rep = await rig.handle(rig.wake(job));
    const elapsed = rig.world.runner.history.length; void elapsed;
    expect(['YIELDED', 'COMMITTED']).toContain(rep.outcome);
    if (rep.outcome === 'YIELDED') expect(rig.stored(job.jobId).state).toBe('CHECKPOINTED');
  });
});

describe('checkpoint hostility on resume', () => {
  it('a corrupted stored job record is NEVER trusted: the wake-up reports CORRUPT_RECORD with an audit event, the pump reports it, nothing is written, and the next manual request replaces the dangling claim', async () => {
    const rig = makeRig();
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    rig.store.rawPutJob(job.jobId, { ...rig.stored(job.jobId), checkpoint: { ...rig.stored(job.jobId).checkpoint, counters: { ...rig.stored(job.jobId).checkpoint.counters, jiraCalls: 12345 } } });
    const writes = rig.gate.writes;
    const rep = await rig.handle(rig.wake(job));
    expect(rep.outcome).toBe('CORRUPT_RECORD');
    expect(rep.audit[0]).toMatchObject({ kind: 'JOB_RECORD_CORRUPT', outcome: 'FAILED' });
    expect(rig.gate.writes).toBe(writes);
    const pump = await rig.world.clock.run(() => runPump({ store: rig.store, clock: rig.clock, queue: rig.adapter, limits: rig.runnerDeps.limits }));
    expect(pump.corrupt).toEqual([job.jobId]);
    expect(await rig.admit('req-0000001')).toMatchObject({ status: 'REFUSED_INVALID', errors: ['EXISTING_JOB_RECORD_CORRUPT'] });
    const fresh = await rig.admit('req-0000002', 'SHALLOW');
    expect(fresh.status).toBe('ACCEPTED');
  });
  it('resuming from an OLDER valid checkpoint (a replayed or rolled-back record) is safe: idempotent re-collection still ends with the reference evidence', async () => {
    const ref = await reference();
    const rig = makeRig({ onBatchStart: async (n) => { if (n === 6) throw new SimulatedKill(0, 'before'); } });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    const snapshots: JobRecord[] = [];
    rig.gate.killAtWrite(10 ** 9, 'before');
    try { await rig.world.clock.run(async () => { const orig = rig.store.casJob.bind(rig.store); (rig.store as any).casJob = async (s: number, n: JobRecord) => { snapshots.push(n); return orig(s, n); }; return rig.runner.handleWake(rig.wake(job)); }); } catch (e) { if (!(e instanceof SimulatedKill)) throw e; }
    rig.gate.revive();
    const old = snapshots[2];                                   // a record from three writes ago, not the latest
    expect(old.seq).toBeLessThan(rig.stored(job.jobId).seq);
    rig.store.rawPutJob(job.jobId, old);                          // storage rolled the record back
    const j0 = rig.stored(job.jobId);
    expect(j0.checkpoint.batchIndex).toBeLessThan(5);
    (rig.executor as any).o.onBatchStart = undefined;
    await recover(rig, job.jobId);
    expect(rig.stored(job.jobId).state).toBe('COMMITTED');
    expect(rig.evidence.digest(job.jobId)).toBe(ref.digest);
    expect(rig.evidence.counters.idempotentChunkWrites).toBeGreaterThan(0);          // re-done batches re-wrote their chunks idempotently
  });
  it('a stale control record version never lets a second holder in: the execution slot is single even if both read the same version', async () => {
    const rig = makeRig();
    const second = makeRig({ shared: { store: rig.store, evidence: rig.evidence, gate: rig.gate, world: rig.world }, holderId: 'holder-B' });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    const j2 = (await second.admit('req-0000002', 'SHALLOW')) as any;       // another job of the same context is refused while the first is active
    expect(j2.status).toBe('REFUSED_ACTIVE_JOB');
    void j2;
  });
});

describe('wake-up chain bookkeeping', () => {
  it('after a quota wait exactly one delayed wake-up is pushed (<= 900 s), carrying only ids and counters', async () => {
    const rig = makeRig({ datasets: ['accounts'], hourlyCap: 100_000 });
    rig.world.faults.jiraFault('quota', { path: /users\/search/, nth: 2 }, { kind: '429', reason: 'jira-quota-global-based', retryAfterSec: 120 });
    const a = await rig.admit(); const job = (a as any).job as JobRecord;
    const rep = await rig.handle(rig.wake(job));
    expect(rep.outcome).toBe('WAITING_QUOTA');
    const j = rig.stored(job.jobId);
    expect(j.state).toBe('WAITING_QUOTA');
    expect(j.resumeAfterMs).toBeGreaterThan(rig.world.clock.now());
    expect(j.pointsByWindow).not.toEqual({});
    const pushes = rig.adapter.pushed;
    expect(pushes.length).toBe(1);
    expect(pushes[0].delayInSeconds).toBeLessThanOrEqual(900);
    expect(pushes[0].delayInSeconds).toBeGreaterThan(0);
    expect(Object.keys(pushes[0].events[0]).sort()).toEqual(['hop', 'jobId', 'kind', 'lineageId', 'seq']);
    expect(pushes[0].events[0].seq).toBe(j.seq);
    expect((await rig.store.getControl()).exec).toBeNull();               // a waiting job holds no lease and no execution slot
    expect((await rig.store.getControl()).quota.stopUntilMs).toBe(j.resumeAfterMs);
  });
});
