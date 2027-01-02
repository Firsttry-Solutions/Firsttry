/**
 * Pure transition function of the collection job state machine (SCALE 1.2). No I/O, no clock, no randomness: the caller supplies `nowMs`, the expected `seq`
 * and, for lease-bound commands, the fencing token it was issued. The result is a NEW record; the store persists it with a compare-and-set on `seq`.
 *
 *   QUEUED -> RUNNING -> CHECKPOINTED -> RUNNING ...      (ACQUIRE / CHECKPOINT)
 *   RUNNING -> WAITING_QUOTA | RETRYING                   (WAIT_QUOTA / RETRY; resume only when due)
 *   RUNNING -> COMMITTED | PARTIAL | FAILED               (COMMIT / FAIL / escalation)
 *   any non-terminal -> ABANDONED                         (ABANDON: kill switch, deletion, supersede, expiry; no lease needed)
 *   PARTIAL -> COMMITTED | ABANDONED                      (RESOLVE_PARTIAL only: the explicit decision; PARTIAL is terminal for COLLECTION: no ACQUIRE, no RETRY)
 *
 * Guarantees (each pinned by a test):
 *   - Fencing: every lease-bound command must carry (holderId, generation) equal to the job's current lease; a stale holder is FENCED_OUT. A takeover of an
 *     expired lease increments the generation, so the old holder's next write fails.
 *   - Duplicate-command protection: the ids of the last commands are kept on the record; replaying an applied command is a REPLAY (no change). A different
 *     command with the same expected seq is STALE_SEQ (it lost the race).
 *   - Terminal states never change (except RESOLVE_PARTIAL), whatever arrives late.
 *   - Clock regression: a command whose time is more than the tolerance behind the record's last update is refused; inside the tolerance time is clamped
 *     (`max(now, updatedAt)`) so no timestamp, lease expiry or deadline goes backwards.
 *   - Escalation never loops: attempts, waits and the deadline end in PARTIAL (something sealed) or FAILED (nothing sealed).
 *   - A COMMIT cannot claim more completeness than the checkpoint proves (`deriveRunCompleteness`).
 * Every APPLIED transition returns an AuditEvent value; refusals return a code and change nothing.
 */
import { cloneJson, contentHashOf, deepFreeze, sha256Hex } from '../canonical';
import { NO_ACTOR } from '../actorRef';
import type { AuditEvent, AuthDecision, JobStateName } from '../sharedContracts';
import type { ActorRef } from '../actorRef';
import { checkProgression, checkpointFinished, validateCheckpoint, type Checkpoint } from './checkpoint';
import { COLLECTION_POLICY, utcHourKey } from './policy';
import { ABANDON_REASONS, isTerminalState, sealedCount, validateJobRecord, type AbandonReason, type JobRecord } from './jobModel';

export interface HolderRef { readonly holderId: string; readonly generation: number }
interface Base { readonly nowMs: number; readonly expectedSeq: number; readonly actor?: ActorRef }
export type JobCommand =
  | (Base & { readonly type: 'ACQUIRE'; readonly holderId: string; readonly leaseMs?: number })
  | (Base & { readonly type: 'CHECKPOINT'; readonly holder: HolderRef; readonly checkpoint: Checkpoint; readonly continue: boolean; readonly points?: number; readonly storeRefused?: boolean })
  | (Base & { readonly type: 'WAIT_QUOTA'; readonly holder: HolderRef; readonly resumeAfterMs: number; readonly reasonCode: string; readonly checkpoint?: Checkpoint; readonly points?: number })
  | (Base & { readonly type: 'RETRY'; readonly holder: HolderRef; readonly resumeAfterMs: number; readonly errorCode: string; readonly checkpoint?: Checkpoint; readonly points?: number })
  | (Base & { readonly type: 'FAIL'; readonly holder: HolderRef; readonly errorCode: string; readonly checkpoint?: Checkpoint })
  | (Base & { readonly type: 'COMMIT'; readonly holder: HolderRef; readonly completeness: 'COMPLETE' | 'PARTIAL' })
  | (Base & { readonly type: 'ABANDON'; readonly reason: AbandonReason; readonly auth?: AuthDecision })
  | (Base & { readonly type: 'EXPIRE' })
  | (Base & { readonly type: 'RESOLVE_PARTIAL'; readonly decision: 'COMMIT_PARTIAL' | 'ABANDON'; readonly auth?: AuthDecision });
