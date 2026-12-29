/**
 * Lane 2 / (1) collection job state machine: pure transition function, fencing token + seq, idempotency keys, explicit terminal states,
 * duplicate-command protection, stale-lease takeover, clock regression, escalation, completeness honesty, audit events.
 */
import { describe, it, expect } from 'vitest';
import { JOB_STATES, TERMINAL_JOB_STATES } from '../../../../src/domain/enterprise/sharedContracts';
import { createJobRecord, deriveJobId, planHashOf, validateJobRecord, isTerminalState } from '../../../../src/domain/enterprise/collection/jobModel';
import { initialCheckpoint, buildCheckpoint, type Checkpoint } from '../../../../src/domain/enterprise/collection/checkpoint';
import { transitionJob, deriveRunCompleteness, commandIdOf, type JobCommand } from '../../../../src/domain/enterprise/collection/jobStateMachine';
import { COLLECTION_POLICY, HOUR_MS } from '../../../../src/domain/enterprise/collection/policy';
import { T0, SLOT, MANUAL_ID, newJob, apply, acquire, advance } from './support/fixtures.mts';

const LEASE = COLLECTION_POLICY.leaseMs;

describe('job record and idempotency keys', () => {
  it('declares the nine shared states and PARTIAL as terminal for collection', () => {
    expect([...JOB_STATES]).toEqual(['QUEUED', 'RUNNING', 'CHECKPOINTED', 'WAITING_QUOTA', 'RETRYING', 'PARTIAL', 'FAILED', 'COMMITTED', 'ABANDONED']);
    expect([...TERMINAL_JOB_STATES].sort()).toEqual(['ABANDONED', 'COMMITTED', 'FAILED', 'PARTIAL']);
    expect(isTerminalState('RUNNING')).toBe(false);
  });
  it('derives the job id from (tenant slot, trigger, dataset plan): same inputs, same id; any change, another id', () => {
    const a = newJob(), b = newJob();
    expect(a.jobId).toBe(b.jobId);
    expect(a.jobId).toMatch(/^[0-9a-f]{64}$/);
    expect(newJob({ trigger: { kind: 'MANUAL', clientRequestId: 'req-0000002' } }).jobId).not.toBe(a.jobId);
    expect(newJob({ datasets: ['accounts', 'projects'] }).jobId).not.toBe(a.jobId);
    expect(newJob({ trigger: { kind: 'SCHEDULED', scheduleKey: 'daily', slotStartUtc: '2026-12-06T04:30:00Z' } }).jobId).toBe(newJob({ trigger: { kind: 'SCHEDULED', scheduleKey: 'daily', slotStartUtc: '2026-12-06T04:30:00Z' } }).jobId);
    expect(newJob({ trigger: { kind: 'SCHEDULED', scheduleKey: 'daily', slotStartUtc: '2026-12-06T04:30:00Z' } }).jobId).not.toBe(newJob({ trigger: { kind: 'SCHEDULED', scheduleKey: 'daily', slotStartUtc: '2026-12-07T04:30:00Z' } }).jobId);
  });
  it('plan hash does not depend on dataset order, and the context kind follows the trigger (scheduled = SCHEDULED_APP, manual = ADMIN_INITIATED)', () => {
    expect(planHashOf({ contextKind: 'ADMIN_INITIATED', collectionKind: 'FULL', datasets: ['projects', 'accounts'], notAttempted: [] })).toBe(planHashOf({ contextKind: 'ADMIN_INITIATED', collectionKind: 'FULL', datasets: ['accounts', 'projects'], notAttempted: [] }));
    expect(newJob().contextKind).toBe('ADMIN_INITIATED');
    expect(newJob({ trigger: { kind: 'SCHEDULED', scheduleKey: 'daily', slotStartUtc: '2026-12-06T04:30:00Z' } }).contextKind).toBe('SCHEDULED_APP');
  });
  it('QUEUED at seq 0 with a deadline by context (manual 24 h, scheduled 72 h) and no lease', () => {
    const m = newJob({ collectionKind: 'SHALLOW' }), f = newJob(), s = newJob({ trigger: { kind: 'SCHEDULED', scheduleKey: 'daily', slotStartUtc: '2026-12-06T04:30:00Z' } });
    expect([m.state, m.seq, m.lease, m.leaseGeneration]).toEqual(['QUEUED', 0, null, 0]);
    expect(m.deadlineAtMs - m.createdAtMs).toBe(24 * HOUR_MS);
    expect(f.deadlineAtMs - f.createdAtMs).toBe(COLLECTION_POLICY.fullNoProgressMs); // admin FULL collection: NO fixed total age; the deadline is 24 h after the last progress and moves forward with it (see the rolling-deadline tests)
    expect(s.deadlineAtMs - s.createdAtMs).toBe(72 * HOUR_MS);
  });
  it('refuses malformed, tampered and inconsistent records (never echoes the value)', () => {
    const j = newJob();
    expect(validateJobRecord(null).ok).toBe(false);
    expect(validateJobRecord({ ...j, extra: 1 }).ok).toBe(false);
    expect(validateJobRecord({ ...j, state: 'RUNNING' }).errors).toContain('RUNNING_WITHOUT_LEASE');
    expect(validateJobRecord({ ...j, jobId: 'f'.repeat(64) }).errors).toContain('JOB_ID_NOT_DERIVED');
    expect(validateJobRecord({ ...j, contextKind: 'SCHEDULED_APP' }).errors).toContain('CONTEXT_TRIGGER_MISMATCH');
    expect(validateJobRecord({ ...j, state: 'COMMITTED' }).errors).toContain('TERMINAL_WITHOUT_REASON');
    expect(validateJobRecord({ ...j, plan: { ...j.plan, planHash: '0'.repeat(64) } }).ok).toBe(false);
    expect(JSON.stringify(validateJobRecord({ ...j, tenantSlot: 'x y z' }).errors)).not.toContain('x y z');
    expect(() => deriveJobId({ tenantSlot: 'bad slot', trigger: { kind: 'MANUAL', clientRequestId: MANUAL_ID }, planHash: 'a'.repeat(64) })).toThrow('JOB_ID_INPUT_INVALID');
  });
  it('refuses a plan that is empty or a checkpoint for another job', () => {
    expect(createJobRecord({ tenantSlot: SLOT, trigger: { kind: 'MANUAL', clientRequestId: MANUAL_ID }, collectionKind: 'FULL', nowMs: T0, plan: { datasets: [], notAttempted: [] }, checkpoint: () => { throw new Error('unused'); } }).errors).toContain('PLAN_EMPTY');
    const other = newJob({ datasets: ['accounts'] });
    const bad = createJobRecord({ tenantSlot: SLOT, trigger: { kind: 'MANUAL', clientRequestId: MANUAL_ID }, collectionKind: 'FULL', nowMs: T0, plan: { datasets: ['accounts', 'projects', 'permissionSchemes'], notAttempted: [] }, checkpoint: () => ({ ok: true, value: other.checkpoint }) });
    expect(bad.ok).toBe(false);
  });
});

