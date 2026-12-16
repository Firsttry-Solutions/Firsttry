/**
 * R77 P08: PERIOD COVERAGE STATEMENT for the evidence pack. Pure: from the run history of the review period it states the first and last committed collection, how many runs committed, failed or ended otherwise, and every
 * CADENCE GAP (a stretch with no committed run longer than 1.5 x the expected cadence, including the stretch from the period start to the first run and from the last run to the period end). It states what was NOT
 * collected; it never says the period was fully covered, and an empty history is reported as "no committed collection in the period", never as coverage.
 */
import { fail, parseUtcIso, type Validation } from '../canonical';

export const PERIOD_COVERAGE_SCHEMA = 'firsttry-period-coverage/1';
export const MAX_PERIOD_RUNS = 2000;
export const MAX_LISTED_GAPS = 100;
const HOUR_MS = 3_600_000;
export const RUN_STATES = ['COMMITTED', 'FAILED', 'ABANDONED', 'EXPIRED', 'IN_PROGRESS'] as const;
export type PeriodRunState = typeof RUN_STATES[number];
export interface PeriodRunInput { readonly atUtc: string; readonly state: PeriodRunState }
export interface PeriodCoverageInput { readonly periodStartUtc: string; readonly periodEndUtc: string; readonly expectedCadenceHours: number; readonly runs: readonly PeriodRunInput[];
  /** false when the run source lists COMMITTED runs only: failed and other runs are then reported as null (not recorded), never as zero. Default true. */ readonly failuresRecorded?: boolean }
export interface CadenceGap { readonly fromUtc: string; readonly toUtc: string; readonly hours: number; readonly kind: 'LEADING' | 'BETWEEN_RUNS' | 'TRAILING' }
export interface PeriodCoverage {
  readonly schema: typeof PERIOD_COVERAGE_SCHEMA; readonly periodStartUtc: string; readonly periodEndUtc: string; readonly expectedCadenceHours: number;
  readonly committedRuns: number; readonly failedRuns: number | null; readonly otherRuns: number | null; readonly firstCommittedAtUtc: string | null; readonly lastCommittedAtUtc: string | null;
  readonly gapThresholdHours: number; readonly gapCount: number; readonly gaps: readonly CadenceGap[]; readonly gapsTruncated: boolean; readonly statement: string;
}
const iso = (ms: number): string => new Date(ms).toISOString();
const r1 = (ms: number): number => Math.round((ms / HOUR_MS) * 10) / 10;

export function buildPeriodCoverage(i: PeriodCoverageInput): Validation<PeriodCoverage> {
  const s = parseUtcIso(i?.periodStartUtc), e = parseUtcIso(i?.periodEndUtc);
  if (s === null || e === null || s > e) return fail('PERIOD_COVERAGE_PERIOD_INVALID');
  if (!Number.isInteger(i.expectedCadenceHours) || i.expectedCadenceHours < 1 || i.expectedCadenceHours > 24 * 366) return fail('PERIOD_COVERAGE_CADENCE_INVALID');
  if (!Array.isArray(i.runs) || i.runs.length > MAX_PERIOD_RUNS) return fail('PERIOD_COVERAGE_RUNS_INVALID');
  const committed: number[] = []; let failed = 0, other = 0;
  for (const r of i.runs) {
    const t = parseUtcIso(r?.atUtc); if (t === null || !(RUN_STATES as readonly unknown[]).includes(r.state)) return fail('PERIOD_COVERAGE_RUN_INVALID');
    if (t < s || t > e) continue;   // outside the period: not counted
    if (r.state === 'COMMITTED') committed.push(t); else if (r.state === 'FAILED') failed++; else other++;
  }
  committed.sort((a, b) => a - b);
  const limit = i.expectedCadenceHours * 1.5 * HOUR_MS; const gaps: CadenceGap[] = [];
  const push = (from: number, to: number, kind: CadenceGap['kind']): void => { if (to - from > limit) gaps.push({ fromUtc: iso(from), toUtc: iso(to), hours: r1(to - from), kind }); };
  if (committed.length === 0) { if (e - s > limit) gaps.push({ fromUtc: iso(s), toUtc: iso(e), hours: r1(e - s), kind: 'LEADING' }); }
  else { push(s, committed[0], 'LEADING'); for (let k = 1; k < committed.length; k++) push(committed[k - 1], committed[k], 'BETWEEN_RUNS'); push(committed[committed.length - 1], e, 'TRAILING'); }
  const listed = gaps.slice(0, MAX_LISTED_GAPS);
  const statement = committed.length === 0
    ? 'No committed collection exists in this period. This pack makes no statement about the configuration during the period.'
    : `${committed.length} committed collection(s) in the period; ${gaps.length} stretch(es) longer than ${r1(limit)} hours without one are listed${gaps.length > listed.length ? ' (list truncated)' : ''}. Nothing is stated about the configuration between collections; this is not a statement that the period was fully covered.`;
  return { ok: true, value: { schema: PERIOD_COVERAGE_SCHEMA, periodStartUtc: i.periodStartUtc, periodEndUtc: i.periodEndUtc, expectedCadenceHours: i.expectedCadenceHours, committedRuns: committed.length, failedRuns: i.failuresRecorded === false ? null : failed, otherRuns: i.failuresRecorded === false ? null : other,
    firstCommittedAtUtc: committed.length ? iso(committed[0]) : null, lastCommittedAtUtc: committed.length ? iso(committed[committed.length - 1]) : null, gapThresholdHours: r1(limit), gapCount: gaps.length, gaps: listed, gapsTruncated: gaps.length > listed.length, statement } };
}

/** Named cadences for the configured collection schedule: a custom value is whole hours, 1 to 8760. Anything else is refused (null), never defaulted. */
export const NAMED_CADENCE_HOURS = Object.freeze({ DAILY: 24, WEEKLY: 168, MONTHLY: 720 } as const);
export function cadenceHoursOf(c: unknown): number | null {
  if (typeof c === 'string') return Object.prototype.hasOwnProperty.call(NAMED_CADENCE_HOURS, c) ? NAMED_CADENCE_HOURS[c as keyof typeof NAMED_CADENCE_HOURS] : null;
  return typeof c === 'number' && Number.isInteger(c) && c >= 1 && c <= 8760 ? c : null;
}