export type JobCommandType = JobCommand['type'];

export type RefusalCode =
  | 'INVALID_COMMAND' | 'JOB_INVALID' | 'STALE_SEQ' | 'FENCED_OUT' | 'LEASE_EXPIRED' | 'LEASE_HELD' | 'NOT_DUE' | 'TERMINAL' | 'ILLEGAL_TRANSITION'
  | 'CLOCK_REGRESSION' | 'CHECKPOINT_INVALID' | 'CHECKPOINT_REGRESSION' | 'COMPLETENESS_MISMATCH' | 'NOTHING_SEALED' | 'NOT_EXPIRED' | 'UNAUTHORISED' | 'DATASETS_UNFINISHED';
export type TransitionResult =
  | { readonly status: 'APPLIED'; readonly job: JobRecord; readonly audit: AuditEvent }
  | { readonly status: 'REPLAY'; readonly job: JobRecord }
  | { readonly status: 'REFUSED'; readonly code: RefusalCode; readonly detail?: string };

const refuse = (code: RefusalCode, detail?: string): TransitionResult => ({ status: 'REFUSED', code, ...(detail ? { detail } : {}) });
const CODE_RE = /^[A-Z0-9_:]{1,100}$/;
const HOLDER_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const isMs = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;

/** Id of a command for duplicate protection: deterministic over everything that defines the command except time. */
export function commandIdOf(job: Pick<JobRecord, 'jobId'>, cmd: JobCommand): string {
  // Tolerant on purpose: this runs BEFORE the command is validated (replay detection), so hostile shapes must produce a harmless id, never an exception.
  const n = (x: unknown): string | number | boolean | null => (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? x : null);
  const c = cmd as unknown as Record<string, unknown>;
  const holder = c.holder && typeof c.holder === 'object' ? (c.holder as Record<string, unknown>) : null;
  const cp = c.checkpoint && typeof c.checkpoint === 'object' ? (c.checkpoint as Record<string, unknown>) : null;
  const extra = { holderId: n(c.holderId), holder: n(holder?.holderId), generation: n(holder?.generation), cp: n(cp?.checkpointHash), cont: n(c.continue), resume: n(c.resumeAfterMs), code: n(c.errorCode), completeness: n(c.completeness), reason: n(c.reason), decision: n(c.decision) };
  return contentHashOf({ jobId: job.jobId, type: n(c.type), expectedSeq: n(c.expectedSeq), extra }).slice(0, 32);
}

/** What the run's completeness is, as proven by the checkpoint alone: COMPLETE only when every planned dataset is SEALED with COMPLETE coverage and nothing was left un-attempted. */
export function deriveRunCompleteness(job: JobRecord): 'COMPLETE' | 'PARTIAL' {
  if (job.plan.notAttempted.length > 0) return 'PARTIAL';
  const planned = job.plan.datasets;
  if (planned.length === 0) return 'PARTIAL';
  return planned.every(k => { const p = job.checkpoint.datasets[k]; return !!p && p.status === 'SEALED' && p.coverageState === 'COMPLETE' && p.anomaly === null; }) ? 'COMPLETE' : 'PARTIAL';
}

const finishReason = (job: JobRecord): { state: JobStateName; reason: string } => (sealedCount(job) > 0 ? { state: 'PARTIAL', reason: '' } : { state: 'FAILED', reason: '' });