describe('lifecycle: acquire, checkpoint, wait, retry, commit', () => {
  it('QUEUED -> RUNNING (fencing generation 1) -> CHECKPOINTED -> RUNNING (generation 2) -> COMMITTED', () => {
    const q = newJob();
    const { job: r1, holder } = acquire(q, T0 + 1000);
    expect(r1.state).toBe('RUNNING');
    expect(holder.generation).toBe(1);
    expect(r1.lease?.expiresAtMs).toBe(T0 + 1000 + LEASE);
    expect(r1.seq).toBe(1);
    let cp = r1.checkpoint;
    const names = ['accounts', 'projects', 'permissionSchemes'] as const;
    let job = r1;
    for (const k of names) { cp = advance(cp, k, 10, { seal: { state: 'COMPLETE' } }); job = apply(job, { type: 'CHECKPOINT', holder, checkpoint: cp, continue: true, nowMs: T0 + 2000, expectedSeq: job.seq }); }
    expect(job.state).toBe('RUNNING');
    expect(job.leaseGeneration).toBe(1);
    const done = apply(job, { type: 'COMMIT', holder, completeness: 'COMPLETE', nowMs: T0 + 3000, expectedSeq: job.seq });
    expect(done.state).toBe('COMMITTED');
    expect(done.terminalReason).toBe('COMPLETE');
    expect(done.lease).toBeNull();
    expect(done.seq).toBe(job.seq + 1);
  });
  it('CHECKPOINT without continue releases the lease (CHECKPOINTED); the next ACQUIRE gets a higher generation', () => {
    const { job, holder } = acquire(newJob(), T0 + 1000);
    const cp = advance(job.checkpoint, 'accounts', 10);
    const c = apply(job, { type: 'CHECKPOINT', holder, checkpoint: cp, continue: false, nowMs: T0 + 2000, expectedSeq: job.seq });
    expect([c.state, c.lease]).toEqual(['CHECKPOINTED', null]);
    const again = acquire(c, T0 + 3000, 'holder-2');
    expect(again.holder.generation).toBe(2);
    expect(again.job.takeovers).toBe(0);
  });
  it('a yield (the very same checkpoint again) is neither a progression nor a regression', () => {
    const { job, holder } = acquire(newJob(), T0 + 1000);
    const c = apply(job, { type: 'CHECKPOINT', holder, checkpoint: job.checkpoint, continue: false, nowMs: T0 + 2000, expectedSeq: job.seq });
    expect(c.state).toBe('CHECKPOINTED');
    expect(c.lastProgressAtMs).toBe(job.lastProgressAtMs);
  });
  it('WAIT_QUOTA parks the job with resumeAfter; ACQUIRE before it is NOT_DUE; at or after it succeeds', () => {
    const { job, holder } = acquire(newJob(), T0 + 1000);
    const resume = T0 + HOUR_MS;
    const w = apply(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: resume, reasonCode: 'GLOBAL_QUOTA', nowMs: T0 + 2000, expectedSeq: job.seq });
    expect([w.state, w.resumeAfterMs, w.waits, w.lease]).toEqual(['WAITING_QUOTA', resume, 1, null]);
    expect(transitionJob(w, { type: 'ACQUIRE', holderId: 'h2', nowMs: resume - 1, expectedSeq: w.seq })).toMatchObject({ status: 'REFUSED', code: 'NOT_DUE' });
    const r = transitionJob(w, { type: 'ACQUIRE', holderId: 'h2', nowMs: resume, expectedSeq: w.seq });
    expect(r.status).toBe('APPLIED');
  });
  it('RETRY counts an attempt; the attempt budget ends in PARTIAL when something is sealed, FAILED when nothing is', () => {
    let { job, holder } = acquire(newJob(), T0 + 1000);
    const sealedFirst = advance(job.checkpoint, 'accounts', 10, { seal: { state: 'COMPLETE' } });
    job = apply(job, { type: 'CHECKPOINT', holder, checkpoint: sealedFirst, continue: true, nowMs: T0 + 1500, expectedSeq: job.seq });
    for (let i = 0; i < COLLECTION_POLICY.maxJobAttempts; i++) {
      job = apply(job, { type: 'RETRY', holder, resumeAfterMs: T0 + 2000 + i * 1000, errorCode: 'SERVICE_UNAVAILABLE', nowMs: T0 + 1600 + i * 1000, expectedSeq: job.seq });
      expect(job.state).toBe('RETRYING');
      expect(job.attempts).toBe(i + 1);
      const a = acquire(job, T0 + 2100 + i * 1000, `h${i}`);
      job = a.job; holder = a.holder;
    }
    const last = apply(job, { type: 'RETRY', holder, resumeAfterMs: T0 + 99_000, errorCode: 'SERVICE_UNAVAILABLE', nowMs: T0 + 60_000, expectedSeq: job.seq });
    expect(last.state).toBe('PARTIAL');
    expect(last.terminalReason).toBe('ATTEMPTS_EXHAUSTED');

    let n = acquire(newJob(), T0 + 1000), j = n.job;
    for (let i = 0; i < COLLECTION_POLICY.maxJobAttempts; i++) { j = apply(j, { type: 'RETRY', holder: n.holder, resumeAfterMs: j.updatedAtMs + 1000, errorCode: 'NETWORK_ERROR', nowMs: j.updatedAtMs + 1, expectedSeq: j.seq }); const a = acquire(j, j.updatedAtMs + 1500, `h${i}`); j = a.job; n = a; }
    const dead = apply(j, { type: 'RETRY', holder: n.holder, resumeAfterMs: j.updatedAtMs + 1000, errorCode: 'NETWORK_ERROR', nowMs: j.updatedAtMs + 1, expectedSeq: j.seq });
    expect(dead.state).toBe('FAILED');
  });
  it('a quota wait that cannot resume before the deadline ends the job immediately (PARTIAL or FAILED), never parks it past its life', () => {
    const { job, holder } = acquire(newJob(), T0 + 1000);
    const w = apply(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: job.deadlineAtMs + 1, reasonCode: 'GLOBAL_QUOTA', nowMs: T0 + 2000, expectedSeq: job.seq });
    expect(w.state).toBe('FAILED');
    expect(w.terminalReason).toBe('DEADLINE_EXCEEDED');
  });
  it('too many waits end the job (max waits)', () => {
    let { job, holder } = acquire(newJob({ collectionKind: 'SHALLOW' }), T0);
    for (let i = 0; i < COLLECTION_POLICY.maxWaits; i++) {
      job = apply(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: T0 + 1000 * (i + 2), reasonCode: 'GLOBAL_QUOTA', nowMs: T0 + 1000 * (i + 1), expectedSeq: job.seq });
      const a = acquire(job, T0 + 1000 * (i + 2) + 1, `h${i}`); job = a.job; holder = a.holder;
    }
    const end = apply(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: job.updatedAtMs + 1000, reasonCode: 'GLOBAL_QUOTA', nowMs: job.updatedAtMs + 1, expectedSeq: job.seq });
    expect(['PARTIAL', 'FAILED']).toContain(end.state);
    expect(end.terminalReason).toBe('MAX_WAITS_EXCEEDED');
  });
  it('points are recorded per UTC hour and bounded to six windows', () => {
    let job = newJob(); let cp = job.checkpoint;
    for (let h = 0; h < 8; h++) {
      const a = acquire(job, T0 + h * HOUR_MS + 1000, `h${h}`);
      cp = advance(cp, 'accounts', 1);
      job = apply(a.job, { type: 'CHECKPOINT', holder: a.holder, checkpoint: cp, continue: false, points: 100 + h, nowMs: T0 + h * HOUR_MS + 2000, expectedSeq: a.job.seq });
    }
    expect(Object.keys(job.pointsByWindow).length).toBe(6);
    expect(Math.max(...Object.values(job.pointsByWindow))).toBe(107);
    expect(Object.keys(job.pointsByWindow).sort()[0]).toBe('2026-12-05T12');
  });
});

