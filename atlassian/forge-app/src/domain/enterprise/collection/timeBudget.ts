/**
 * Time-budget manager (SCALE 1.3). An invocation does a bounded amount of work: `canStartBatch(p95)` is true only if `now + p95 + writeMargin < softMs`.
 * The clock is injected (never Date.now); a clock that goes BACKWARDS can never extend the budget (elapsed time is the maximum ever observed).
 *
 * Budgets (ASSUMPTION constants, all below the documented invocation limits):
 *   ADMIN_UI chunk call   soft 15 s  hard 20 s   (UI limit 25 s: the UI repeats the call with the opaque cursor)
 *   QUEUE_CONSUMER        soft 100 s hard 240 s  (consumer timeoutSeconds set to 300: a stuck invocation dies after 300 s)
 *   PUMP                  soft 20 s  hard 40 s   (55 s default timeout)
 * The hard limit is an abort line for work in flight; the soft limit is the last moment a NEW batch may start.
 */
import type { Clock } from '../sharedContracts';
import { COLLECTION_POLICY, msOf } from './policy';

export type BudgetKind = 'ADMIN_UI' | 'QUEUE_CONSUMER' | 'PUMP';
export interface BudgetSpec { readonly softMs: number; readonly hardMs: number; readonly writeMarginMs: number }
export const BUDGETS: Readonly<Record<BudgetKind, BudgetSpec>> = Object.freeze({
  ADMIN_UI: Object.freeze({ softMs: 15_000, hardMs: 20_000, writeMarginMs: 1_500 }),
  QUEUE_CONSUMER: Object.freeze({ softMs: 100_000, hardMs: 240_000, writeMarginMs: 3_000 }),
  PUMP: Object.freeze({ softMs: 20_000, hardMs: 40_000, writeMarginMs: 1_000 }),
});

export class BudgetExceededError extends Error {
  readonly code = 'TIME_BUDGET_HARD_EXCEEDED';
  constructor() { super('hard time budget exceeded'); this.name = 'BudgetExceededError'; }
}

export class TimeBudget {
  private readonly startedMs: number;
  private highWaterMs: number;
  constructor(private readonly clock: Clock, readonly spec: BudgetSpec) {
    if (!(spec.softMs > 0) || !(spec.hardMs >= spec.softMs) || !(spec.writeMarginMs >= 0)) throw new Error('BUDGET_SPEC_INVALID');
    this.startedMs = msOf(clock);
    this.highWaterMs = this.startedMs;
  }
  static of(clock: Clock, kind: BudgetKind): TimeBudget { return new TimeBudget(clock, BUDGETS[kind]); }

  /** Time elapsed, never decreasing even if the injected clock moves backwards. */
  elapsedMs(): number {
    const now = msOf(this.clock);
    if (now > this.highWaterMs) this.highWaterMs = now;
    return this.highWaterMs - this.startedMs;
  }
  remainingSoftMs(): number { return Math.max(0, this.spec.softMs - this.elapsedMs()); }
  remainingHardMs(): number { return Math.max(0, this.spec.hardMs - this.elapsedMs()); }
  softExceeded(): boolean { return this.elapsedMs() >= this.spec.softMs; }
  hardExceeded(): boolean { return this.elapsedMs() >= this.spec.hardMs; }
  /** True only if a batch expected to take `p95BatchMs` (clamped to the per-batch cap) can finish, with the write margin, before the soft limit. */
  canStartBatch(p95BatchMs: number): boolean {
    const p = Number.isFinite(p95BatchMs) && p95BatchMs >= 0 ? Math.min(p95BatchMs, COLLECTION_POLICY.maxBatchMs) : COLLECTION_POLICY.maxBatchMs;
    return this.elapsedMs() + p + this.spec.writeMarginMs < this.spec.softMs;
  }
  /** Throws when the hard budget is spent, so an in-flight loop aborts instead of overrunning. */
  assertWithinHard(): void { if (this.hardExceeded()) throw new BudgetExceededError(); }
}

/**
 * The job's own batch-duration estimate: an exponentially weighted moving average of observed batch durations plus a safety factor, clamped to the batch cap.
 * Starts pessimistic (the cap) so the first batch of a job never starts when it could overrun; each observation moves it toward the measured value.
 */
export class BatchLatencyEstimator {
  private ewma: number;
  constructor(private readonly alpha = 0.3, initialMs: number = COLLECTION_POLICY.maxBatchMs, private readonly safety = 1.5) {
    if (!(alpha > 0 && alpha <= 1) || !(safety >= 1)) throw new Error('ESTIMATOR_PARAMS_INVALID');
    this.ewma = Math.min(Math.max(0, initialMs), COLLECTION_POLICY.maxBatchMs);
  }
  observe(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;   // an unmeasurable duration carries no information (the estimate keeps its previous value)
    this.ewma = this.alpha * Math.min(durationMs, COLLECTION_POLICY.maxBatchMs) + (1 - this.alpha) * this.ewma;
  }
  p95Ms(): number { return Math.min(COLLECTION_POLICY.maxBatchMs, Math.ceil(this.ewma * this.safety)); }
}

/** A holder may start another batch only if its lease still covers the batch plus a margin (SCALE 1.6). */
export function leaseCoversBatch(leaseExpiresAtMs: number, nowMs: number, p95BatchMs: number): boolean {
  return leaseExpiresAtMs - nowMs >= Math.min(p95BatchMs, COLLECTION_POLICY.maxBatchMs) + COLLECTION_POLICY.leaseMarginMs;
}