/**
 * The ABSOLUTE deadline of a job, computed from its creation time and the policy alone (never from the stored, movable `deadlineAtMs`): an administrator FULL job can never run past
 * createdAt + fullMaxTotalMs, whatever its stored rolling deadline says. Every deadline decision below uses `deadlineOf` = the earlier of the two.
 */
export const absoluteDeadlineMs = (job: JobRecord): number => (job.collectionKind === 'FULL' && job.contextKind === 'ADMIN_INITIATED' ? job.createdAtMs + COLLECTION_POLICY.fullMaxTotalMs : job.deadlineAtMs);
export const deadlineOf = (job: JobRecord): number => Math.min(job.deadlineAtMs, absoluteDeadlineMs(job));
/**
 * MEANINGFUL progress for the rolling deadline: more records or more saved pieces or more sealed datasets than before. A checkpoint that only moves a counter or the batch number (an empty page, a
 * wait, a listing restart that resets the dataset) does NOT extend the deadline. Failed datasets count as ended work (a dataset reaching FAILED is a decision, not progress), so they are excluded.
 */
export function progressMeasure(cp: { datasets: Record<string, { status: string; recordsCollected: number; chunksWritten: number }> }): number {
  let m = 0;
  for (const d of Object.values(cp.datasets)) m += (d.status === 'FAILED' ? 0 : d.recordsCollected + d.chunksWritten) + (d.status === 'SEALED' ? 1_000_000 : 0);
  return m;
}

function build(job: JobRecord, cmd: JobCommand, effNow: number, patch: Partial<JobRecord>, auditKind: string, reasonCode: string | null, capability: AuditEvent['capability'] = null): TransitionResult {
  const ring = [...job.appliedCommands, commandIdOf(job, cmd)].slice(-COLLECTION_POLICY.appliedCommandRing);
  // Administrator FULL jobs have a rolling deadline: progress moves it forward (see COLLECTION_POLICY.fullNoProgressMs). Never moved backwards.
  const rolling = job.collectionKind === 'FULL' && job.contextKind === 'ADMIN_INITIATED' && typeof patch.lastProgressAtMs === 'number' && patch.lastProgressAtMs > job.lastProgressAtMs && patch.checkpoint !== undefined && progressMeasure(patch.checkpoint) > progressMeasure(job.checkpoint);
  const next = { ...job, ...patch, ...(rolling ? { deadlineAtMs: Math.min(absoluteDeadlineMs(job), Math.max(job.deadlineAtMs, (patch.lastProgressAtMs as number) + COLLECTION_POLICY.fullNoProgressMs)) } : {}), seq: job.seq + 1, updatedAtMs: effNow, appliedCommands: ring };
  // the run of refusals of our own store: set by the first STORE_REFUSED wait (or the short first yield), kept while it goes on, cleared by progress, a retry and any other wait
  const progressedNow = typeof patch.lastProgressAtMs === 'number' && patch.lastProgressAtMs > job.lastProgressAtMs;
  const since: number | null = cmd.type === 'WAIT_QUOTA' ? (cmd.reasonCode === 'STORE_REFUSED' ? (job.storeRefusedSinceMs ?? effNow) : null)
    : cmd.type === 'RETRY' ? null : cmd.type === 'CHECKPOINT' && cmd.storeRefused === true ? (job.storeRefusedSinceMs ?? effNow) : progressedNow ? null : (job.storeRefusedSinceMs ?? null);
  const nextRec = next as { storeRefusedSinceMs?: number }; if (since === null) delete nextRec.storeRefusedSinceMs; else nextRec.storeRefusedSinceMs = since;
  const v = validateJobRecord(next);
  if (!v.ok) return refuse('JOB_INVALID', (v.errors ?? [])[0]);
  const eventId = `evt_${sha256Hex(`${job.jobId}|${next.seq}|${auditKind}`).slice(0, 32)}`;
  const audit: AuditEvent = {
    eventId, occurredAtUtc: new Date(effNow).toISOString(), kind: auditKind, actor: (cmd.actor ?? NO_ACTOR) as ActorRef, capability,
    outcome: 'ALLOWED', subjectRef: job.jobId, evidenceContentHash: null, reasonCode,
  };
  return { status: 'APPLIED', job: v.value, audit };
}

