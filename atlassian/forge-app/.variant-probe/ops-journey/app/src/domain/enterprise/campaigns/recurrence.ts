/**
 * Recurring campaign configuration and deterministic next-instance computation. Pure: the clock is a parameter, nothing is scheduled, nothing is stored.
 *
 * Every instance is computed from the ANCHOR and the instance index, never from the previous instance, so month-end clamping cannot accumulate drift
 * (anchor Jan 31 monthly gives Feb 28, Mar 31, Apr 30). If several periods have elapsed since the last created instance, only the CURRENT one is due and
 * the missed indexes are reported (`skipped`), never back-filled in a burst. A clock earlier than the last creation is refused (CLOCK_REGRESSION).
 */
import { UTC_ISO_PATTERN, compileStrict, fail, parseUtcIso, type Validation } from '../canonical';

export const RECURRENCE_FREQUENCIES = ['EVERY_N_DAYS', 'MONTHLY', 'QUARTERLY', 'SEMIANNUAL', 'ANNUAL'] as const;
export type RecurrenceFrequency = typeof RECURRENCE_FREQUENCIES[number];
export interface RecurrenceRule { readonly frequency: RecurrenceFrequency; readonly intervalDays: number | null; readonly anchorUtc: string }
export interface InstanceWindow { readonly index: number; readonly periodStartUtc: string; readonly periodEndUtc: string; readonly dueAtUtc: string }

const DAY = 86_400_000;
const MONTHS: Record<Exclude<RecurrenceFrequency, 'EVERY_N_DAYS'>, number> = { MONTHLY: 1, QUARTERLY: 3, SEMIANNUAL: 6, ANNUAL: 12 };
const MAX_INDEX = 100_000;

const check = compileStrict({
  type: 'object', additionalProperties: false, required: ['frequency', 'intervalDays', 'anchorUtc'],
  properties: { frequency: { enum: [...RECURRENCE_FREQUENCIES] }, intervalDays: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 7, maximum: 366 }] }, anchorUtc: { type: 'string', pattern: UTC_ISO_PATTERN } },
});

export function validateRecurrence(input: unknown): Validation<RecurrenceRule> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('RECURRENCE_INVALID_SHAPE');
  const errors = check(input);
  if (errors.length > 0) return fail(...errors);
  const r = input as RecurrenceRule;
  if (parseUtcIso(r.anchorUtc) === null) return fail('RECURRENCE_ANCHOR_NOT_UTC');
  if (r.frequency === 'EVERY_N_DAYS' && r.intervalDays === null) return fail('RECURRENCE_INTERVAL_REQUIRED');
  if (r.frequency !== 'EVERY_N_DAYS' && r.intervalDays !== null) return fail('RECURRENCE_INTERVAL_NOT_ALLOWED');
  return { ok: true, value: Object.freeze({ frequency: r.frequency, intervalDays: r.intervalDays, anchorUtc: new Date(parseUtcIso(r.anchorUtc) as number).toISOString() }) };
}

/** Start of instance `index` (0-based) in epoch ms, always derived from the anchor. */
export function instanceStartMs(rule: RecurrenceRule, index: number): number {
  if (!Number.isInteger(index) || index < 0 || index > MAX_INDEX) throw new Error('RECURRENCE_INDEX_INVALID');
  const a = parseUtcIso(rule.anchorUtc);
  if (a === null) throw new Error('RECURRENCE_ANCHOR_NOT_UTC');
  if (rule.frequency === 'EVERY_N_DAYS') return a + index * (rule.intervalDays as number) * DAY;
  const d = new Date(a);
  const total = d.getUTCMonth() + index * MONTHS[rule.frequency];
  const year = d.getUTCFullYear() + Math.floor(total / 12), month = total % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(d.getUTCDate(), lastDay), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

export function instanceWindow(rule: RecurrenceRule, index: number, dueOffsetDays: number): InstanceWindow {
  if (!Number.isInteger(dueOffsetDays) || dueOffsetDays < 1 || dueOffsetDays > 366) throw new Error('RECURRENCE_DUE_OFFSET_INVALID');
  const s = instanceStartMs(rule, index), e = instanceStartMs(rule, index + 1);
  const due = s + dueOffsetDays * DAY;
  return { index, periodStartUtc: new Date(s).toISOString(), periodEndUtc: new Date(e).toISOString(), dueAtUtc: new Date(Math.min(due, e)).toISOString() };
}

/** Largest index whose start is <= now, or -1 before the anchor. */
export function currentInstanceIndex(rule: RecurrenceRule, nowMs: number): number {
  if (!Number.isFinite(nowMs)) throw new Error('RECURRENCE_NOW_INVALID');
  if (nowMs < instanceStartMs(rule, 0)) return -1;
  let lo = 0, hi = 1;
  while (hi < MAX_INDEX && instanceStartMs(rule, hi) <= nowMs) { lo = hi; hi *= 2; }
  hi = Math.min(hi, MAX_INDEX);
  while (lo < hi - 1) { const mid = (lo + hi) >> 1; if (instanceStartMs(rule, mid) <= nowMs) lo = mid; else hi = mid; }
  return lo;
}

export type NextInstance =
  | { status: 'NOT_YET_DUE'; firstInstanceStartUtc: string }
  | { status: 'UP_TO_DATE'; nextStartsAtUtc: string }
  | { status: 'DUE'; instance: InstanceWindow; skipped: number[]; skippedCount: number }
  | { status: 'CLOCK_REGRESSION'; lastCreatedAtUtc: string };

/** What instance (if any) should exist at `nowUtc`, given the last instance created. No side effect: the caller decides whether to create it. */
export function nextInstanceToCreate(rule: RecurrenceRule, dueOffsetDays: number, nowUtc: string, last: { index: number; createdAtUtc: string } | null): NextInstance {
  const now = parseUtcIso(nowUtc);
  if (now === null) throw new Error('RECURRENCE_NOW_INVALID');
  if (last) {
    const lc = parseUtcIso(last.createdAtUtc);
    if (lc === null || !Number.isInteger(last.index) || last.index < 0) throw new Error('RECURRENCE_LAST_INVALID');
    if (now < lc) return { status: 'CLOCK_REGRESSION', lastCreatedAtUtc: last.createdAtUtc };
  }
  const cur = currentInstanceIndex(rule, now);
  if (cur < 0) return { status: 'NOT_YET_DUE', firstInstanceStartUtc: new Date(instanceStartMs(rule, 0)).toISOString() };
  if (last && cur <= last.index) return { status: 'UP_TO_DATE', nextStartsAtUtc: new Date(instanceStartMs(rule, last.index + 1)).toISOString() };
  const from = last ? last.index + 1 : cur;
  const skippedAll = cur - from;
  const skipped: number[] = []; for (let i = from; i < cur && skipped.length < 100; i++) skipped.push(i);
  return { status: 'DUE', instance: instanceWindow(rule, cur, dueOffsetDays), skipped, skippedCount: skippedAll };
}

/** Stable campaign key of series instance `index`: the idempotency anchor of that instance. */
export const seriesCampaignKey = (seriesId: string, index: number): string => {
  if (typeof seriesId !== 'string' || !/^[A-Za-z0-9._-]{1,48}$/.test(seriesId) || !Number.isInteger(index) || index < 0 || index > MAX_INDEX) throw new Error('SERIES_KEY_INVALID');
  return `${seriesId}-i${String(index).padStart(6, '0')}`;
};
