/**
 * CollectionRunner: executes a job in bounded batches under a lease, checkpointing after EVERY batch, so it can be killed at any instruction and resumed.
 *
 * What a wake-up does (`handleWake`):
 *   classify the event (duplicate, stale, early, late) -> kill switches and deletion -> execution slot (one RUNNING job per installation) -> ACQUIRE with a fencing
 *   token -> loop { re-read the job (a changed seq means someone else decided: stop), re-check the switches (a kill switch takes effect within ONE batch),
 *   check the time budget and the lease, run ONE batch through the injected executor, persist quota then the checkpoint (CHECKPOINT renews the lease),
 *   handle quota waits / retries / failures } -> commit through the executor (idempotent) -> COMMIT.
 * Failure points and what resumes them (test-pinned by killing at EVERY write):
 *   before ACQUIRE                  nothing happened; the next wake acquires
 *   after ACQUIRE / mid batch        lease expires; a later wake or the pump takes over with a higher generation (zombie writes are FENCED_OUT)
 *   after a chunk, before the checkpoint  the executor re-does the batch from the checkpoint; chunk writes are idempotent (equal hash = success)
 *   after the checkpoint             resume from it
 *   between the last checkpoint and COMMIT, or between executor commit and COMMIT  takeover repeats the commit; the executor commit is idempotent
 * A wake-up is pushed AFTER the state write; if the invocation dies in between the event is lost and the hourly pump recovers the job (a delay, never a loss).
 * Quota is persisted BEFORE the checkpoint (a crash over-counts, never under-counts, the hour's points).
 * This module contains no Jira call and no evidence format: both are behind the injected `BatchExecutor`, which Lane 2's collectors implement on top of the
 * Lane 1 writer. No error is swallowed: a thrown error (including an invocation kill) propagates to the platform.
 */
import type { AuditEvent, Clock } from '../sharedContracts';
import { sha256Hex } from '../canonical';
import { NO_ACTOR } from '../actorRef';
import { checkpointFinished, closeUnfinished, type Checkpoint } from './checkpoint';
import { releaseActiveSlot, type ControlFlags } from './admission';
import { acquireExec, quotaAt, releaseExec, releaseStale, setQuota, type InstallationControl } from './installationControl';
import { isTerminalState, sealedCount, type JobRecord } from './jobModel';
import type { AuthDecision } from '../sharedContracts';
import { deriveRunCompleteness, transitionJob, type HolderRef, type JobCommand, type TransitionResult } from './jobStateMachine';
import { unreadableIsDead, type JobStore } from './jobStore';
import { COLLECTION_POLICY, SIZE_CLASS_POLICY, msOf, type CollectionPlatformLimits, type SizeClassName } from './policy';
const STORE_REFUSAL_FIRST_MS = 90_000;            // up to this long without progress a refusal is a first, short one
const STORE_REFUSAL_MAX_DELAY_MS = 60 * 60_000;    // longest delay before the next start
const STORE_REFUSAL_END_MS = 24 * 60 * 60_000;     // PROVISIONAL: no progress for this long ends the job with a named reason
import { classifyWake, planPump, wakeDelaySeconds, wakeFor, type QueueAdapter, type WakeEvent } from './queueAdapter';
import { QuotaGovernor } from './quotaGovernor';
import { isRateLimited, retryAfterOf } from '../kvPort';
import { BatchLatencyEstimator, TimeBudget, leaseCoversBatch, type BudgetKind } from './timeBudget';

export interface BatchContext { readonly job: JobRecord; readonly checkpoint: Checkpoint; readonly holder: HolderRef; readonly budget: TimeBudget; readonly governor: QuotaGovernor }
export type BatchOutcome =
  | { readonly kind: 'PROGRESS'; readonly checkpoint: Checkpoint }
  | { readonly kind: 'WAIT_QUOTA'; readonly checkpoint: Checkpoint; readonly resumeAfterMs: number; readonly reason: string }
  | { readonly kind: 'RETRY'; readonly checkpoint: Checkpoint; readonly delayMs: number; readonly code: string }
  | { readonly kind: 'FAIL'; readonly code: string; readonly checkpoint?: Checkpoint };
export interface BatchExecutor {
  /** Perform exactly one batch from `ctx.checkpoint`. Re-executing from the same checkpoint after a crash must be safe (idempotent writes). */
  runBatch(ctx: BatchContext): Promise<BatchOutcome>;
  /** Seal the run and commit it through the Lane 1 writer under the fence. Idempotent: a second call after a crash is a no-op that reports COMMITTED. */
  commitRun(ctx: { job: JobRecord; holder: HolderRef }): Promise<{ readonly kind: 'COMMITTED' } | { readonly kind: 'FAIL'; readonly code: string } | { readonly kind: 'WAIT'; readonly resumeAfterMs: number; readonly reason: string }>;
  /**
   * R77 TTV (optional, default absent): called while the job still holds its lease and is about to park for a quota wait. May publish the datasets already SEALED as their own, separately
   * identified, coverage-labelled run, so that the administrator has something verified to read during a wait that can last most of an hour. It never changes the job: the job continues and still
   * commits its own full run. A result other than COMMITTED is reported, never hidden, and never fails the job.
   */
  commitInterim?(ctx: { job: JobRecord; checkpoint: Checkpoint; holder: HolderRef; budget: TimeBudget }): Promise<{ readonly kind: 'COMMITTED' | 'SKIPPED' | 'FAILED'; readonly runId?: string; readonly code?: string; readonly datasets?: readonly string[] }>;
}