function pointsPatch(job: JobRecord, points: number | undefined, effNow: number): Partial<JobRecord> {
  if (!points) return {};
  const key = utcHourKey(effNow);
  const merged: Record<string, number> = { ...job.pointsByWindow, [key]: (job.pointsByWindow[key] ?? 0) + points };
  const keys = Object.keys(merged).sort().slice(-6);
  return { pointsByWindow: Object.fromEntries(keys.map(k => [k, merged[k]])) };
}

/** Terminal escalation target for a job that cannot continue: PARTIAL when something was sealed, otherwise FAILED. */
function escalate(job: JobRecord, cmd: JobCommand, effNow: number, reason: string, extra: Partial<JobRecord> = {}): TransitionResult {
  const t = finishReason(job);
  return build(job, cmd, effNow, { state: t.state, lease: null, resumeAfterMs: null, terminalReason: reason, lastErrorCode: reason, ...extra }, `JOB_${t.state}`, reason);
}

function checkHolder(job: JobRecord, h: HolderRef | undefined, effNow: number): RefusalCode | null {
  if (!h || typeof h.holderId !== 'string' || !HOLDER_RE.test(h.holderId) || !Number.isInteger(h.generation) || h.generation < 1) return 'INVALID_COMMAND';
  if (job.state !== 'RUNNING' || !job.lease) return 'FENCED_OUT';
  if (job.lease.holderId !== h.holderId || job.lease.generation !== h.generation || job.leaseGeneration !== h.generation) return 'FENCED_OUT';
  if (effNow > job.lease.expiresAtMs) return 'LEASE_EXPIRED';
  return null;
}

function checkCheckpoint(job: JobRecord, cp: Checkpoint | undefined): { code: RefusalCode; detail: string } | null {
  if (cp === undefined) return null;
  const v = validateCheckpoint(cp);
  if (!v.ok) return { code: 'CHECKPOINT_INVALID', detail: (v.errors ?? [])[0] };
  // The very same checkpoint again (a yield without a new batch) is not a progression and not a regression.
  if (v.value.checkpointHash === job.checkpoint.checkpointHash) return null;
  const prob = checkProgression(job.checkpoint, v.value);
  if (prob.length > 0) return { code: 'CHECKPOINT_REGRESSION', detail: prob[0] };
  return null;
}

/** The transition function. Never throws for hostile input: every problem is a REFUSED value. */
export function transitionJob(jobIn: unknown, cmdIn: unknown): TransitionResult {
  const jv = validateJobRecord(jobIn);
  if (!jv.ok) return refuse('JOB_INVALID', (jv.errors ?? [])[0]);
  const job = jv.value;
  const cmd = cmdIn as JobCommand;
  if (!cmd || typeof cmd !== 'object' || !isMs(cmd.nowMs) || !isMs(cmd.expectedSeq)) return refuse('INVALID_COMMAND');
  const types: JobCommandType[] = ['ACQUIRE', 'CHECKPOINT', 'WAIT_QUOTA', 'RETRY', 'FAIL', 'COMMIT', 'ABANDON', 'EXPIRE', 'RESOLVE_PARTIAL'];
  if (!types.includes(cmd.type)) return refuse('INVALID_COMMAND');

  if (job.appliedCommands.includes(commandIdOf(job, cmd))) return { status: 'REPLAY', job };

  if (cmd.type === 'RESOLVE_PARTIAL') return resolvePartial(job, cmd);
  if (isTerminalState(job.state)) return refuse('TERMINAL', job.state);
  if (cmd.expectedSeq !== job.seq) return refuse('STALE_SEQ');
  if (cmd.nowMs < job.updatedAtMs - COLLECTION_POLICY.clockSkewToleranceMs) return refuse('CLOCK_REGRESSION');
  const effNow = Math.max(cmd.nowMs, job.updatedAtMs);

  switch (cmd.type) {
    case 'ACQUIRE': return acquire(job, cmd, effNow);
    case 'CHECKPOINT': return checkpointCmd(job, cmd, effNow);
    case 'WAIT_QUOTA': return waitQuota(job, cmd, effNow);
    case 'RETRY': return retry(job, cmd, effNow);
    case 'FAIL': return failCmd(job, cmd, effNow);
    case 'COMMIT': return commit(job, cmd, effNow);
    case 'ABANDON': return abandon(job, cmd, effNow);
    case 'EXPIRE': return expire(job, cmd, effNow);
    default: return refuse('INVALID_COMMAND');
  }
}