describe('fencing, takeover and stale writers', () => {
  it('a live lease cannot be acquired by another holder', () => {
    const { job } = acquire(newJob(), T0 + 1000);
    expect(transitionJob(job, { type: 'ACQUIRE', holderId: 'other', nowMs: T0 + 1000 + LEASE, expectedSeq: job.seq })).toMatchObject({ status: 'REFUSED', code: 'LEASE_HELD' });
  });
  it('an expired lease is taken over with a HIGHER generation, an attempt is charged, and the old holder is FENCED_OUT on every command', () => {
    const { job: j1, holder: old } = acquire(newJob(), T0 + 1000, 'zombie');
    const t = acquire(j1, T0 + 1001 + LEASE, 'taker');
    expect(t.holder.generation).toBe(2);
    expect(t.job.takeovers).toBe(1);
    expect(t.job.attempts).toBe(1);
    expect(t.job.lastErrorCode).toBe('LEASE_TAKEN_OVER');
    const cp = advance(t.job.checkpoint, 'accounts', 5);
    const cmds: JobCommand[] = [
      { type: 'CHECKPOINT', holder: old, checkpoint: cp, continue: true, nowMs: T0 + 2 + LEASE, expectedSeq: t.job.seq },
      { type: 'WAIT_QUOTA', holder: old, resumeAfterMs: T0 + HOUR_MS, reasonCode: 'GLOBAL_QUOTA', nowMs: T0 + 2 + LEASE, expectedSeq: t.job.seq },
      { type: 'RETRY', holder: old, resumeAfterMs: T0 + HOUR_MS, errorCode: 'X', nowMs: T0 + 2 + LEASE, expectedSeq: t.job.seq },
      { type: 'FAIL', holder: old, errorCode: 'X', nowMs: T0 + 2 + LEASE, expectedSeq: t.job.seq },
      { type: 'COMMIT', holder: old, completeness: 'PARTIAL', nowMs: T0 + 2 + LEASE, expectedSeq: t.job.seq },
    ];
    for (const c of cmds) expect(transitionJob(t.job, c)).toMatchObject({ status: 'REFUSED', code: 'FENCED_OUT' });
  });
  it('a holder whose own lease expired (not yet taken over) must stop: LEASE_EXPIRED', () => {
    const { job, holder } = acquire(newJob(), T0 + 1000);
    expect(transitionJob(job, { type: 'CHECKPOINT', holder, checkpoint: advance(job.checkpoint, 'accounts', 1), continue: true, nowMs: T0 + 1001 + LEASE, expectedSeq: job.seq })).toMatchObject({ status: 'REFUSED', code: 'LEASE_EXPIRED' });
  });
  it('a holder with a forged or malformed fencing token is refused', () => {
    const { job, holder } = acquire(newJob(), T0 + 1000);
    const cp = advance(job.checkpoint, 'accounts', 1);
    for (const h of [{ holderId: holder.holderId, generation: 99 }, { holderId: 'someone-else', generation: holder.generation }, { holderId: '', generation: 1 }, { holderId: 'h', generation: 0 }, { holderId: 'h', generation: 1.5 }, null, undefined]) {
      const r = transitionJob(job, { type: 'CHECKPOINT', holder: h as any, checkpoint: cp, continue: true, nowMs: T0 + 2000, expectedSeq: job.seq });
      expect(r.status).toBe('REFUSED');
    }
  });
  it('a poison batch that always kills its invocation exhausts the attempt budget through takeovers instead of looping forever', () => {
    let job = newJob(); let now = T0;
    let last: ReturnType<typeof transitionJob> | null = null;
    for (let i = 0; i < COLLECTION_POLICY.maxJobAttempts + 3; i++) {
      now += LEASE + 10;
      last = transitionJob(job, { type: 'ACQUIRE', holderId: `h${i}`, nowMs: now, expectedSeq: job.seq });
      if (last.status !== 'APPLIED') break;
      job = last.job;
      if (isTerminalState(job.state)) break;
    }
    expect(job.state).toBe('FAILED');
    expect(job.terminalReason).toBe('ATTEMPTS_EXHAUSTED');
    expect(job.takeovers).toBeGreaterThanOrEqual(COLLECTION_POLICY.maxJobAttempts);
  });
});

