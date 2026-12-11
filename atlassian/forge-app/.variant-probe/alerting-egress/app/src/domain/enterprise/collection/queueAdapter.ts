/**
 * Queue seam (SCALE 1.1 and 1.11). A queue event is a WAKE-UP, never a unit of truth: the durable job record decides everything.
 *
 *  - QueueAdapter: push events with an optional delay. The platform delivers AT LEAST ONCE, in no guaranteed order, possibly late or never. A concrete adapter
 *    (Forge `Queue`) is wired by the integration owner; the harness-backed fake lives with the tests (tests/domain/enterprise/lane2/support).
 *  - WakeEvent carries ONLY ids and counters (`jobId, seq, lineageId, kind, hop`), never Jira data or personal data.
 *  - classifyWake: what a consumer does with a delivered event. A duplicate, stale, late or reordered event is DROPPED or harmless (the CAS on the job record is
 *    the final arbiter); an early event is re-pushed with a bounded delay; after `maxChainPushes` hops the chain stops and the hourly pump takes over.
 *  - planPump: the hourly safety net. It finds due or stalled jobs and expired leases and says which wake-up to push and which jobs to expire. It reads job
 *    records only (no Jira read), so a lost event delays a job but never strands it.
 */
import { cloneJson, deepFreeze, fail, type Validation } from '../canonical';
import { COLLECTION_POLICY, type CollectionPlatformLimits } from './policy';
import { isTerminalState, type JobRecord } from './jobModel';

export interface WakeEvent {
  readonly kind: 'RESUME' | 'WATCHDOG';
  readonly jobId: string;
  readonly seq: number;
  readonly lineageId: string;
  readonly hop: number;
}
export interface QueueAdapter {
  /** At-least-once, unordered. `delayInSeconds` must not exceed the platform maximum; the adapter throws on a violation (never clamps silently). */
  push(events: readonly WakeEvent[], opts?: { delayInSeconds?: number }): Promise<{ eventIds: string[] }>;
}

const JOB_ID = /^[A-Za-z0-9._-]{8,64}$/;
const LINEAGE = /^[A-Za-z0-9._:-]{1,128}$/;
export function validateWakeEvent(input: unknown): Validation<WakeEvent> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('WAKE_INVALID_SHAPE');
  const e = input as Record<string, unknown>;
  const keys = Object.keys(e).sort().join(',');
  if (keys !== 'hop,jobId,kind,lineageId,seq') return fail('WAKE_INVALID_FIELDS');
  const bad: string[] = [];
  if (e.kind !== 'RESUME' && e.kind !== 'WATCHDOG') bad.push('WAKE_KIND_INVALID');
  if (typeof e.jobId !== 'string' || !JOB_ID.test(e.jobId)) bad.push('WAKE_JOB_ID_INVALID');
  if (typeof e.lineageId !== 'string' || !LINEAGE.test(e.lineageId)) bad.push('WAKE_LINEAGE_INVALID');
  if (!Number.isInteger(e.seq) || (e.seq as number) < 0 || !Number.isInteger(e.hop) || (e.hop as number) < 0 || (e.hop as number) > 1_000_000) bad.push('WAKE_COUNTER_INVALID');
  return bad.length > 0 ? fail(...bad) : { ok: true, value: deepFreeze(cloneJson(e) as unknown as WakeEvent) };
}

export const wakeFor = (job: JobRecord, kind: WakeEvent['kind'] = 'RESUME', hop = 0): WakeEvent => ({ kind, jobId: job.jobId, seq: job.seq, lineageId: job.lineageId, hop });

/** Delay of a wake-up for a resume time: at least 0, at most the platform maximum (longer waits are covered by re-push hops or the pump). */
export function wakeDelaySeconds(resumeAfterMs: number | null, nowMs: number, limits: Pick<CollectionPlatformLimits, 'queueMaxDelaySeconds'>): number {
  if (resumeAfterMs === null || resumeAfterMs <= nowMs) return 0;
  return Math.min(limits.queueMaxDelaySeconds, Math.max(1, Math.ceil((resumeAfterMs - nowMs) / 1000)));
}

export type DropReason = 'MALFORMED' | 'UNKNOWN_JOB' | 'TERMINAL' | 'STALE_SEQ' | 'LINEAGE_MISMATCH' | 'LEASE_LIVE' | 'NOT_RUNNING';
export type WakeDecision =
  | { readonly action: 'PROCESS' }
  | { readonly action: 'DROP'; readonly reason: DropReason }
  | { readonly action: 'REPUSH'; readonly delaySeconds: number; readonly event: WakeEvent }
  | { readonly action: 'HAND_OVER_TO_PUMP' };