function acquire(job: JobRecord, cmd: Extract<JobCommand, { type: 'ACQUIRE' }>, effNow: number): TransitionResult {
  if (typeof cmd.holderId !== 'string' || !HOLDER_RE.test(cmd.holderId)) return refuse('INVALID_COMMAND');
  const leaseMs = cmd.leaseMs ?? COLLECTION_POLICY.leaseMs;
  if (!isMs(leaseMs) || leaseMs < 1_000 || leaseMs > COLLECTION_POLICY.leaseMs) return refuse('INVALID_COMMAND', 'LEASE_MS');
  let takeover = false;
  if (job.state === 'RUNNING') {
    if (job.lease && effNow <= job.lease.expiresAtMs) return refuse('LEASE_HELD');
    takeover = true;
  } else if (job.state === 'WAITING_QUOTA' || job.state === 'RETRYING' || job.state === 'QUEUED') {
    // QUEUED may carry a start time (hashed start jitter of a scheduled job); WAITING_QUOTA and RETRYING always do.
    if (job.resumeAfterMs !== null && effNow < job.resumeAfterMs) return refuse('NOT_DUE');
  } else if (job.state !== 'CHECKPOINTED') return refuse('ILLEGAL_TRANSITION', job.state);
  if (effNow >= deadlineOf(job)) return escalate(job, cmd, effNow, 'DEADLINE_EXCEEDED');
  // An interrupted holder (takeover) counts as a failed attempt: a batch that always kills its invocation must exhaust the attempt budget, not loop forever.
  const attempts = job.attempts + (takeover ? 1 : 0);
  if (attempts > COLLECTION_POLICY.maxJobAttempts) return escalate(job, cmd, effNow, 'ATTEMPTS_EXHAUSTED', { attempts, takeovers: job.takeovers + 1 });
  const generation = job.leaseGeneration + 1;
  return build(job, cmd, effNow, {
    state: 'RUNNING', lease: { holderId: cmd.holderId, generation, expiresAtMs: effNow + leaseMs }, leaseGeneration: generation, resumeAfterMs: null,
    attempts, takeovers: job.takeovers + (takeover ? 1 : 0), lastErrorCode: takeover ? 'LEASE_TAKEN_OVER' : job.lastErrorCode,
  }, takeover ? 'JOB_TAKEOVER' : 'JOB_ACQUIRE', takeover ? 'LEASE_EXPIRED_TAKEOVER' : null, 'COLLECT');
}