describe('duplicate commands, stale writers and terminal states', () => {
  it('replaying an applied command is a REPLAY with no change; a different command with the same seq is STALE_SEQ', () => {
    const q = newJob();
    const cmd: JobCommand = { type: 'ACQUIRE', holderId: 'h1', nowMs: T0 + 1, expectedSeq: q.seq };
    const first = transitionJob(q, cmd);
    expect(first.status).toBe('APPLIED');
    const running = (first as any).job;
    const replay = transitionJob(running, cmd);
    expect(replay.status).toBe('REPLAY');
    expect((replay as any).job).toEqual(running);
    expect(transitionJob(running, { type: 'ACQUIRE', holderId: 'h2', nowMs: T0 + 1, expectedSeq: q.seq })).toMatchObject({ status: 'REFUSED', code: 'STALE_SEQ' });
  });
  it('the command id is deterministic and does not depend on the time', () => {
    const j = newJob();
    expect(commandIdOf(j, { type: 'ACQUIRE', holderId: 'h', nowMs: 1, expectedSeq: 0 })).toBe(commandIdOf(j, { type: 'ACQUIRE', holderId: 'h', nowMs: 999, expectedSeq: 0 }));
    expect(commandIdOf(j, { type: 'ACQUIRE', holderId: 'h', nowMs: 1, expectedSeq: 0 })).not.toBe(commandIdOf(j, { type: 'ACQUIRE', holderId: 'g', nowMs: 1, expectedSeq: 0 }));
  });
  it('the replay ring is bounded; a command older than the ring is refused as STALE_SEQ (still safe)', () => {
    let { job, holder } = acquire(newJob(), T0);
    const firstCmd: JobCommand = { type: 'ACQUIRE', holderId: 'h1', nowMs: T0, expectedSeq: 0 };
    let cp = job.checkpoint;
    for (let i = 0; i < COLLECTION_POLICY.appliedCommandRing + 4; i++) { cp = advance(cp, 'accounts', 1); job = apply(job, { type: 'CHECKPOINT', holder, checkpoint: cp, continue: true, nowMs: T0 + 10 + i, expectedSeq: job.seq }); }
    expect(job.appliedCommands.length).toBe(COLLECTION_POLICY.appliedCommandRing);
    expect(transitionJob(job, firstCmd)).toMatchObject({ status: 'REFUSED', code: 'STALE_SEQ' });
  });
  it('terminal states never change, whatever arrives late (COMMITTED, FAILED, ABANDONED, PARTIAL)', () => {
    const { job, holder } = acquire(newJob(), T0 + 1);
    const abandoned = apply(job, { type: 'ABANDON', reason: 'KILL_SWITCH', nowMs: T0 + 2, expectedSeq: job.seq });
    const failed = apply(acquire(newJob(), T0).job, { type: 'FAIL', holder: { holderId: 'holder-1', generation: 1 }, errorCode: 'INTEGRITY_FAILURE', nowMs: T0 + 5, expectedSeq: 1 });
    const hostile: JobCommand[] = [
      { type: 'ACQUIRE', holderId: 'h', nowMs: T0 + 9, expectedSeq: 99 }, { type: 'ABANDON', reason: 'EXPIRED', nowMs: T0 + 9, expectedSeq: 99 },
      { type: 'COMMIT', holder, completeness: 'COMPLETE', nowMs: T0 + 9, expectedSeq: 99 }, { type: 'EXPIRE', nowMs: T0 + 9, expectedSeq: 99 },
    ];
    for (const t of [abandoned, failed]) for (const c of hostile) expect(transitionJob(t, c)).toMatchObject({ status: 'REFUSED', code: 'TERMINAL' });
    expect(failed.terminalReason).toBe('INTEGRITY_FAILURE');
  });
  it('rejects malformed commands without throwing', () => {
    const j = newJob();
    for (const c of [null, undefined, 5, {}, { type: 'NOPE', nowMs: 1, expectedSeq: 0 }, { type: 'ACQUIRE', holderId: 'h', nowMs: -1, expectedSeq: 0 }, { type: 'ACQUIRE', holderId: 'h', nowMs: 1.5, expectedSeq: 0 }, { type: 'ACQUIRE', holderId: 'h', nowMs: 1, expectedSeq: '0' }, { type: 'ACQUIRE', holderId: 'bad holder', nowMs: 1, expectedSeq: 0 }, { type: 'ACQUIRE', holderId: 'h', leaseMs: 10 ** 9, nowMs: 1, expectedSeq: 0 }]) {
      const r = transitionJob(j, c as any);
      expect(r.status).toBe('REFUSED');
    }
    expect(transitionJob({ nonsense: true }, { type: 'ACQUIRE', holderId: 'h', nowMs: 1, expectedSeq: 0 })).toMatchObject({ status: 'REFUSED', code: 'JOB_INVALID' });
  });
});

