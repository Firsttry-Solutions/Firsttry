/**
 * Licence-utilisation analysis: MEASURED inactive accounts, with NO savings claim (R77 OPINTEL, XP08/XP09). PURE; counts only; no account identifier, no price, no currency.
 *
 * What is measured (and labelled with its basis):
 *   ACCOUNT_STATE  accounts Jira reports as inactive (deactivated), from the newest COMPLETE stored run, by account type, with the change since the oldest COMPLETE run of the series.
 *   SEAT_FIGURES   per application role: users counted and seats, from the stored `licence` dataset only when COMPLETE; unassigned seats = seats - users only when both are known and seats are not unlimited.
 *   ACTIVITY       (optional input) holders with no activity inside a threshold, only when the activity source covered every holder and the window is at least as long as the threshold.
 * What is never stated: a saving (realised or potential), a price, a seat release, or that an inactive account "costs" anything. A deactivated account normally holds no paid seat, and an ACTIVE account that
 * nobody uses is not measurable here (last-active is not read). `savings.realised` is the literal 'NONE_CLAIMED' and `savings.potential` the literal 'NOT_COMPUTED'. Identification is not remediation:
 * the recommendation is review-only, so no governed write is ever requested for it.
 */
import type { ActorRef } from '../actorRef';
import { canonicalJson, sha256Hex } from '../canonical';
import { reconcile, seriesOf, trendOf, INACTIVE_DEFINITION, PRIMARY_ACCOUNT_TYPE, UTILISATION_UNKNOWNS, type RunPoint } from '../access/utilisation';
import type { ExtendedEntry } from '../inventory/extendedDatasets';
import { buildRecommendation, type Outcome, type Recommendation } from './controlEngine';

export interface LicenceCapture { readonly state: string; readonly items: readonly unknown[] }
export interface ActivityMeasure { readonly windowDays: number; readonly thresholdDays: number; readonly holdersCovered: number; readonly holdersTotal: number; readonly inactiveHolders: number }
export interface LicenceInactivityInput { readonly series: readonly RunPoint[]; readonly licence: LicenceCapture | null; readonly activity: ActivityMeasure | null; readonly maxSeatCount?: number }
export interface RoleSeats { readonly role: string; readonly users: number | null; readonly seats: number | null; readonly unlimited: boolean; readonly unassignedSeats: number | null }
export interface LicenceInactivityReport {
  readonly schema: 'ft.opintel.licence-inactivity@1';
  readonly status: 'MEASURED' | 'NOT_AVAILABLE' | 'COUNTS_INCONSISTENT';
  readonly reason: string | null;
  readonly accounts: { readonly basis: 'ACCOUNT_STATE'; readonly runId: string; readonly collectedAtUtc: string; readonly total: number; readonly active: number; readonly inactive: number; readonly inactiveByType: Readonly<Record<string, number>> } | null;
  readonly trend: ReturnType<typeof trendOf> | null;
  readonly seats: { readonly basis: 'SEAT_FIGURES'; readonly state: 'COMPLETE' | 'NOT_AVAILABLE'; readonly roles: readonly RoleSeats[] };
  readonly activity: { readonly basis: 'ACTIVITY'; readonly state: 'MEASURED' | 'UNKNOWN'; readonly reason: string | null; readonly inactiveHolders: number | null; readonly thresholdDays: number | null; readonly coveragePercent: number | null };
  readonly savings: { readonly realised: 'NONE_CLAIMED'; readonly potential: 'NOT_COMPUTED'; readonly reason: string };
  readonly unknowns: ReadonlyArray<{ readonly datum: string; readonly state: 'UNKNOWN'; readonly reason: string }>; readonly definition: string; readonly statement: string; readonly reportHash: string;
}
export const LICENCE_INACTIVITY_STATEMENT = 'These are measured counts. They are not savings, not a quote and not a statement of what the vendor bills: a deactivated account normally holds no paid seat, and an active account nobody uses cannot be measured without last-active data. Nothing was changed.';
const SAVINGS = Object.freeze({ realised: 'NONE_CLAIMED' as const, potential: 'NOT_COMPUTED' as const, reason: 'No price is read and no seat release is observed; this analysis makes no cost or savings statement.' });
const MAX_COUNT = 10_000_000;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_COUNT ? v : null);