function checkpointCmd(job: JobRecord, cmd: Extract<JobCommand, { type: 'CHECKPOINT' }>, effNow: number): TransitionResult {
  const denied = checkHolder(job, cmd.holder, effNow);
  if (denied) return refuse(denied);
  if (!cmd.checkpoint || typeof cmd.continue !== 'boolean') return refuse('INVALID_COMMAND');
  if (cmd.points !== undefined && !isMs(cmd.points)) return refuse('INVALID_COMMAND', 'POINTS');
  const bad = checkCheckpoint(job, cmd.checkpoint);
  if (bad) return refuse(bad.code, bad.detail);
  const progressed = cmd.checkpoint.checkpointHash !== job.checkpoint.checkpointHash;
  const common: Partial<JobRecord> = { checkpoint: cloneJson(cmd.checkpoint), lastProgressAtMs: progressed ? effNow : job.lastProgressAtMs, ...pointsPatch(job, cmd.points, effNow) };
  if (cmd.continue) {
    return build(job, cmd, effNow, { ...common, lease: { holderId: cmd.holder.holderId, generation: cmd.holder.generation, expiresAtMs: Math.max((job.lease as { expiresAtMs: number }).expiresAtMs, effNow + COLLECTION_POLICY.leaseMs) } }, 'JOB_CHECKPOINT_RENEW', null, 'COLLECT');
  }
  return build(job, cmd, effNow, { ...common, state: 'CHECKPOINTED', lease: null, chainPushes: job.chainPushes + 1 }, 'JOB_CHECKPOINT', null, 'COLLECT');
}

function waitQuota(job: JobRecord, cmd: Extract<JobCommand, { type: 'WAIT_QUOTA' }>, effNow: number): TransitionResult {
  const denied = checkHolder(job, cmd.holder, effNow);
  if (denied) return refuse(denied);
  if (!isMs(cmd.resumeAfterMs) || cmd.resumeAfterMs < effNow || typeof cmd.reasonCode !== 'string' || !CODE_RE.test(cmd.reasonCode)) return refuse('INVALID_COMMAND');
  if (cmd.points !== undefined && !isMs(cmd.points)) return refuse('INVALID_COMMAND', 'POINTS');
  const bad = checkCheckpoint(job, cmd.checkpoint);
  if (bad) return refuse(bad.code, bad.detail);
  const withCp: JobRecord = cmd.checkpoint ? { ...job, checkpoint: cloneJson(cmd.checkpoint), ...pointsPatch(job, cmd.points, effNow) } : { ...job, ...pointsPatch(job, cmd.points, effNow) };
  const patchBase: Partial<JobRecord> = { checkpoint: withCp.checkpoint, pointsByWindow: withCp.pointsByWindow, lastProgressAtMs: cmd.checkpoint && cmd.checkpoint.checkpointHash !== job.checkpoint.checkpointHash ? effNow : job.lastProgressAtMs };
  if (effNow >= deadlineOf(job) || cmd.resumeAfterMs >= deadlineOf(job)) return escalate(withCp, cmd, effNow, 'DEADLINE_EXCEEDED', patchBase);
  // A pause for OUR storage read budget (KV_READ_BUDGET) is not a quota wait: it never uses up the job's allowed waits (the deadline and the no-progress limit still end the job).
  const ownBudgetPause = cmd.reasonCode === 'KV_READ_BUDGET' || cmd.reasonCode === 'STORE_REFUSED';   // neither is a Jira quota wait: it uses up no allowed wait (the deadline and the no-progress limit still end the job)
  if (!ownBudgetPause && job.waits + 1 > (job.collectionKind === 'FULL' && job.contextKind === 'ADMIN_INITIATED' ? COLLECTION_POLICY.maxWaitsFull : COLLECTION_POLICY.maxWaits)) return escalate(withCp, cmd, effNow, 'MAX_WAITS_EXCEEDED', patchBase);
  return build(job, cmd, effNow, { ...patchBase, state: 'WAITING_QUOTA', lease: null, resumeAfterMs: cmd.resumeAfterMs, waits: ownBudgetPause ? job.waits : job.waits + 1, lastErrorCode: cmd.reasonCode, chainPushes: job.chainPushes + 1 }, 'JOB_WAIT_QUOTA', cmd.reasonCode, 'COLLECT');
}