describe('clock regression', () => {
  it('a command from a clock far behind the record is refused (CLOCK_REGRESSION)', () => {
    const { job, holder } = acquire(newJob(), T0 + 10 * HOUR_MS / 10);
    const r = transitionJob(job, { type: 'CHECKPOINT', holder, checkpoint: advance(job.checkpoint, 'accounts', 1), continue: true, nowMs: job.updatedAtMs - COLLECTION_POLICY.clockSkewToleranceMs - 1, expectedSeq: job.seq });
    expect(r).toMatchObject({ status: 'REFUSED', code: 'CLOCK_REGRESSION' });
  });
  it('inside the tolerance time is clamped: updatedAt, lease expiry and deadline never move backwards', () => {
    const { job, holder } = acquire(newJob(), T0 + 5000);
    const r = apply(job, { type: 'CHECKPOINT', holder, checkpoint: advance(job.checkpoint, 'accounts', 1), continue: true, nowMs: job.updatedAtMs - 30_000, expectedSeq: job.seq });
    expect(r.updatedAtMs).toBe(job.updatedAtMs);
    expect((r.lease as any).expiresAtMs).toBeGreaterThanOrEqual((job.lease as any).expiresAtMs);
    expect(r.deadlineAtMs).toBeGreaterThanOrEqual(job.deadlineAtMs);
  });
  it('a regressed clock cannot cause an early takeover of a live lease', () => {
    const { job } = acquire(newJob(), T0 + 5000);
    expect(transitionJob(job, { type: 'ACQUIRE', holderId: 'x', nowMs: T0 + 1000, expectedSeq: job.seq })).toMatchObject({ status: 'REFUSED' });
  });
});

