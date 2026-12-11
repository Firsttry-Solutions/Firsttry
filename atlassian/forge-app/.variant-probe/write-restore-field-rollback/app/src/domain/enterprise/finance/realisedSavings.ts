/**
 * Realised change between TWO committed collections (R77 WS4; XP09 financial value). PURE: no clock, no storage, no Jira call, no platform import.
 *
 * What it is: a before/after DELTA of the account counts FirstTry already stored for two committed runs. Nothing is measured outside those two stored runs.
 * What it never does:
 *  - show a currency figure without a price the ADMINISTRATOR typed for this request AND the administrator's stated assumption that each counted account holds one billed seat;
 *  - state a delta when EITHER side is not COMPLETE, does not reconcile, is outside the committed window, or is not strictly earlier than the other: the answer is UNKNOWN with the reasons;
 *  - treat an inactive-state account as an unused one (the measure is the change in ACTIVE Atlassian-type accounts as Jira reports them; last activity is not read);
 *  - attribute the change to any action, product feature or person, or claim it was verified against Atlassian billing.
 * An increase is never turned into a negative saving: the figure is 0.00 and the increase is stated.
 */
import type { AccountCounts, RunPoint } from '../access/utilisation';
import { reconcile, PRIMARY_ACCOUNT_TYPE } from '../access/utilisation';

export const REALISED_LABEL = 'OBSERVED CHANGE, OWNER-PRICED, UNVERIFIED';
export const MAX_REALISED_COUNT = 10_000_000;          // same guard as the review: a larger count is UNKNOWN, never multiplied
export const REALISED_CLASSES = Object.freeze({
  OBSERVED_DELTA: 'Difference between two stored account counts FirstTry read from the platform. Never a price, never a saving.',
  OWNER_PRICED_DELTA_UNVERIFIED: 'That difference multiplied by the price and the seat assumption the administrator typed for this request. Not a verified saving, not a quote, not a figure from the platform vendor billing.',
} as const);
export const REALISED_LIMITS: readonly string[] = Object.freeze([
  'The measure is the change in ACTIVE primary-type accounts (the own account type of the platform; customer and app accounts are not counted) as the platform reports them in the two stored collections. It is not a count of billed seats.',
  'Accounts that joined between the two collections offset accounts that left; only the net change is visible.',
  'FirstTry does not know why the count changed and does not attribute it to any action by you, by FirstTry or by anyone else.',
  'Last activity is not read: an account being active or inactive says nothing about whether the person used the platform.',
  'The figure is not compared with the platform vendor billing, discounts, tier steps or contract terms.',
]);
const RUN_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export interface CompareRequest { readonly beforeRunId: string; readonly afterRunId: string }
export type CompareParse = { ok: true; value: CompareRequest } | { ok: false; reasons: string[] };
/** Strict parse of `{beforeRunId, afterRunId}`: exactly those two string fields, run-id characters only, and different from each other. */
export function parseCompare(c: unknown): CompareParse {
  if (typeof c !== 'object' || c === null || Array.isArray(c)) return { ok: false, reasons: ['COMPARE_INVALID'] };
  const o = c as Record<string, unknown>;
  if (!Object.keys(o).every((k) => k === 'beforeRunId' || k === 'afterRunId')) return { ok: false, reasons: ['COMPARE_UNKNOWN_FIELD'] };
  if (typeof o.beforeRunId !== 'string' || typeof o.afterRunId !== 'string' || !RUN_ID_RE.test(o.beforeRunId) || !RUN_ID_RE.test(o.afterRunId)) return { ok: false, reasons: ['COMPARE_RUN_ID_INVALID'] };
  if (o.beforeRunId === o.afterRunId) return { ok: false, reasons: ['COMPARE_SAME_RUN'] };
  return { ok: true, value: { beforeRunId: o.beforeRunId, afterRunId: o.afterRunId } };
}