export interface RunnerDeps {
  readonly store: JobStore;
  readonly clock: Clock;
  readonly queue: QueueAdapter;
  readonly executor: BatchExecutor;
  readonly holderId: string;
  readonly limits: CollectionPlatformLimits;
  readonly budgetKind?: BudgetKind;
  readonly sizeClass: () => SizeClassName;
  flags(): Promise<ControlFlags>;
  deletionInProgress(): Promise<boolean>;
  /** A governor bound to the installation's persisted quota state. */
  makeGovernor(initial: InstallationControl['quota'], hourlyPointCap: number, baselineCap?: number): QuotaGovernor;
  /** AUTHORISED TEST only (testCeiling.ts): the configured ceiling above the production cap, already validated, or null. Absent = production behaviour. */
  testPointCeiling?(): number | null;
  /** Optional sink for audit events (also returned in the report). Emission after the state write is at-least-once by deterministic event id. */
  emitAudit?(e: AuditEvent): Promise<void>;
  estimator?: BatchLatencyEstimator;
  /** Waits (virtual or real) without any store call; used to sit out the rest of a minute after the store refused a call. Absent: the run ends at once and the next wake continues. */
  sleep?(ms: number): Promise<void>;
}

export type RunOutcome =
  | 'DROPPED' | 'REPUSHED' | 'HANDED_TO_PUMP' | 'DEFERRED' | 'LOST_RACE' | 'LOST_LEASE' | 'YIELDED' | 'WAITING_QUOTA' | 'RETRYING'
  | 'COMMITTED' | 'PARTIAL' | 'FAILED' | 'ABANDONED' | 'NOT_DUE' | 'CORRUPT_RECORD' | 'STORE_REFUSED';
export interface RunReport { readonly outcome: RunOutcome; readonly jobId: string | null; readonly batches: number; readonly audit: AuditEvent[]; readonly detail?: string }

async function updateControl(store: JobStore, fn: (c: InstallationControl) => { ok: boolean; control?: InstallationControl; generation?: number; reason?: string; heldBy?: string }): Promise<{ ok: boolean; control?: InstallationControl; generation?: number; reason?: string }> {
  for (let i = 0; i < 5; i++) {
    const c = await store.getControl();
    const r = fn(c);
    if (!r.ok) return { ok: false, reason: r.reason };
    if (r.control === undefined || r.control === c) return { ok: true, control: c, generation: r.generation };
    const cas = await store.casControl(c.version, r.control);
    if (cas.ok) return { ok: true, control: r.control, generation: r.generation };
  }
  throw new Error('RUNNER_CONTROL_CONTENTION');
}

export class CollectionRunner {
  private readonly estimator: BatchLatencyEstimator;
  constructor(private readonly d: RunnerDeps) { this.estimator = d.estimator ?? new BatchLatencyEstimator(); }

  private async applyTransition(job: JobRecord, cmd: JobCommand, audit: AuditEvent[]): Promise<{ applied: true; job: JobRecord; result?: undefined; stale?: undefined } | { applied: false; result: TransitionResult; stale: boolean; job?: undefined }> {
    const r = transitionJob(job, cmd);
    if (r.status !== 'APPLIED') return { applied: false, result: r, stale: r.status === 'REPLAY' };
    const cas = await this.d.store.casJob(job.seq, r.job);
    if (!cas.ok) return { applied: false, result: { status: 'REFUSED', code: 'STALE_SEQ' }, stale: true };
    audit.push(r.audit);
    if (this.d.emitAudit) await this.d.emitAudit(r.audit);
    return { applied: true, job: r.job };
  }

  private async finishTerminal(job: JobRecord, execGeneration: number | null): Promise<void> {
    await releaseActiveSlot(this.d.store, job);
    if (execGeneration !== null) await updateControl(this.d.store, c => releaseExec(c, this.d.holderId, execGeneration));
  }

  private outcomeOf(job: JobRecord): RunOutcome {
    return job.state === 'COMMITTED' ? 'COMMITTED' : job.state === 'PARTIAL' ? 'PARTIAL' : job.state === 'FAILED' ? 'FAILED' : 'ABANDONED';
  }