describe('abandon, expire, deadline and partial resolution', () => {
  it('ABANDON works from any non-terminal state without a lease (kill switch, deletion, superseded) and drops a live lease: the holder is then fenced out', () => {
    const { job, holder } = acquire(newJob(), T0 + 1);
    const a = apply(job, { type: 'ABANDON', reason: 'DELETION', nowMs: T0 + 2, expectedSeq: job.seq });
    expect([a.state, a.lease, a.terminalReason]).toEqual(['ABANDONED', null, 'DELETION']);
    expect(transitionJob(a, { type: 'CHECKPOINT', holder, checkpoint: advance(job.checkpoint, 'accounts', 1), continue: true, nowMs: T0 + 3, expectedSeq: a.seq }).status).toBe('REFUSED');
    for (const reason of ['KILL_SWITCH', 'SUPERSEDED', 'EXPIRED', 'LICENSE_LOST'] as const) expect(apply(newJob(), { type: 'ABANDON', reason, nowMs: T0, expectedSeq: 0 }).terminalReason).toBe(reason);
  });
  it('an ADMINISTRATOR abandon needs a server-side ALLOW for COLLECT', () => {
    const j = newJob();
    expect(transitionJob(j, { type: 'ABANDON', reason: 'ADMINISTRATOR', nowMs: T0, expectedSeq: 0 })).toMatchObject({ status: 'REFUSED', code: 'UNAUTHORISED' });
    expect(transitionJob(j, { type: 'ABANDON', reason: 'ADMINISTRATOR', auth: { allow: false, capability: 'COLLECT', reason: 'NOT_ADMINISTRATOR' }, nowMs: T0, expectedSeq: 0 })).toMatchObject({ status: 'REFUSED', code: 'UNAUTHORISED' });
    expect(transitionJob(j, { type: 'ABANDON', reason: 'ADMINISTRATOR', auth: { allow: true, capability: 'VIEW_EVIDENCE' }, nowMs: T0, expectedSeq: 0 })).toMatchObject({ status: 'REFUSED', code: 'UNAUTHORISED' });
    expect(transitionJob(j, { type: 'ABANDON', reason: 'ADMINISTRATOR', auth: { allow: true, capability: 'COLLECT' }, nowMs: T0, expectedSeq: 0 }).status).toBe('APPLIED');
  });
  it('ACQUIRE at or after the deadline ends the job instead of starting a batch', () => {
    const q = newJob();
    const r = apply(q, { type: 'ACQUIRE', holderId: 'h', nowMs: q.deadlineAtMs, expectedSeq: 0 });
    expect(r.state).toBe('FAILED');
    expect(r.terminalReason).toBe('DEADLINE_EXCEEDED');
    const { job, holder } = acquire(newJob(), T0 + 1);
    const sealed = apply(job, { type: 'CHECKPOINT', holder, checkpoint: advance(job.checkpoint, 'accounts', 3, { seal: { state: 'COMPLETE' } }), continue: false, nowMs: T0 + 2, expectedSeq: job.seq });
    const p = apply(sealed, { type: 'ACQUIRE', holderId: 'h2', nowMs: sealed.deadlineAtMs + 1, expectedSeq: sealed.seq });
    expect(p.state).toBe('PARTIAL');
  });
  it('EXPIRE: refused before the deadline and while a live lease runs; QUEUED expires to ABANDONED(EXPIRED); a job with sealed data to PARTIAL', () => {
    const q = newJob({ collectionKind: 'SHALLOW' });
    expect(transitionJob(q, { type: 'EXPIRE', nowMs: T0 + 1, expectedSeq: 0 })).toMatchObject({ status: 'REFUSED', code: 'NOT_EXPIRED' });
    expect(apply(q, { type: 'EXPIRE', nowMs: q.deadlineAtMs, expectedSeq: 0 }).terminalReason).toBe('EXPIRED');
    const { job, holder } = acquire(newJob(), T0 + 1);
    const sealed = apply(job, { type: 'CHECKPOINT', holder, checkpoint: advance(job.checkpoint, 'accounts', 3, { seal: { state: 'COMPLETE' } }), continue: false, nowMs: T0 + 2, expectedSeq: job.seq });
    expect(apply(sealed, { type: 'EXPIRE', nowMs: sealed.deadlineAtMs, expectedSeq: sealed.seq }).state).toBe('PARTIAL');
    const live = acquire(newJob({ nowMs: T0, collectionKind: 'SHALLOW' }), T0 + 24 * HOUR_MS - 1000).job;
    expect(transitionJob(live, { type: 'EXPIRE', nowMs: live.deadlineAtMs, expectedSeq: live.seq })).toMatchObject({ status: 'REFUSED', code: 'LEASE_HELD' });
  });
  it('FAIL: PARTIAL when something is sealed, FAILED when nothing is, always FAILED on an integrity failure', () => {
    let { job, holder } = acquire(newJob(), T0 + 1);
    expect(apply(job, { type: 'FAIL', holder, errorCode: 'HTTP_403', nowMs: T0 + 2, expectedSeq: job.seq })).toMatchObject({ state: 'FAILED', terminalReason: 'NOTHING_SEALED' });
    const cp = advance(job.checkpoint, 'accounts', 3, { seal: { state: 'COMPLETE' } });
    job = apply(job, { type: 'CHECKPOINT', holder, checkpoint: cp, continue: true, nowMs: T0 + 2, expectedSeq: job.seq });
    expect(apply(job, { type: 'FAIL', holder, errorCode: 'HTTP_403', nowMs: T0 + 3, expectedSeq: job.seq })).toMatchObject({ state: 'PARTIAL', terminalReason: 'NON_RETRYABLE_ERROR' });
    expect(apply(job, { type: 'FAIL', holder, errorCode: 'INTEGRITY_FAILURE', nowMs: T0 + 3, expectedSeq: job.seq })).toMatchObject({ state: 'FAILED', terminalReason: 'INTEGRITY_FAILURE' });
  });
  it('PARTIAL is terminal for collection: only RESOLVE_PARTIAL leaves it; a manual job needs an ALLOW for COLLECT, a scheduled job needs no user; nothing sealed cannot be committed', () => {
    const mkPartial = (trigger?: any) => {
      let { job, holder } = acquire(newJob({ trigger }), T0 + 1);
      job = apply(job, { type: 'CHECKPOINT', holder, checkpoint: advance(job.checkpoint, 'accounts', 3, { seal: { state: 'COMPLETE' } }), continue: true, nowMs: T0 + 2, expectedSeq: job.seq });
      return apply(job, { type: 'FAIL', holder, errorCode: 'HTTP_500', nowMs: T0 + 3, expectedSeq: job.seq });
    };
    const manual = mkPartial();
    expect(manual.state).toBe('PARTIAL');
    expect(transitionJob(manual, { type: 'ACQUIRE', holderId: 'h', nowMs: T0 + 9, expectedSeq: manual.seq })).toMatchObject({ status: 'REFUSED', code: 'TERMINAL' });
    expect(transitionJob(manual, { type: 'RESOLVE_PARTIAL', decision: 'COMMIT_PARTIAL', nowMs: T0 + 9, expectedSeq: manual.seq })).toMatchObject({ status: 'REFUSED', code: 'UNAUTHORISED' });
    const committed = apply(manual, { type: 'RESOLVE_PARTIAL', decision: 'COMMIT_PARTIAL', auth: { allow: true, capability: 'COLLECT' }, nowMs: T0 + 9, expectedSeq: manual.seq });
    expect([committed.state, committed.terminalReason]).toEqual(['COMMITTED', 'PARTIAL_COMMITTED']);
    expect(apply(manual, { type: 'RESOLVE_PARTIAL', decision: 'ABANDON', auth: { allow: true, capability: 'COLLECT' }, nowMs: T0 + 9, expectedSeq: manual.seq }).state).toBe('ABANDONED');
    const sched = mkPartial({ kind: 'SCHEDULED', scheduleKey: 'daily', slotStartUtc: '2026-12-06T04:30:00Z' });
    expect(apply(sched, { type: 'RESOLVE_PARTIAL', decision: 'COMMIT_PARTIAL', nowMs: T0 + 9, expectedSeq: sched.seq }).state).toBe('COMMITTED');
    expect(transitionJob(committed, { type: 'RESOLVE_PARTIAL', decision: 'ABANDON', auth: { allow: true, capability: 'COLLECT' }, nowMs: T0 + 10, expectedSeq: committed.seq })).toMatchObject({ status: 'REFUSED', code: 'TERMINAL' });
  });
});