function retry(job: JobRecord, cmd: Extract<JobCommand, { type: 'RETRY' }>, effNow: number): TransitionResult {
  const denied = checkHolder(job, cmd.holder, effNow);
  if (denied) return refuse(denied);
  if (!isMs(cmd.resumeAfterMs) || cmd.resumeAfterMs < effNow || typeof cmd.errorCode !== 'string' || !CODE_RE.test(cmd.errorCode)) return refuse('INVALID_COMMAND');
  if (cmd.points !== undefined && !isMs(cmd.points)) return refuse('INVALID_COMMAND', 'POINTS');
  const bad = checkCheckpoint(job, cmd.checkpoint);
  if (bad) return refuse(bad.code, bad.detail);
  const withCp: JobRecord = cmd.checkpoint ? { ...job, checkpoint: cloneJson(cmd.checkpoint), ...pointsPatch(job, cmd.points, effNow) } : { ...job, ...pointsPatch(job, cmd.points, effNow) };
  const patchBase: Partial<JobRecord> = { checkpoint: withCp.checkpoint, pointsByWindow: withCp.pointsByWindow, attempts: job.attempts + 1, lastProgressAtMs: cmd.checkpoint && cmd.checkpoint.checkpointHash !== job.checkpoint.checkpointHash ? effNow : job.lastProgressAtMs };
  if (job.attempts + 1 > COLLECTION_POLICY.maxJobAttempts) return escalate(withCp, cmd, effNow, 'ATTEMPTS_EXHAUSTED', patchBase);
  if (effNow >= deadlineOf(job) || cmd.resumeAfterMs >= deadlineOf(job)) return escalate(withCp, cmd, effNow, 'DEADLINE_EXCEEDED', patchBase);
  return build(job, cmd, effNow, { ...patchBase, state: 'RETRYING', lease: null, resumeAfterMs: cmd.resumeAfterMs, lastErrorCode: cmd.errorCode, chainPushes: job.chainPushes + 1 }, 'JOB_RETRY', cmd.errorCode, 'COLLECT');
}

function failCmd(job: JobRecord, cmd: Extract<JobCommand, { type: 'FAIL' }>, effNow: number): TransitionResult {
  const denied = checkHolder(job, cmd.holder, effNow);
  if (denied) return refuse(denied);
  if (typeof cmd.errorCode !== 'string' || !CODE_RE.test(cmd.errorCode)) return refuse('INVALID_COMMAND');
  const bad = checkCheckpoint(job, cmd.checkpoint);
  if (bad) return refuse(bad.code, bad.detail);
  const withCp: JobRecord = cmd.checkpoint ? { ...job, checkpoint: cloneJson(cmd.checkpoint) } : job;
  const patch: Partial<JobRecord> = { checkpoint: withCp.checkpoint };
  // An integrity failure leaves nothing trustworthy, whatever was sealed before it.
  if (cmd.errorCode === 'INTEGRITY_FAILURE') return build(job, cmd, effNow, { ...patch, state: 'FAILED', lease: null, resumeAfterMs: null, terminalReason: 'INTEGRITY_FAILURE', lastErrorCode: cmd.errorCode }, 'JOB_FAILED', 'INTEGRITY_FAILURE', 'COLLECT');
  return escalate(withCp, cmd, effNow, sealedCount(withCp) > 0 ? 'NON_RETRYABLE_ERROR' : 'NOTHING_SEALED', { ...patch, lastErrorCode: cmd.errorCode });
}

function commit(job: JobRecord, cmd: Extract<JobCommand, { type: 'COMMIT' }>, effNow: number): TransitionResult {
  const denied = checkHolder(job, cmd.holder, effNow);
  if (denied) return refuse(denied);
  if (cmd.completeness !== 'COMPLETE' && cmd.completeness !== 'PARTIAL') return refuse('INVALID_COMMAND');
  if (!checkpointFinished(job.checkpoint)) return refuse('DATASETS_UNFINISHED');
  if (sealedCount(job) === 0) return refuse('NOTHING_SEALED');
  if (cmd.completeness !== deriveRunCompleteness(job)) return refuse('COMPLETENESS_MISMATCH', deriveRunCompleteness(job));
  return build(job, cmd, effNow, { state: 'COMMITTED', lease: null, resumeAfterMs: null, terminalReason: cmd.completeness === 'COMPLETE' ? 'COMPLETE' : 'PARTIAL_COMMITTED' }, 'JOB_COMMITTED', cmd.completeness, 'COLLECT');
}