  /**
   * CORRECTIVE (stranded administrator job). The administrator's controlled terminal path: ABANDON(ADMINISTRATOR) through the job state machine (it requires an allow decision for COLLECT, which the
   * central guard has already made for this call). Refused while another execution holds a LIVE lease; committed evidence is never touched (an abandoned job commits nothing); the active slot is released
   * so a later collection is admitted. Idempotent: a terminal job is reported, not changed.
   */
  async abandonByAdministrator(jobId: string, auth: AuthDecision): Promise<{ outcome: 'ABANDONED' | 'ALREADY_TERMINAL' | 'LEASE_LIVE' | 'NOT_FOUND' | 'CORRUPT' | 'LOST_RACE' | 'REFUSED'; jobId: string; code?: string; audit: AuditEvent[] }> {
    const audit: AuditEvent[] = [];
    const insp = /^[A-Za-z0-9._-]{8,64}$/.test(jobId) ? await this.d.store.inspectJob(jobId) : { status: 'MISSING' as const };
    if (insp.status === 'MISSING') return { outcome: 'NOT_FOUND', jobId, audit };
    if (insp.status === 'CORRUPT') return { outcome: 'CORRUPT', jobId, audit };
    const job = insp.job as JobRecord; const now = msOf(this.d.clock);
    if (isTerminalState(job.state)) { await releaseActiveSlot(this.d.store, job); return { outcome: 'ALREADY_TERMINAL', jobId, audit }; }
    if (job.state === 'RUNNING' && job.lease && now <= job.lease.expiresAtMs) return { outcome: 'LEASE_LIVE', jobId, audit };
    const a = await this.applyTransition(job, { type: 'ABANDON', reason: 'ADMINISTRATOR', auth, nowMs: now, expectedSeq: job.seq }, audit);
    if (!a.applied) return a.stale ? { outcome: 'LOST_RACE', jobId, audit } : { outcome: 'REFUSED', jobId, code: a.result.status === 'REFUSED' ? a.result.code : a.result.status, audit };
    await this.finishTerminal(a.job, null);
    return { outcome: 'ABANDONED', jobId, audit };
  }