describe('a COMMIT cannot claim more completeness than the checkpoint proves', () => {
  const finish = (states: Array<'COMPLETE' | 'PARTIAL' | 'UNKNOWN'>, notAttempted: Array<{ kind: any; reason: string }> = []) => {
    const names = ['accounts', 'projects', 'permissionSchemes'] as const;
    let { job, holder } = acquire(newJob({ notAttempted }), T0 + 1);
    let cp = job.checkpoint;
    names.forEach((k, i) => { cp = advance(cp, k, 2, { seal: { state: states[i] } }); job = apply(job, { type: 'CHECKPOINT', holder, checkpoint: cp, continue: true, nowMs: T0 + 2 + i, expectedSeq: job.seq }); });
    return { job, holder };
  };
  it('all COMPLETE and nothing left un-attempted: COMPLETE is accepted and PARTIAL is refused (no under-claim either: completeness is derived, not chosen)', () => {
    const { job, holder } = finish(['COMPLETE', 'COMPLETE', 'COMPLETE']);
    expect(deriveRunCompleteness(job)).toBe('COMPLETE');
    expect(transitionJob(job, { type: 'COMMIT', holder, completeness: 'PARTIAL', nowMs: T0 + 9, expectedSeq: job.seq })).toMatchObject({ status: 'REFUSED', code: 'COMPLETENESS_MISMATCH' });
    expect(transitionJob(job, { type: 'COMMIT', holder, completeness: 'COMPLETE', nowMs: T0 + 9, expectedSeq: job.seq }).status).toBe('APPLIED');
  });
  it('a dataset with PARTIAL or UNKNOWN coverage, or a dataset not attempted, can only be committed as a PARTIAL run', () => {
    for (const states of [['COMPLETE', 'PARTIAL', 'COMPLETE'], ['COMPLETE', 'UNKNOWN', 'COMPLETE']] as const) {
      const { job, holder } = finish([...states]);
      expect(deriveRunCompleteness(job)).toBe('PARTIAL');
      expect(transitionJob(job, { type: 'COMMIT', holder, completeness: 'COMPLETE', nowMs: T0 + 9, expectedSeq: job.seq })).toMatchObject({ status: 'REFUSED', code: 'COMPLETENESS_MISMATCH' });
      expect(apply(job, { type: 'COMMIT', holder, completeness: 'PARTIAL', nowMs: T0 + 9, expectedSeq: job.seq })).toMatchObject({ state: 'COMMITTED', terminalReason: 'PARTIAL_COMMITTED' });
    }
    const na = finish(['COMPLETE', 'COMPLETE', 'COMPLETE'], [{ kind: 'projectRoles', reason: 'NO_ADMIN_CONTEXT' }]);
    expect(deriveRunCompleteness(na.job)).toBe('PARTIAL');
  });
  it('cannot commit while datasets are unfinished, or when nothing is sealed', () => {
    const { job, holder } = acquire(newJob(), T0 + 1);
    expect(transitionJob(job, { type: 'COMMIT', holder, completeness: 'PARTIAL', nowMs: T0 + 2, expectedSeq: job.seq })).toMatchObject({ status: 'REFUSED', code: 'DATASETS_UNFINISHED' });
    let j2 = job;
    (['accounts', 'projects', 'permissionSchemes'] as const).forEach((k, i) => {
      const c = j2.checkpoint;
      const next = buildCheckpoint({ jobId: c.jobId, planHash: c.planHash, batchIndex: c.batchIndex + 1, datasets: { ...c.datasets, [k]: { ...c.datasets[k], status: 'FAILED', failureCode: 'HTTP_403' } }, counters: c.counters, bufferHash: null }).value as Checkpoint;
      j2 = apply(j2, { type: 'CHECKPOINT', holder, checkpoint: next, continue: true, nowMs: T0 + 3 + i, expectedSeq: j2.seq });
    });
    expect(transitionJob(j2, { type: 'COMMIT', holder, completeness: 'PARTIAL', nowMs: T0 + 4, expectedSeq: j2.seq })).toMatchObject({ status: 'REFUSED', code: 'NOTHING_SEALED' });
  });
});

describe('checkpoint hostility inside the state machine', () => {
  it('a corrupted, regressed or foreign checkpoint is refused and changes nothing', () => {
    const { job, holder } = acquire(newJob(), T0 + 1);
    const good = advance(job.checkpoint, 'accounts', 10);
    const applied = apply(job, { type: 'CHECKPOINT', holder, checkpoint: good, continue: true, nowMs: T0 + 2, expectedSeq: job.seq });
    const flip = { ...good, counters: { ...good.counters, jiraCalls: 999 } };
    expect(transitionJob(applied, { type: 'CHECKPOINT', holder, checkpoint: flip as any, continue: true, nowMs: T0 + 3, expectedSeq: applied.seq })).toMatchObject({ status: 'REFUSED', code: 'CHECKPOINT_INVALID' });
    expect(transitionJob(applied, { type: 'CHECKPOINT', holder, checkpoint: { garbage: true } as any, continue: true, nowMs: T0 + 3, expectedSeq: applied.seq })).toMatchObject({ status: 'REFUSED', code: 'CHECKPOINT_INVALID' });
    // a replayed OLD checkpoint (valid hash, lower cursor) after newer progress
    const further = apply(applied, { type: 'CHECKPOINT', holder, checkpoint: advance(good, 'accounts', 10), continue: true, nowMs: T0 + 3, expectedSeq: applied.seq });
    const old = advance(job.checkpoint, 'accounts', 5);
    expect(transitionJob(further, { type: 'CHECKPOINT', holder, checkpoint: old, continue: true, nowMs: T0 + 4, expectedSeq: further.seq })).toMatchObject({ status: 'REFUSED', code: 'CHECKPOINT_REGRESSION' });
    // a checkpoint of another job
    const other = initialCheckpoint('f'.repeat(64), planHashOf({ contextKind: 'ADMIN_INITIATED', collectionKind: 'FULL', datasets: ['accounts'], notAttempted: [] }), { collect: ['accounts'], notAttempted: [] });
    expect(transitionJob(further, { type: 'CHECKPOINT', holder, checkpoint: other.value as any, continue: true, nowMs: T0 + 4, expectedSeq: further.seq }).status).toBe('REFUSED');
  });
});

describe('audit events', () => {
  it('every applied transition carries a deterministic AuditEvent with no raw identifier; refusals carry none', () => {
    const q = newJob();
    const a = transitionJob(q, { type: 'ACQUIRE', holderId: 'h1', nowMs: T0 + 1, expectedSeq: 0 });
    const b = transitionJob(q, { type: 'ACQUIRE', holderId: 'h1', nowMs: T0 + 1, expectedSeq: 0 });
    expect(a.status).toBe('APPLIED');
    const ea = (a as any).audit, eb = (b as any).audit;
    expect(ea).toEqual(eb);
    expect(ea).toMatchObject({ kind: 'JOB_ACQUIRE', outcome: 'ALLOWED', subjectRef: q.jobId, capability: 'COLLECT', actor: { kind: 'NONE', ref: null } });
    expect(ea.eventId).toMatch(/^evt_[0-9a-f]{32}$/);
    expect(ea.occurredAtUtc).toBe(new Date(T0 + 1).toISOString());
    expect(JSON.stringify(ea)).not.toMatch(/accountId|@/);
    const refusal = transitionJob(q, { type: 'ACQUIRE', holderId: 'bad holder', nowMs: 1, expectedSeq: 0 });
    expect((refusal as any).audit).toBeUndefined();
    const t = transitionJob((a as any).job, { type: 'ACQUIRE', holderId: 'h2', nowMs: T0 + 2 + LEASE, expectedSeq: (a as any).job.seq });
    expect((t as any).audit.kind).toBe('JOB_TAKEOVER');
    expect((t as any).audit.reasonCode).toBe('LEASE_EXPIRED_TAKEOVER');
  });
  it('the input record is never mutated by a transition (frozen copy in, new record out)', () => {
    const q = newJob();
    const before = JSON.stringify(q);
    const r = transitionJob(q, { type: 'ACQUIRE', holderId: 'h', nowMs: T0 + 1, expectedSeq: 0 });
    expect(JSON.stringify(q)).toBe(before);
    expect(Object.isFrozen((r as any).job)).toBe(true);
    expect(() => { ((r as any).job).state = 'COMMITTED'; }).toThrow();
  });
});