function abandon(job: JobRecord, cmd: Extract<JobCommand, { type: 'ABANDON' }>, effNow: number): TransitionResult {
  if (!ABANDON_REASONS.includes(cmd.reason)) return refuse('INVALID_COMMAND');
  if (cmd.reason === 'ADMINISTRATOR' && !(cmd.auth && cmd.auth.allow === true && cmd.auth.capability === 'COLLECT')) return refuse('UNAUTHORISED');
  return build(job, cmd, effNow, { state: 'ABANDONED', lease: null, resumeAfterMs: null, terminalReason: cmd.reason }, 'JOB_ABANDONED', cmd.reason, cmd.reason === 'ADMINISTRATOR' ? 'COLLECT' : null);
}

function expire(job: JobRecord, cmd: Extract<JobCommand, { type: 'EXPIRE' }>, effNow: number): TransitionResult {
  if (effNow < deadlineOf(job)) return refuse('NOT_EXPIRED');
  if (job.state === 'RUNNING' && job.lease && effNow <= job.lease.expiresAtMs) return refuse('LEASE_HELD');
  if (sealedCount(job) === 0 && job.state === 'QUEUED') return build(job, cmd, effNow, { state: 'ABANDONED', lease: null, resumeAfterMs: null, terminalReason: 'EXPIRED' }, 'JOB_ABANDONED', 'EXPIRED');
  return escalate(job, cmd, effNow, 'DEADLINE_EXCEEDED');
}

function resolvePartial(job: JobRecord, cmd: Extract<JobCommand, { type: 'RESOLVE_PARTIAL' }>): TransitionResult {
  if (job.state !== 'PARTIAL') return isTerminalState(job.state) ? refuse('TERMINAL', job.state) : refuse('ILLEGAL_TRANSITION', job.state);
  if (cmd.decision !== 'COMMIT_PARTIAL' && cmd.decision !== 'ABANDON') return refuse('INVALID_COMMAND');
  if (cmd.expectedSeq !== job.seq) return refuse('STALE_SEQ');
  if (cmd.nowMs < job.updatedAtMs - COLLECTION_POLICY.clockSkewToleranceMs) return refuse('CLOCK_REGRESSION');
  const effNow = Math.max(cmd.nowMs, job.updatedAtMs);
  // A manual job's partial result is offered to the administrator: the decision needs a server-side ALLOW for COLLECT. A scheduled job has no user: the system decides.
  if (job.contextKind === 'ADMIN_INITIATED' && !(cmd.auth && cmd.auth.allow === true && cmd.auth.capability === 'COLLECT')) return refuse('UNAUTHORISED');
  if (cmd.decision === 'COMMIT_PARTIAL') {
    if (sealedCount(job) === 0) return refuse('NOTHING_SEALED');
    return build(job, cmd, effNow, { state: 'COMMITTED', terminalReason: 'PARTIAL_COMMITTED' }, 'JOB_PARTIAL_COMMITTED', 'PARTIAL_COMMITTED', 'COLLECT');
  }
  return build(job, cmd, effNow, { state: 'ABANDONED', terminalReason: 'ADMINISTRATOR' }, 'JOB_ABANDONED', 'ADMINISTRATOR', 'COLLECT');
}

/** Frozen view helper for tests and callers: the fencing token a holder must present after a successful ACQUIRE. */
export const holderOf = (job: JobRecord): HolderRef | null => (job.lease ? deepFreeze({ holderId: job.lease.holderId, generation: job.lease.generation }) : null);