export interface RealisedPrice { readonly amountMinor: number; readonly currency: string; readonly period: 'MONTH' | 'YEAR' }
export interface RealisedSide { readonly runId: string; readonly found: boolean; readonly collectedAtUtc: string | null; readonly coverage: 'COMPLETE' | 'PARTIAL' | 'UNKNOWN' | 'NOT_FOUND'; readonly reconciles: boolean | null; readonly counts: AccountCounts | null }
export interface RealisedDelta { readonly activePrimary: number; readonly active: number; readonly inactiveState: number; readonly total: number }
export interface RealisedFigure { readonly amount: string; readonly currency: string; readonly period: 'MONTH' | 'YEAR'; readonly label: typeof REALISED_LABEL; readonly basis: string }
export interface RealisedSavings {
  readonly state: 'MEASURED' | 'UNKNOWN'
  /** What the administrator stated for this request (not verified). */
  readonly assumedActiveHoldSeats: boolean
  readonly before: RealisedSide
  readonly after: RealisedSide
  /** Signed after minus before; null unless both sides are usable. */
  readonly delta: RealisedDelta | null
  /** Reduction in active Atlassian-type accounts (never negative); null unless MEASURED. */
  readonly reduction: number | null
  readonly unknownReasons: readonly string[]
  readonly figure: RealisedFigure | null
  readonly figureReason: string | null
  readonly classes: typeof REALISED_CLASSES
  readonly limits: readonly string[]
}

const fmt = (m: bigint): string => `${m / 100n}.${String(m % 100n).padStart(2, '0')}`;
const sane = (c: AccountCounts): boolean => [c.total, c.active, c.inactive, c.activeByType[PRIMARY_ACCOUNT_TYPE], c.byType[PRIMARY_ACCOUNT_TYPE]].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= MAX_REALISED_COUNT);
function side(runId: string, series: readonly RunPoint[]): RealisedSide {
  const p = series.find((x) => x.runId === runId);
  if (!p) return { runId, found: false, collectedAtUtc: null, coverage: 'NOT_FOUND', reconciles: null, counts: null };
  return { runId, found: true, collectedAtUtc: p.collectedAtUtc, coverage: p.state, reconciles: reconcile(p.counts).ok, counts: p.counts };
}
const why = (n: 'before' | 'after', s: RealisedSide): string[] => {
  if (!s.found) return [`${n.toUpperCase()}_NOT_COMMITTED_OR_OUTSIDE_WINDOW`];
  const r: string[] = [];
  if (s.coverage !== 'COMPLETE') r.push(`${n.toUpperCase()}_COVERAGE_${s.coverage}`);
  if (s.reconciles !== true) r.push(`${n.toUpperCase()}_COUNTS_DO_NOT_RECONCILE`);
  if (s.counts && !sane(s.counts)) r.push(`${n.toUpperCase()}_COUNT_OUT_OF_RANGE`);
  return r;
};

/** `series` is the newest committed, readable collections (the existing utilisation series). Both ends must be in it. */
export function buildRealisedSavings(series: readonly RunPoint[], compare: CompareRequest, price: RealisedPrice | null, assumeActiveHoldSeats: boolean): RealisedSavings {
  const before = side(compare.beforeRunId, series), after = side(compare.afterRunId, series);
  const reasons = [...why('before', before), ...why('after', after)];
  if (before.found && after.found && !(before.collectedAtUtc! < after.collectedAtUtc!)) reasons.push('AFTER_IS_NOT_LATER_THAN_BEFORE');
  const usable = reasons.length === 0 && before.counts !== null && after.counts !== null;
  const base = { before, after, assumedActiveHoldSeats: assumeActiveHoldSeats, classes: REALISED_CLASSES, limits: REALISED_LIMITS };
  if (!usable) return { ...base, state: 'UNKNOWN', delta: null, reduction: null, unknownReasons: reasons, figure: null, figureReason: 'CHANGE_UNKNOWN' };
  const b = before.counts!, a = after.counts!;
  const delta: RealisedDelta = { activePrimary: a.activeByType[PRIMARY_ACCOUNT_TYPE] - b.activeByType[PRIMARY_ACCOUNT_TYPE], active: a.active - b.active, inactiveState: a.inactive - b.inactive, total: a.total - b.total };
  const reduction = Math.max(0, -delta.activePrimary);
  let figure: RealisedFigure | null = null, figureReason: string | null = null;
  if (price === null) figureReason = 'PRICE_NOT_ENTERED';
  else if (!assumeActiveHoldSeats) figureReason = 'SEAT_ASSUMPTION_NOT_STATED';
  else figure = { amount: fmt(BigInt(reduction) * BigInt(price.amountMinor)), currency: price.currency, period: price.period, label: REALISED_LABEL,
    basis: `${reduction} fewer active primary-type account(s) x the price you entered, on your stated assumption that each such account holds one billed seat.${delta.activePrimary > 0 ? ` Active primary-type accounts ROSE by ${delta.activePrimary}, so no reduction is shown.` : ''}` };
  return { ...base, state: 'MEASURED', delta, reduction, unknownReasons: [], figure, figureReason };
}