describe('FULL admin job limits (large sites)', () => {
  it('rolling deadline: progress moves an administrator FULL deadline to progress time + 24 h; a repeated identical checkpoint (no progress) does not; scheduled and manual jobs keep fixed deadlines', () => {
    const t1 = T0 + 10 * HOUR_MS;
    const { job, holder } = acquire(newJob(), t1 - 1000);
    const p = apply(job, { type: 'CHECKPOINT', holder, checkpoint: advance(job.checkpoint, 'accounts', 1), continue: true, nowMs: t1, expectedSeq: job.seq });
    expect(p.lastProgressAtMs).toBe(t1); expect(p.deadlineAtMs).toBe(t1 + COLLECTION_POLICY.fullNoProgressMs);
    const t2 = t1 + 60_000;
    const q = apply(p, { type: 'CHECKPOINT', holder, checkpoint: p.checkpoint, continue: true, nowMs: t2, expectedSeq: p.seq });
    expect(q.lastProgressAtMs).toBe(t1); expect(q.deadlineAtMs).toBe(p.deadlineAtMs);   // no progress: deadline unchanged
    const m = acquire(newJob({ collectionKind: 'SHALLOW' }), t1 - 1000);
    const mp = apply(m.job, { type: 'CHECKPOINT', holder: m.holder, checkpoint: advance(m.job.checkpoint, 'accounts', 1), continue: true, nowMs: t1, expectedSeq: m.job.seq });
    expect(mp.deadlineAtMs).toBe(m.job.deadlineAtMs);
  });
  it('FIXED longest total time: progress late in a FULL admin job moves the deadline only up to createdAt + fullMaxTotalMs, never past it; progress before that point still rolls', () => {
    const base = newJob(); const limit = base.createdAtMs + COLLECTION_POLICY.fullMaxTotalMs; const t = limit - 2 * HOUR_MS;   // 2 h before the fixed limit: progress + 24 h would exceed it
    const job0 = { ...base, deadlineAtMs: limit - HOUR_MS, lastProgressAtMs: limit - 10 * HOUR_MS };   // as a long job that kept progressing would stand
    const { job, holder } = acquire(job0, t - 1000);
    const p = apply(job, { type: 'CHECKPOINT', holder, checkpoint: advance(job.checkpoint, 'accounts', 1), continue: true, nowMs: t, expectedSeq: job.seq });
    expect(p.lastProgressAtMs).toBe(t); expect(p.deadlineAtMs).toBe(limit);
    const early = base.createdAtMs + 5 * HOUR_MS; const a2 = acquire(newJob(), early - 1000);
    const p2 = apply(a2.job, { type: 'CHECKPOINT', holder: a2.holder, checkpoint: advance(a2.job.checkpoint, 'accounts', 1), continue: true, nowMs: early, expectedSeq: a2.job.seq });
    expect(p2.deadlineAtMs).toBe(early + COLLECTION_POLICY.fullNoProgressMs);
    expect(COLLECTION_POLICY.fullMaxTotalMs).toBeGreaterThan(COLLECTION_POLICY.fullNoProgressMs);
  });
  it('a KV_READ_BUDGET pause never uses up the allowed waits (any number of them), while a real quota wait still does', () => {
    let { job, holder } = acquire(newJob(), T0);
    const N = COLLECTION_POLICY.maxWaitsFull + 50;
    for (let i = 0; i < N; i++) {
      job = apply(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: T0 + 1000 * (i + 2), reasonCode: 'KV_READ_BUDGET', nowMs: T0 + 1000 * (i + 1), expectedSeq: job.seq });
      expect(job.state).toBe('WAITING_QUOTA');
      const a = acquire(job, T0 + 1000 * (i + 2) + 1, `h${i}`); job = a.job; holder = a.holder;
    }
    expect(job.waits, 'no budget pause counted').toBe(0);
    const q = apply(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: job.updatedAtMs + 1000, reasonCode: 'GLOBAL_QUOTA', nowMs: job.updatedAtMs + 1, expectedSeq: job.seq });
    expect(q.waits, 'a real quota wait counts').toBe(1);
  });
  it('allows 1000 waits for FULL admin jobs and still ends at the limit', () => {
    expect(COLLECTION_POLICY.maxWaitsFull).toBe(1_000);
    expect(COLLECTION_POLICY.maxWaits).toBe(120);
    let { job, holder } = acquire(newJob(), T0);
    for (let i = 0; i < COLLECTION_POLICY.maxWaitsFull; i++) {
      job = apply(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: T0 + 1000 * (i + 2), reasonCode: 'GLOBAL_QUOTA', nowMs: T0 + 1000 * (i + 1), expectedSeq: job.seq });
      const a = acquire(job, T0 + 1000 * (i + 2) + 1, `h${i}`); job = a.job; holder = a.holder;
    }
    const end = apply(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: job.updatedAtMs + 1000, reasonCode: 'GLOBAL_QUOTA', nowMs: job.updatedAtMs + 1, expectedSeq: job.seq });
    expect(end.terminalReason).toBe('MAX_WAITS_EXCEEDED');
  });
});
