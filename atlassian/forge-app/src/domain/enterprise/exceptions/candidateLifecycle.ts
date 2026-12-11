/**
 * Governance by exception: DELIVERY LIFECYCLE of a notification candidate (pure). Generating a candidate is not delivering it, and delivering it is not acknowledging it.
 *
 *   GENERATED -> DELIVERY_ATTEMPTED -> DELIVERED -> ACKNOWLEDGED
 *                       \-> DELIVERY_FAILED -> DELIVERY_ATTEMPTED (bounded retry, backoff) | ACKNOWLEDGED
 *
 * A candidate that is DELIVERED (or ACKNOWLEDGED) is never attempted again: an identical notification is not repeated. A NEW delivery is possible only through a NEW candidate,
 * and the ledger creates one only for a transition, a material worsening, a deadline stage, a recurrence or a new human escalation (findingLedger). The one automatic re-attempt
 * of the SAME candidate is the documented retry after DELIVERY_FAILED: at most `maxAttempts` attempts in total, with the listed backoff, and an attempt that never reported back
 * is treated as failed after `staleAttemptMs`. Unresolved escalation conditions stay visible in the exceptions view whatever the delivery state: delivery never hides them.
 * Defaults (an owner may change them): 3 attempts, backoff 15 minutes then 1 hour then 6 hours, stale attempt after 1 hour.
 */
import { parseUtcIso } from '../canonical';

export const DELIVERY_STATES = ['GENERATED', 'DELIVERY_ATTEMPTED', 'DELIVERED', 'DELIVERY_FAILED', 'ACKNOWLEDGED'] as const;
export type DeliveryState = typeof DELIVERY_STATES[number];
export interface DeliveryPolicy { readonly maxAttempts: number; readonly backoffMs: readonly number[]; readonly staleAttemptMs: number }
export const DEFAULT_DELIVERY_POLICY: DeliveryPolicy = Object.freeze({ maxAttempts: 3, backoffMs: Object.freeze([15 * 60_000, 60 * 60_000, 6 * 60 * 60_000]) as readonly number[], staleAttemptMs: 60 * 60_000 });
export interface DeliveryRecord {
  readonly candidateId: string; readonly state: DeliveryState; readonly attempts: number; readonly lastAttemptUtc: string | null; readonly nextRetryAtUtc: string | null;
  readonly failureCode: string | null; readonly acknowledgedBy: string | null; readonly acknowledgedAtUtc: string | null;
}
export const newDelivery = (candidateId: string): DeliveryRecord => ({ candidateId, state: 'GENERATED', attempts: 0, lastAttemptUtc: null, nextRetryAtUtc: null, failureCode: null, acknowledgedBy: null, acknowledgedAtUtc: null });

export type DeliveryEvent =
  | { readonly type: 'ATTEMPT'; readonly atUtc: string }
  | { readonly type: 'DELIVERED'; readonly atUtc: string }
  | { readonly type: 'FAILED'; readonly atUtc: string; readonly failureCode: string }
  | { readonly type: 'ACKNOWLEDGE'; readonly atUtc: string; readonly by: string };
export type DeliveryRefusal = 'INVALID_TIME' | 'ALREADY_DELIVERED' | 'ACKNOWLEDGED_IS_FINAL' | 'RETRY_BACKOFF' | 'RETRY_BUDGET_EXHAUSTED' | 'ATTEMPT_IN_PROGRESS' | 'ILLEGAL_TRANSITION' | 'ACK_BY_REQUIRED';
export type DeliveryResult = { readonly ok: true; readonly record: DeliveryRecord } | { readonly ok: false; readonly reason: DeliveryRefusal };
const no = (reason: DeliveryRefusal): DeliveryResult => ({ ok: false, reason });

export function applyDelivery(r: DeliveryRecord, ev: DeliveryEvent, policy: DeliveryPolicy = DEFAULT_DELIVERY_POLICY): DeliveryResult {
  const at = parseUtcIso(ev.atUtc); if (at === null) return no('INVALID_TIME');
  if (r.state === 'ACKNOWLEDGED') return no('ACKNOWLEDGED_IS_FINAL');
  switch (ev.type) {
    case 'ATTEMPT': {
      if (r.state === 'DELIVERED') return no('ALREADY_DELIVERED');
      if (r.state === 'DELIVERY_ATTEMPTED' && !(at - (parseUtcIso(r.lastAttemptUtc) as number) >= policy.staleAttemptMs)) return no('ATTEMPT_IN_PROGRESS');
      if (r.attempts >= policy.maxAttempts) return no('RETRY_BUDGET_EXHAUSTED');
      if (r.state === 'DELIVERY_FAILED' && r.nextRetryAtUtc !== null && at < (parseUtcIso(r.nextRetryAtUtc) as number)) return no('RETRY_BACKOFF');
      return { ok: true, record: { ...r, state: 'DELIVERY_ATTEMPTED', attempts: r.attempts + 1, lastAttemptUtc: ev.atUtc, nextRetryAtUtc: null } };
    }
    case 'DELIVERED': return r.state === 'DELIVERY_ATTEMPTED' ? { ok: true, record: { ...r, state: 'DELIVERED', failureCode: null, nextRetryAtUtc: null } } : no('ILLEGAL_TRANSITION');
    case 'FAILED': {
      if (r.state !== 'DELIVERY_ATTEMPTED') return no('ILLEGAL_TRANSITION');
      const wait = policy.backoffMs[Math.min(r.attempts, policy.backoffMs.length) - 1] ?? policy.backoffMs[policy.backoffMs.length - 1] ?? 0;
      return { ok: true, record: { ...r, state: 'DELIVERY_FAILED', failureCode: ev.failureCode, nextRetryAtUtc: r.attempts >= policy.maxAttempts ? null : new Date(at + wait).toISOString() } };
    }
    case 'ACKNOWLEDGE':
      if (!ev.by) return no('ACK_BY_REQUIRED');
      return r.state === 'DELIVERED' || r.state === 'DELIVERY_FAILED' ? { ok: true, record: { ...r, state: 'ACKNOWLEDGED', acknowledgedBy: ev.by, acknowledgedAtUtc: ev.atUtc, nextRetryAtUtc: null } } : no('ILLEGAL_TRANSITION');
  }
}
/** Whether an attempt may be made now (what the delivery worker asks before it sends): the same rules as ATTEMPT, without changing anything. */
export const attemptAllowed = (r: DeliveryRecord, nowUtc: string, policy: DeliveryPolicy = DEFAULT_DELIVERY_POLICY): { allowed: true } | { allowed: false; reason: DeliveryRefusal } => {
  const x = applyDelivery(r, { type: 'ATTEMPT', atUtc: nowUtc }, policy); return x.ok ? { allowed: true } : { allowed: false, reason: (x as { reason: DeliveryRefusal }).reason };
};
/** True when the retry budget is spent and the notification still never arrived: it must be shown (the view lists the finding anyway), never retried silently forever. */
export const deliveryExhausted = (r: DeliveryRecord, policy: DeliveryPolicy = DEFAULT_DELIVERY_POLICY): boolean => r.state === 'DELIVERY_FAILED' && r.attempts >= policy.maxAttempts;