function seatsOf(c: LicenceCapture | null): LicenceInactivityReport['seats'] {
  if (!c || c.state !== 'COMPLETE' || !Array.isArray(c.items)) return { basis: 'SEAT_FIGURES', state: 'NOT_AVAILABLE', roles: [] };
  const roles: RoleSeats[] = [];
  for (const raw of c.items as readonly ExtendedEntry[]) {
    if (!raw || typeof raw.i !== 'string') return { basis: 'SEAT_FIGURES', state: 'NOT_AVAILABLE', roles: [] };
    const users = num(raw.a), unlimited = raw.c === 'UNLIMITED', seats = unlimited ? null : num(raw.b);
    roles.push({ role: raw.i.slice(0, 100), users, seats, unlimited, unassignedSeats: users !== null && seats !== null && seats >= users ? seats - users : null });
  }
  return { basis: 'SEAT_FIGURES', state: 'COMPLETE', roles: roles.sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)) };
}
function activityOf(a: ActivityMeasure | null): LicenceInactivityReport['activity'] {
  const unk = (reason: string): LicenceInactivityReport['activity'] => ({ basis: 'ACTIVITY', state: 'UNKNOWN', reason, inactiveHolders: null, thresholdDays: null, coveragePercent: null });
  if (a === null) return unk('NO_ACTIVITY_SOURCE: last-active is not read with the current scopes');
  const ints = [a.windowDays, a.thresholdDays, a.holdersCovered, a.holdersTotal, a.inactiveHolders];
  if (!ints.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= MAX_COUNT) || a.holdersTotal === 0 || a.holdersCovered > a.holdersTotal || a.inactiveHolders > a.holdersCovered) return unk('ACTIVITY_INPUT_INVALID');
  if (a.holdersCovered < a.holdersTotal) return unk('ACTIVITY_SOURCE_DOES_NOT_COVER_EVERY_HOLDER');
  if (a.windowDays < a.thresholdDays) return unk('REPORT_WINDOW_SHORTER_THAN_THRESHOLD');
  return { basis: 'ACTIVITY', state: 'MEASURED', reason: null, inactiveHolders: a.inactiveHolders, thresholdDays: a.thresholdDays, coveragePercent: 100 };
}

export function analyseLicenceInactivity(i: LicenceInactivityInput): LicenceInactivityReport {
  const series = seriesOf(i.series).filter((p) => p.state === 'COMPLETE');
  const seats = seatsOf(i.licence); const activity = activityOf(i.activity);
  const seal = (status: LicenceInactivityReport['status'], reason: string | null, accounts: LicenceInactivityReport['accounts'], trend: LicenceInactivityReport['trend']): LicenceInactivityReport => {
    const body = { schema: 'ft.opintel.licence-inactivity@1' as const, status, reason, accounts, trend, seats, activity, savings: SAVINGS, unknowns: UTILISATION_UNKNOWNS, definition: INACTIVE_DEFINITION, statement: LICENCE_INACTIVITY_STATEMENT };
    return { ...body, reportHash: sha256Hex(canonicalJson(body)) };
  };
  if (series.length === 0) return seal('NOT_AVAILABLE', 'NO_COMPLETE_ACCOUNT_COLLECTION', null, null);
  const latest = series[series.length - 1];
  if (!reconcile(latest.counts).ok) return seal('COUNTS_INCONSISTENT', 'ACCOUNT_COUNTS_DO_NOT_RECONCILE', null, null);
  const c = latest.counts; const inactiveByType: Record<string, number> = {};
  for (const t of [PRIMARY_ACCOUNT_TYPE, 'customer', 'app', 'other'] as const) inactiveByType[t] = c.byType[t] - c.activeByType[t];
  const accounts = { basis: 'ACCOUNT_STATE' as const, runId: latest.runId, collectedAtUtc: latest.collectedAtUtc, total: c.total, active: c.active, inactive: c.inactive, inactiveByType };
  return seal('MEASURED', null, accounts, trendOf(series));
}

/** Review-only recommendation. Produced only for a MEASURED report with inactive accounts; carries no change, no saving, and is never handed to a governed lane. */
export function licenceToRecommendation(r: LicenceInactivityReport, proposedBy: ActorRef, nowUtc: string): Outcome<{ rec: Recommendation }> {
  if (r.status !== 'MEASURED' || r.accounts === null) return { ok: false, code: 'NOT_MEASURED', detail: `report status is ${r.status}` };
  if (r.accounts.inactive === 0) return { ok: false, code: 'NO_INACTIVE_ACCOUNTS_MEASURED', detail: 'no inactive account was measured in the most recent usable complete collection' };
  return buildRecommendation({ kind: 'LICENCE_INACTIVE_REVIEW', intent: 'REVIEW_ONLY', subject: { section: 'licence', id: 'inactive-accounts', name: null }, basis: { source: 'LICENCE_UTILISATION', evidenceHash: r.reportHash, fromRef: null, toRef: `run:${r.accounts.runId}` },
    rationale: `${r.accounts.inactive} of ${r.accounts.total} accounts are reported inactive (deactivated) by the platform as of ${r.accounts.collectedAtUtc}. Review whether the account clean-up policy applies.`, evidence: [`reportHash ${r.reportHash}`, `run ${r.accounts.runId}`],
    limitations: [LICENCE_INACTIVITY_STATEMENT, INACTIVE_DEFINITION], proposedBy, nowUtc });
}