/** Decide what to do with a delivered wake-up. Pure. A PROCESS decision only means "try to acquire": the compare-and-set on the job decides who wins. */
export function classifyWake(job: JobRecord | null, eventIn: unknown, nowMs: number, limits: Pick<CollectionPlatformLimits, 'queueMaxDelaySeconds' | 'queueCyclicPushes'>): WakeDecision {
  const ev = validateWakeEvent(eventIn);
  if (!ev.ok) return { action: 'DROP', reason: 'MALFORMED' };
  const e = ev.value;
  if (job === null || job.jobId !== e.jobId) return { action: 'DROP', reason: 'UNKNOWN_JOB' };
  if (isTerminalState(job.state)) return { action: 'DROP', reason: 'TERMINAL' };
  if (e.lineageId !== job.lineageId) return { action: 'DROP', reason: 'LINEAGE_MISMATCH' };
  const leaseExpired = job.state === 'RUNNING' && job.lease !== null && nowMs > job.lease.expiresAtMs;
  if (e.kind === 'WATCHDOG') {
    // Armed for "the holder died": only meaningful while the job is RUNNING with an expired lease. Any progress makes it stale.
    if (job.state !== 'RUNNING') return { action: 'DROP', reason: 'NOT_RUNNING' };
    return leaseExpired ? { action: 'PROCESS' } : { action: 'DROP', reason: 'LEASE_LIVE' };
  }
  if (e.seq !== job.seq) return { action: 'DROP', reason: 'STALE_SEQ' };
  if (job.state === 'RUNNING') return leaseExpired ? { action: 'PROCESS' } : { action: 'DROP', reason: 'LEASE_LIVE' };
  if ((job.state === 'WAITING_QUOTA' || job.state === 'RETRYING' || job.state === 'QUEUED') && job.resumeAfterMs !== null && nowMs < job.resumeAfterMs) {
    const maxHops = Math.min(COLLECTION_POLICY.maxChainPushes, limits.queueCyclicPushes - 1);
    if (e.hop + 1 > maxHops) return { action: 'HAND_OVER_TO_PUMP' };
    return { action: 'REPUSH', delaySeconds: wakeDelaySeconds(job.resumeAfterMs, nowMs, limits), event: { ...e, hop: e.hop + 1 } };
  }
  return { action: 'PROCESS' };
}

// ---- pump ----------------------------------------------------------------------------------------------------------------------------------------

export type PumpAction =
  | { readonly type: 'WAKE'; readonly reason: 'DUE' | 'STALLED' | 'LEASE_EXPIRED'; readonly event: WakeEvent }
  | { readonly type: 'EXPIRE'; readonly jobId: string; readonly seq: number };

/**
 * The hourly pump's plan over the non-terminal jobs it can see (bounded by the caller). No Jira read, no evidence read. At most `maxActions` actions.
 * The pump re-roots the hop counter (hop 0): each pump invocation is a new initial invocation, which is why the platform's cyclic-push count restarts (UNVERIFIED).
 */
export function planPump(jobs: readonly JobRecord[], nowMs: number, maxActions = 50): PumpAction[] {
  const actions: PumpAction[] = [];
  const ordered = [...jobs].sort((a, b) => a.createdAtMs - b.createdAtMs || (a.jobId < b.jobId ? -1 : 1));
  for (const j of ordered) {
    if (actions.length >= maxActions) break;
    if (isTerminalState(j.state)) continue;
    const liveLease = j.state === 'RUNNING' && j.lease !== null && nowMs <= j.lease.expiresAtMs;
    if (nowMs >= j.deadlineAtMs && !liveLease) { actions.push({ type: 'EXPIRE', jobId: j.jobId, seq: j.seq }); continue; }
    if (liveLease) continue;
    const stalled = nowMs - j.lastProgressAtMs >= COLLECTION_POLICY.stallAfterMs;
    if (j.state === 'RUNNING') { actions.push({ type: 'WAKE', reason: 'LEASE_EXPIRED', event: wakeFor(j) }); continue; }
    const due = j.resumeAfterMs === null || nowMs >= j.resumeAfterMs;
    if (due) actions.push({ type: 'WAKE', reason: stalled ? 'STALLED' : 'DUE', event: wakeFor(j) });
  }
  return actions;
}