  /** CORRECTIVE: closes a job whose deadline has passed (EXPIRE: refused while a live lease exists) and releases its slot, so an unfinished job cannot block future collections forever. */
  async expireIfDue(jobId: string): Promise<{ expired: boolean; audit: AuditEvent[] }> {
    const audit: AuditEvent[] = [];
    const job = await this.d.store.getJob(jobId);
    if (job === null || isTerminalState(job.state)) return { expired: false, audit };
    const a = await this.applyTransition(job, { type: 'EXPIRE', nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
    if (!a.applied) return { expired: false, audit };
    await this.finishTerminal(a.job, null);
    return { expired: true, audit };
  }

  private async push(event: WakeEvent, delaySeconds: number): Promise<void> {
    await this.d.queue.push([event], delaySeconds > 0 ? { delayInSeconds: delaySeconds } : undefined);
  }

  /** Handle one delivered wake-up. Safe under duplicate, late, early and concurrent delivery. */
  async handleWake(eventIn: unknown): Promise<RunReport> {
    const audit: AuditEvent[] = [];
    const now = msOf(this.d.clock);
    const evJobId = eventIn && typeof eventIn === 'object' ? String((eventIn as { jobId?: unknown }).jobId ?? '') : '';
    const insp = /^[A-Za-z0-9._-]{8,64}$/.test(evJobId) ? await this.d.store.inspectJob(evJobId) : { status: 'MISSING' as const };
    if (insp.status === 'CORRUPT') {
      // Never trusted, never resumed, never silently skipped: reported as an explicit failure value with an audit event; a later admission replaces the claim.
      const e: AuditEvent = { eventId: `evt_${sha256Hex(`${evJobId}|corrupt|${now}`).slice(0, 32)}`, occurredAtUtc: new Date(now).toISOString(), kind: 'JOB_RECORD_CORRUPT', actor: NO_ACTOR, capability: null, outcome: 'FAILED', subjectRef: evJobId, evidenceContentHash: null, reasonCode: String(insp.errors?.[0] ?? 'CORRUPT').slice(0, 100) };
      audit.push(e);
      if (this.d.emitAudit) await this.d.emitAudit(e);
      return { outcome: 'CORRUPT_RECORD', jobId: evJobId, batches: 0, audit, detail: e.reasonCode ?? undefined };
    }
    const job0 = insp.status === 'OK' ? (insp.job as JobRecord) : null;
    const decision = classifyWake(job0, eventIn, now, this.d.limits);
    if (decision.action === 'DROP') return { outcome: 'DROPPED', jobId: job0?.jobId ?? null, batches: 0, audit, detail: decision.reason };
    if (decision.action === 'HAND_OVER_TO_PUMP') return { outcome: 'HANDED_TO_PUMP', jobId: (job0 as JobRecord).jobId, batches: 0, audit };
    if (decision.action === 'REPUSH') { await this.push(decision.event, decision.delaySeconds); return { outcome: 'REPUSHED', jobId: (job0 as JobRecord).jobId, batches: 0, audit }; }
    let job = job0 as JobRecord;

    // Kill switches and deletion are checked before anything is acquired.
    const stopped = await this.shouldAbandon(job);
    if (stopped) {
      const a = await this.applyTransition(job, { type: 'ABANDON', reason: stopped, nowMs: now, expectedSeq: job.seq }, audit);
      if (a.applied) { await this.finishTerminal(a.job, null); return { outcome: 'ABANDONED', jobId: job.jobId, batches: 0, audit, detail: stopped }; }
      return { outcome: 'LOST_RACE', jobId: job.jobId, batches: 0, audit };
    }

    // Only the job that the active slot NAMES may take the execution lock. A job whose slot was given to another (its slot was freed while a newer version still held it unreadable, and the new run started) ends by name, in every version from the first release on: it must never commit after the newer run and become the newest evidence.
    // Single execution slot.
    const slot = await updateControl(this.d.store, c => {
      // An EMPTY slot and a job that never started reading (leaseGeneration 0): the claim is taken again in the same write. The hourly run can free a claim between its write and the creation of its job; such a job is not superseded by anything.
      const named = c.active[job.contextKind] === null && job.leaseGeneration === 0 ? { ...c, active: { ...c.active, [job.contextKind]: job.jobId } } : c;
      return named.active[job.contextKind] !== job.jobId ? { ok: false as const, reason: 'NOT_NAMED_BY_SLOT' } : acquireExec(named, job.jobId, this.d.holderId, now, COLLECTION_POLICY.leaseMs);
    });   // same single control read as before: the slot-naming check rides on it
    if (!slot.ok && slot.reason === 'NOT_NAMED_BY_SLOT') {
      const a = await this.applyTransition(job, { type: 'ABANDON', reason: 'SUPERSEDED', nowMs: now, expectedSeq: job.seq }, audit);
      if (a.applied) { await this.finishTerminal(a.job, null); return { outcome: 'ABANDONED', jobId: job.jobId, batches: 0, audit, detail: 'SUPERSEDED' }; }
      return { outcome: 'LOST_RACE', jobId: job.jobId, batches: 0, audit };
    }
    if (!slot.ok) {
      // a new message is pushed only while the hop count is within the job attempt limit; beyond it the job is left to the scheduled pump (the durable job record continues from there)
      const hop = (eventIn as WakeEvent).hop + 1;
      if (hop > COLLECTION_POLICY.maxJobAttempts) return { outcome: 'HANDED_TO_PUMP', jobId: job.jobId, batches: 0, audit, detail: slot.reason };
      await this.push({ ...wakeFor(job), hop }, Math.min(this.d.limits.queueMaxDelaySeconds, 120));
      return { outcome: 'DEFERRED', jobId: job.jobId, batches: 0, audit, detail: slot.reason };
    }
    let execGeneration = slot.generation as number;
    let control = slot.control as InstallationControl;

    const acq = await this.applyTransition(job, { type: 'ACQUIRE', holderId: this.d.holderId, nowMs: now, expectedSeq: job.seq }, audit);
    if (!acq.applied) {
      await updateControl(this.d.store, c => releaseExec(c, this.d.holderId, execGeneration));
      const code = acq.result.status === 'REFUSED' ? acq.result.code : 'REPLAY';
      return { outcome: code === 'NOT_DUE' ? 'NOT_DUE' : 'LOST_RACE', jobId: job.jobId, batches: 0, audit, detail: code };
    }
    job = acq.job;
    if (isTerminalState(job.state)) { await this.finishTerminal(job, execGeneration); return { outcome: this.outcomeOf(job), jobId: job.jobId, batches: 0, audit, detail: job.terminalReason ?? undefined }; }

    const holder: HolderRef = { holderId: this.d.holderId, generation: (job.lease as { generation: number }).generation };
    const budget = TimeBudget.of(this.d.clock, this.d.budgetKind ?? 'QUEUE_CONSUMER');
    const classCap = SIZE_CLASS_POLICY[this.d.sizeClass()].hourlyPointCap;
    const adminCap = (await this.d.flags()).maxPointsPerHour;
    const lowered = typeof adminCap === 'number' && Number.isFinite(adminCap) && adminCap > 0 ? adminCap : Infinity;
    const baseline = Math.min(classCap, lowered);
    const tc = this.d.testPointCeiling?.() ?? null;
    const cap = tc !== null && tc > baseline ? Math.min(tc, lowered) : baseline;   // a test ceiling raises only above the production cap and is still lowered by the administrator's limit   // the configured limit lowers, never exceeds, the safety cap; points already charged in the window (control.quota) are kept
    const governor = this.d.makeGovernor(quotaAt(control.quota, now), cap, baseline);
    if (cap > baseline) {
      // Evidence: a run that used the authorised-test ceiling says so (one event per job and cap, deterministic id: at-least-once emission is idempotent).
      const ce: AuditEvent = { eventId: `evt_${sha256Hex(`${job.jobId}|test-ceiling|${baseline}|${cap}`).slice(0, 32)}`, occurredAtUtc: new Date(now).toISOString(), kind: 'TEST_CEILING_APPLIED', actor: NO_ACTOR, capability: null, outcome: 'ALLOWED', subjectRef: job.jobId, evidenceContentHash: null, reasonCode: `baseline=${baseline};effective=${cap}` };
      audit.push(ce);
      if (this.d.emitAudit) await this.d.emitAudit(ce);
    }
    let batches = 0;
    let pointsBefore = governor.stats.pointsCharged;

    try {
    for (;;) {
      // Re-read before every batch: another decision (kill switch, takeover, abandon) shows up as a changed record.
      const cur = await this.d.store.getJob(job.jobId);
      if (cur === null || cur.seq !== job.seq) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit, detail: 'JOB_CHANGED' };
      const sw = await this.shouldAbandon(cur);
      if (sw) {
        const a = await this.applyTransition(job, { type: 'ABANDON', reason: sw, nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
        if (a.applied) { await this.finishTerminal(a.job, execGeneration); return { outcome: 'ABANDONED', jobId: job.jobId, batches, audit, detail: sw }; }
        return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit };
      }

      if (!checkpointFinished(job.checkpoint) && job.collectionKind === 'FULL' && job.contextKind === 'ADMIN_INITIATED' && sealedCount(job) > 0 && msOf(this.d.clock) >= job.deadlineAtMs - COLLECTION_POLICY.fullWrapUpReserveMs) {
        // Close to the deadline: keep what is sealed and commit it as a PARTIAL run (never COMPLETE). The unfinished datasets are recorded FAILED(DEADLINE_RESERVE).
        const closed = closeUnfinished(job.checkpoint, 'DEADLINE_RESERVE');
        if (closed.ok === false) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit, detail: 'WRAP_UP_CHECKPOINT_INVALID' };
        const w = await this.applyTransition(job, { type: 'CHECKPOINT', holder, checkpoint: closed.value, continue: true, nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
        if (!w.applied) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit, detail: w.result.status === 'REFUSED' ? w.result.code : 'REPLAY' };
        job = w.job; continue;
      }
      if (checkpointFinished(job.checkpoint)) return await this.commitStep(job, holder, execGeneration, batches, audit);

      const nowLoop = msOf(this.d.clock);
      const p95 = this.estimator.p95Ms();
      const leaseOk = job.lease !== null && leaseCoversBatch(job.lease.expiresAtMs, nowLoop, p95);
      if (!budget.canStartBatch(p95) || !leaseOk) {
        // Yield: release the lease in a CHECKPOINTED record and ask for an immediate continuation (or the pump will).
        const y = await this.applyTransition(job, { type: 'CHECKPOINT', holder, checkpoint: job.checkpoint, continue: false, nowMs: nowLoop, expectedSeq: job.seq }, audit);
        if (!y.applied) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit };
        await updateControl(this.d.store, c => releaseExec(c, this.d.holderId, execGeneration));
        await this.push(wakeFor(y.job), 0);
        return { outcome: 'YIELDED', jobId: job.jobId, batches, audit };
      }

      const t0 = msOf(this.d.clock);
      const out = await this.d.executor.runBatch({ job, checkpoint: job.checkpoint, holder, budget, governor });
      this.estimator.observe(msOf(this.d.clock) - t0);
      batches++;
      const spent = governor.stats.pointsCharged - pointsBefore; pointsBefore = governor.stats.pointsCharged;

      // Quota first (an over-count after a crash is safe), then the checkpoint.
      const q = governor.exportState();
      const qres = await updateControl(this.d.store, c => setQuota(c, q));
      control = qres.control as InstallationControl;

      if (out.kind === 'PROGRESS') {
        const a = await this.applyTransition(job, { type: 'CHECKPOINT', holder, checkpoint: out.checkpoint, continue: true, points: spent, nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
        if (!a.applied) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit, detail: a.result.status === 'REFUSED' ? a.result.code : 'REPLAY' };
        job = a.job;
        // Renew the execution slot together with the job lease.
        const rs = await updateControl(this.d.store, c => acquireExec(c, job.jobId, this.d.holderId, msOf(this.d.clock), COLLECTION_POLICY.leaseMs));
        if (!rs.ok) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit, detail: 'EXEC_SLOT_LOST' };
        execGeneration = rs.generation as number;
        continue;
      }
      if (out.kind === 'WAIT_QUOTA') {
        if (out.reason !== 'KV_READ_BUDGET') await this.publishInterim(job, out.checkpoint, holder, budget, audit);   // our own storage-read pause is not a Jira quota wait: it starts no early result (the early result itself costs storage reads)
        const a = await this.applyTransition(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: out.resumeAfterMs, reasonCode: out.reason, checkpoint: out.checkpoint, points: spent, nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
        if (!a.applied) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit };
        return await this.afterParked(a.job, execGeneration, batches, audit, 'WAITING_QUOTA');
      }
      if (out.kind === 'RETRY') {
        const a = await this.applyTransition(job, { type: 'RETRY', holder, resumeAfterMs: msOf(this.d.clock) + out.delayMs, errorCode: out.code, checkpoint: out.checkpoint, points: spent, nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
        if (!a.applied) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit };
        return await this.afterParked(a.job, execGeneration, batches, audit, 'RETRYING');
      }
      const f = await this.applyTransition(job, { type: 'FAIL', holder, errorCode: out.code, checkpoint: out.checkpoint, nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
      if (!f.applied) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit };
      await this.finishTerminal(f.job, execGeneration);
      return { outcome: this.outcomeOf(f.job), jobId: job.jobId, batches, audit, detail: out.code };
    }
    } catch (e) {
      if (!isRateLimited(e)) throw e;
      return this.storeRefused(job, holder, execGeneration, batches, audit, budget, e);
    }
  }

  /**
   * The store answered "too many calls" (RATE_LIMITED) while this run worked. A refusal is not a failed try: the job record is intact at its last checkpoint. The run makes NO further
   * store call for the rest of that minute (the store's limits are per minute). With time left it waits out the minute without a store call, then yields in the ordinary way (a CHECKPOINTED
   * record, the execution slot released, the next wake pushed), so the lease is not left to expire and no takeover is counted. Without time left it pushes the next wake for the next minute
   * and ends; then the lease ends by itself.
   */
  private async storeRefused(job: JobRecord, holder: HolderRef, execGeneration: number, batches: number, audit: AuditEvent[], budget: TimeBudget, e: unknown): Promise<RunReport> {
    const now = msOf(this.d.clock);
    const toNextMinuteMs = 60_000 - (now % 60_000) + 1_000;
    const waitMs = Math.max(toNextMinuteMs, (retryAfterOf(e) ?? 0) * 1000);
    // How long the job has made no progress is read from the job record (a read, which the store still answers): it is the count of refusals in a row that survives from one invocation to the next.
    const stalledMs = job.storeRefusedSinceMs === undefined ? 0 : Math.max(0, now - job.storeRefusedSinceMs);   // counted from the FIRST refusal of this run of refusals, not from the last progress (a long Jira wait is no store refusal)
    if (stalledMs < STORE_REFUSAL_FIRST_MS && this.d.sleep && budget.remainingHardMs() > waitMs + 8_000 && job.lease !== null && now + waitMs < job.lease.expiresAtMs) {
      // a first, short refusal: wait out the minute inside the run, then yield in the ordinary way (no lease left to expire, no takeover)
      await this.d.sleep(waitMs);
      const y = await this.applyTransition(job, { type: 'CHECKPOINT', holder, checkpoint: job.checkpoint, continue: false, storeRefused: true, nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
      if (!y.applied) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit, detail: 'STORE_REFUSED' };
      await updateControl(this.d.store, c => releaseExec(c, this.d.holderId, execGeneration));
      await this.push(wakeFor(y.job), 0);
      return { outcome: 'STORE_REFUSED', jobId: job.jobId, batches, audit, detail: 'YIELDED_AFTER_MINUTE' };
    }
    // The refusal goes on: no sleeping inside the paid run. The next start is later and later (1, 2, 4 ... 60 minutes, growing with the time without progress); the job record keeps the wait, its reason and the next
    // time (one attempt; the store may refuse that too, then the next hourly run finds the job as it was). After STORE_REFUSAL_END_MS without progress the job ends with a named reason and the next hourly run starts a new one.
    const delayMs = Math.min(STORE_REFUSAL_MAX_DELAY_MS, Math.max(waitMs, Math.floor(stalledMs / 2)));
    const ended = stalledMs >= STORE_REFUSAL_END_MS;
    try {
      const a = ended
        ? await this.applyTransition(job, { type: 'FAIL', holder, errorCode: 'STORE_REFUSED_NO_PROGRESS', nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit)
        : await this.applyTransition(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: msOf(this.d.clock) + delayMs, reasonCode: 'STORE_REFUSED', checkpoint: job.checkpoint, nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
      if (a.applied) {
        if (ended) { await this.finishTerminal(a.job, execGeneration); return { outcome: this.outcomeOf(a.job), jobId: job.jobId, batches, audit, detail: 'STORE_REFUSED_NO_PROGRESS' }; }
        await updateControl(this.d.store, c => releaseExec(c, this.d.holderId, execGeneration));
        if (delayMs <= this.d.limits.queueMaxDelaySeconds * 1000) await this.push(wakeFor(a.job), Math.ceil(delayMs / 1000));
        return { outcome: 'STORE_REFUSED', jobId: job.jobId, batches, audit, detail: 'WAITING_FOR_STORAGE' };
      }
    } catch (err) { if (!isRateLimited(err)) throw err; }
    if (!ended && delayMs <= this.d.limits.queueMaxDelaySeconds * 1000) await this.push(wakeFor(job), Math.ceil(delayMs / 1000));
    return { outcome: 'STORE_REFUSED', jobId: job.jobId, batches, audit, detail: 'NEXT_START_LATER' };
  }

  /** R77 TTV: the optional interim publication before a quota wait. Never throws a non-platform error and never touches the job; the outcome is an audit event (published or failed), not silence. */
  private async publishInterim(job: JobRecord, checkpoint: Checkpoint, holder: HolderRef, budget: TimeBudget, audit: AuditEvent[]): Promise<void> {
    const ex = this.d.executor.commitInterim;
    if (!ex || budget.remainingHardMs() < 6_000) return;
    let r: Awaited<ReturnType<NonNullable<BatchExecutor['commitInterim']>>>;
    try { r = await ex.call(this.d.executor, { job, checkpoint, holder, budget }); } catch (e) { r = { kind: 'FAILED', code: String((e as { code?: unknown })?.code ?? 'INTERIM_ERROR').slice(0, 60) }; }
    if (r.kind === 'SKIPPED' && r.code !== 'NO_TIME') return;   // disabled / nothing sealed are the normal states; only a skip because the time ran short is something the administrator should be able to see
    const now = msOf(this.d.clock);
    if (r.kind === 'SKIPPED') {
      const sk: AuditEvent = { eventId: `evt_${sha256Hex(`${job.jobId}|first-slice|skipped|${r.code}|${checkpoint.checkpointHash}`).slice(0, 32)}`, occurredAtUtc: new Date(now).toISOString(), kind: 'FIRST_SLICE_SKIPPED', actor: NO_ACTOR, capability: 'COLLECT', outcome: 'FAILED', subjectRef: job.jobId, evidenceContentHash: null, reasonCode: 'NO_TIME' };   // the early result was NOT produced (outcome FAILED, reason NO_TIME); the job itself is unaffected
      audit.push(sk);
      if (this.d.emitAudit) await this.d.emitAudit(sk);
      return;
    }
    const e: AuditEvent = { eventId: `evt_${sha256Hex(`${job.jobId}|first-slice|${r.runId ?? r.code ?? ''}|${r.kind}`).slice(0, 32)}`, occurredAtUtc: new Date(now).toISOString(), kind: r.kind === 'COMMITTED' ? 'FIRST_SLICE_PUBLISHED' : 'FIRST_SLICE_FAILED', actor: NO_ACTOR, capability: 'COLLECT', outcome: r.kind === 'COMMITTED' ? 'ALLOWED' : 'FAILED', subjectRef: r.runId ?? job.jobId, evidenceContentHash: null, reasonCode: r.kind === 'COMMITTED' ? (r.datasets ?? []).join(',').slice(0, 100) : (r.code ?? null) };
    audit.push(e);
    if (this.d.emitAudit) await this.d.emitAudit(e);
  }

  /** After WAIT_QUOTA or RETRY: a terminal escalation finishes the job; otherwise release the slot and push one delayed wake-up. */
  private async afterParked(job: JobRecord, execGeneration: number, batches: number, audit: AuditEvent[], parked: 'WAITING_QUOTA' | 'RETRYING'): Promise<RunReport> {
    if (isTerminalState(job.state)) { await this.finishTerminal(job, execGeneration); return { outcome: this.outcomeOf(job), jobId: job.jobId, batches, audit, detail: job.terminalReason ?? undefined }; }
    await updateControl(this.d.store, c => releaseExec(c, this.d.holderId, execGeneration));
    await this.push(wakeFor(job), wakeDelaySeconds(job.resumeAfterMs, msOf(this.d.clock), this.d.limits));
    return { outcome: parked, jobId: job.jobId, batches, audit };
  }

  private async commitStep(job: JobRecord, holder: HolderRef, execGeneration: number, batches: number, audit: AuditEvent[]): Promise<RunReport> {
    const completeness = deriveRunCompleteness(job);
    const done = await this.d.executor.commitRun({ job, holder });
    if (done.kind === 'WAIT') {
      // the final check is resumable: it ran out of this minute's storage units, kept its position in the store and continues from there (our own pause, not a Jira quota wait)
      const w = await this.applyTransition(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: done.resumeAfterMs, reasonCode: done.reason, checkpoint: job.checkpoint, nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
      if (!w.applied) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit };
      return this.afterParked(w.job, execGeneration, batches, audit, 'WAITING_QUOTA');
    }
    if (done.kind === 'FAIL') {
      const f = await this.applyTransition(job, { type: 'FAIL', holder, errorCode: done.code, nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
      if (!f.applied) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit };
      await this.finishTerminal(f.job, execGeneration);
      return { outcome: this.outcomeOf(f.job), jobId: job.jobId, batches, audit, detail: done.code };
    }
    const c = await this.applyTransition(job, { type: 'COMMIT', holder, completeness, nowMs: msOf(this.d.clock), expectedSeq: job.seq }, audit);
    if (!c.applied) return { outcome: 'LOST_LEASE', jobId: job.jobId, batches, audit, detail: c.result.status === 'REFUSED' ? c.result.code : 'REPLAY' };
    await this.finishTerminal(c.job, execGeneration);
    return { outcome: 'COMMITTED', jobId: job.jobId, batches, audit, detail: completeness };
  }

  private async shouldAbandon(job: JobRecord): Promise<'KILL_SWITCH' | 'DELETION' | null> {
    const f = await this.d.flags();
    if (!f.collectionEnabled || (job.contextKind === 'SCHEDULED_APP' && !f.scheduleEnabled)) return 'KILL_SWITCH';
    if (await this.d.deletionInProgress()) return 'DELETION';
    return null;
  }
}

// ---- pump ----------------------------------------------------------------------------------------------------------------------------------------

export interface PumpDeps { readonly store: JobStore; readonly clock: Clock; readonly queue: QueueAdapter; readonly limits: CollectionPlatformLimits; emitAudit?(e: AuditEvent): Promise<void> }
export interface PumpReport { readonly woken: number; readonly expired: number; readonly audit: AuditEvent[]; /** Stored job records that fail validation (operator visibility). */ readonly corrupt: string[] }

/** The hourly pump (SCALE 1.11 option D safety net): wake due or stalled jobs, expire jobs past their deadline. Reads job records only. */
export async function runPump(d: PumpDeps): Promise<PumpReport> {
  const now = msOf(d.clock);
  const jobs = await d.store.listActiveJobs(200);
  const actions = planPump(jobs, now, 50);
  const audit: AuditEvent[] = [];
  const events: WakeEvent[] = [];
  let expired = 0;
  for (const a of actions) {
    if (a.type === 'WAKE') { events.push(a.event); continue; }
    const job = await d.store.getJob(a.jobId);
    if (job === null) continue;
    const r = transitionJob(job, { type: 'EXPIRE', nowMs: now, expectedSeq: job.seq });
    if (r.status !== 'APPLIED') continue;
    const cas = await d.store.casJob(job.seq, r.job);
    if (!cas.ok) continue;
    audit.push(r.audit); expired++;
    if (d.emitAudit) await d.emitAudit(r.audit);
    await releaseActiveSlot(d.store, r.job);
  }
  for (let i = 0; i < events.length; i += d.limits.queueEventsPerPush) await d.queue.push(events.slice(i, i + d.limits.queueEventsPerPush));
  await healControl(d.store, msOf(d.clock));
  return { woken: events.length, expired, audit, corrupt: await d.store.listCorruptJobIds(50) };
}


/**
 * Self-healing of the control record (the pump runs it every hour): an active-slot claim or an execution slot that points at a job which is missing, terminal or
 * CORRUPT can never be released by that job any more (the invocation died between the terminal write and the release). They are released here, each with a
 * compare-and-set, so a crash at that exact point never leaves the installation waiting for a stale lease or a dangling claim.
 */
export async function healControl(store: JobStore, nowMs: number): Promise<{ releasedActive: number; releasedExec: boolean }> {
  for (let i = 0; i < 4; i++) {
    const c = await store.getControl();
    const active: Array<{ kind: 'ADMIN_INITIATED' | 'SCHEDULED_APP'; jobId: string }> = [];
    for (const kind of ['ADMIN_INITIATED', 'SCHEDULED_APP'] as const) {
      const id = c.active[kind];
      if (id === null) continue;
      const j = await store.inspectJob(id);
      if (j.status === 'CORRUPT' ? unreadableIsDead(j, id, c, nowMs) : j.status !== 'OK' || isTerminalState((j.job as JobRecord).state)) active.push({ kind, jobId: id });
    }
    let exec: { holderId: string; generation: number } | null = null;
    if (c.exec) {
      const j = await store.inspectJob(c.exec.jobId);
      if (j.status === 'CORRUPT' ? unreadableIsDead(j, c.exec.jobId, c, nowMs) : j.status !== 'OK' || isTerminalState((j.job as JobRecord).state)) exec = { holderId: c.exec.holderId, generation: c.exec.generation };
    }
    if (active.length === 0 && exec === null) return { releasedActive: 0, releasedExec: false };
    const r = releaseStale(c, { active, exec });
    if (r.ok && r.control !== c && (await store.casControl(c.version, r.control as InstallationControl)).ok) return { releasedActive: active.length, releasedExec: exec !== null };
  }
  throw new Error('RUNNER_CONTROL_CONTENTION');
}
