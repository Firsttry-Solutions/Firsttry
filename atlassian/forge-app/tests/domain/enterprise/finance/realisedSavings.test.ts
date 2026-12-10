/**
 * R77 WS4 XP09: realised change = before/after delta of two COMMITTED collections' stored account counts. A currency figure needs the administrator's typed price AND the stated seat assumption;
 * either side incomplete / non-reconciling / missing / not earlier gives UNKNOWN; an increase never becomes a negative saving; "inactive" is never "unused". Pure model, synthetic counts.
 */
import { describe, it, expect } from 'vitest';
import { buildRealisedSavings, parseCompare, REALISED_LABEL, MAX_REALISED_COUNT } from '../../../../src/domain/enterprise/finance/realisedSavings';
import { buildLicenceReview, licenceReviewCsv, licenceReviewDisplay, parseLicenceRequest, type LicenceReviewInput } from '../../../../src/domain/enterprise/finance/licenceReview';
import type { RunPoint, AccountCounts } from '../../../../src/domain/enterprise/access/utilisation';

const mk = (atl: number, activeAtl: number, extra = { customer: 2, app: 1 }): AccountCounts => ({ total: atl + extra.customer + extra.app, active: activeAtl + extra.customer + extra.app, inactive: atl - activeAtl,
  byType: { atlassian: atl, customer: extra.customer, app: extra.app, other: 0 }, activeByType: { atlassian: activeAtl, customer: extra.customer, app: extra.app, other: 0 } });
const pt = (runId: string, at: string, counts: AccountCounts, state: RunPoint['state'] = 'COMPLETE'): RunPoint => ({ runId, collectedAtUtc: at, state, counts });
const A = pt('run-before-0001', '2026-11-01T00:00:00.000Z', mk(50, 40));
const B = pt('run-after--0002', '2026-12-01T00:00:00.000Z', mk(50, 33));
const cmp = { beforeRunId: A.runId, afterRunId: B.runId };
const EUR = { amountMinor: 1050, currency: 'EUR', period: 'MONTH' as const };

describe('compare parsing', () => {
  it('accepts exactly two distinct run ids', () => { expect(parseCompare(cmp)).toEqual({ ok: true, value: cmp }); });
  it.each([
    [null, 'COMPARE_INVALID'], [[], 'COMPARE_INVALID'], ['x', 'COMPARE_INVALID'], [{ beforeRunId: 'a'.repeat(8), afterRunId: 'b'.repeat(8), x: 1 }, 'COMPARE_UNKNOWN_FIELD'],
    [{ beforeRunId: 1, afterRunId: 'b'.repeat(8) }, 'COMPARE_RUN_ID_INVALID'], [{ beforeRunId: 'a b', afterRunId: 'b'.repeat(8) }, 'COMPARE_RUN_ID_INVALID'], [{ beforeRunId: '', afterRunId: 'b'.repeat(8) }, 'COMPARE_RUN_ID_INVALID'],
    [{ beforeRunId: 'a'.repeat(129), afterRunId: 'b' }, 'COMPARE_RUN_ID_INVALID'], [{ beforeRunId: "a'; DROP", afterRunId: 'b' }, 'COMPARE_RUN_ID_INVALID'], [{ beforeRunId: 'same-run-id', afterRunId: 'same-run-id' }, 'COMPARE_SAME_RUN'], [{ beforeRunId: 'a' }, 'COMPARE_RUN_ID_INVALID'],
  ])('refuses %j with %s', (c, reason) => { expect(parseCompare(c)).toEqual({ ok: false, reasons: [reason] }); });
  it('the request parser carries compare, needs a price and compare for the seat assumption, and stays unchanged without them', () => {
    expect(parseLicenceRequest({})).toEqual({ ok: true, value: { price: null, assumeInactiveHoldSeats: false } });
    expect(parseLicenceRequest({ compare: cmp })).toEqual({ ok: true, value: { price: null, assumeInactiveHoldSeats: false, compare: cmp } });
    expect(parseLicenceRequest({ assumeActiveHoldSeats: true })).toEqual({ ok: false, reasons: ['ASSUMPTION_NEEDS_COMPARE'] });
    expect(parseLicenceRequest({ compare: cmp, assumeActiveHoldSeats: true })).toEqual({ ok: false, reasons: ['ASSUMPTION_NEEDS_PRICE'] });
    expect(parseLicenceRequest({ compare: cmp, assumeActiveHoldSeats: 'yes' })).toEqual({ ok: false, reasons: ['ASSUMPTION_INVALID'] });
    expect(parseLicenceRequest({ compare: { beforeRunId: 'x' } })).toMatchObject({ ok: false });
    expect(parseLicenceRequest({ compare: cmp, price: { amount: '10.50', currency: 'EUR', period: 'MONTH' }, assumeActiveHoldSeats: true })).toMatchObject({ ok: true, value: { compare: cmp, assumeActiveHoldSeats: true } });
  });
});

describe('realised change (XP09)', () => {
  it('two COMPLETE reconciling collections: observed delta without any figure when no price is entered', () => {
    const r = buildRealisedSavings([A, B], cmp, null, false);
    expect(r.state).toBe('MEASURED'); expect(r.delta).toEqual({ activePrimary: -7, active: -7, inactiveState: 7, total: 0 }); expect(r.reduction).toBe(7);
    expect(r.figure).toBeNull(); expect(r.figureReason).toBe('PRICE_NOT_ENTERED'); expect(JSON.stringify(r)).not.toMatch(/\bEUR\b|\bUSD\b/);
  });
  it('a price without the stated seat assumption gives no figure; price plus assumption gives exact reduction x price labelled unverified', () => {
    const no = buildRealisedSavings([A, B], cmp, EUR, false); expect(no.figure).toBeNull(); expect(no.figureReason).toBe('SEAT_ASSUMPTION_NOT_STATED');
    const yes = buildRealisedSavings([A, B], cmp, EUR, true);
    expect(yes.figure).toMatchObject({ amount: '73.50', currency: 'EUR', period: 'MONTH', label: REALISED_LABEL }); expect(yes.figure!.basis).toMatch(/7 fewer active primary-type account/); expect(yes.figure!.basis).toMatch(/your stated assumption/);
  });
  it('the series order does not matter; the first/second ids decide before/after', () => {
    expect(buildRealisedSavings([B, A], cmp, EUR, true).figure!.amount).toBe('73.50');
  });
  it('an increase is stated and never a negative or invented saving: figure 0.00', () => {
    const up = pt('run-after--0003', '2026-12-02T00:00:00.000Z', mk(50, 45));
    const r = buildRealisedSavings([A, up], { beforeRunId: A.runId, afterRunId: up.runId }, EUR, true);
    expect(r.state).toBe('MEASURED'); expect(r.delta!.activePrimary).toBe(5); expect(r.reduction).toBe(0); expect(r.figure!.amount).toBe('0.00'); expect(r.figure!.basis).toMatch(/ROSE by 5/); expect(JSON.stringify(r)).not.toMatch(/-\d+\.\d\d/);
  });
  it('no change at all is 0 and 0.00, not UNKNOWN', () => {
    const same = pt('run-after--0004', '2026-12-02T00:00:00.000Z', mk(50, 40)); const r = buildRealisedSavings([A, same], { beforeRunId: A.runId, afterRunId: same.runId }, EUR, true);
    expect(r.reduction).toBe(0); expect(r.figure!.amount).toBe('0.00');
  });
  it.each([['PARTIAL'], ['UNKNOWN']] as const)('either side %s gives UNKNOWN with the reason and never a figure or delta', (state) => {
    for (const [bs, as, key] of [[state, 'COMPLETE', 'BEFORE_COVERAGE_'], ['COMPLETE', state, 'AFTER_COVERAGE_']] as const) {
      const r = buildRealisedSavings([{ ...A, state: bs }, { ...B, state: as }], cmp, EUR, true);
      expect(r).toMatchObject({ state: 'UNKNOWN', delta: null, reduction: null, figure: null, figureReason: 'CHANGE_UNKNOWN' }); expect(r.unknownReasons).toEqual([`${key}${state}`]);
    }
  });
  it('a run that is not committed / outside the window is UNKNOWN (never zero); both missing lists both', () => {
    expect(buildRealisedSavings([A], cmp, EUR, true)).toMatchObject({ state: 'UNKNOWN', unknownReasons: ['AFTER_NOT_COMMITTED_OR_OUTSIDE_WINDOW'], figure: null });
    expect(buildRealisedSavings([], cmp, EUR, true).unknownReasons).toEqual(['BEFORE_NOT_COMMITTED_OR_OUTSIDE_WINDOW', 'AFTER_NOT_COMMITTED_OR_OUTSIDE_WINDOW']);
  });
  it('counts that do not reconcile, negative, fractional or huge counts are UNKNOWN', () => {
    const bad = (c: AccountCounts) => buildRealisedSavings([A, pt(B.runId, B.collectedAtUtc, c)], cmp, EUR, true);
    expect(bad({ ...mk(50, 33), total: 999 }).unknownReasons).toContain('AFTER_COUNTS_DO_NOT_RECONCILE');
    const huge = mk(50, 33); const h = { ...huge, activeByType: { ...huge.activeByType, atlassian: MAX_REALISED_COUNT + 1 }, active: huge.active - 33 + MAX_REALISED_COUNT + 1 };
    expect(bad(h as AccountCounts).figure).toBeNull();
    const neg = bad({ ...mk(50, 33), activeByType: { atlassian: -3, customer: 2, app: 1, other: 0 }, active: 0, inactive: 53, total: 53 }); expect(neg.state).toBe('UNKNOWN'); expect(neg.figure).toBeNull();
    const frac = bad({ ...mk(50, 33), active: 36.5 } as AccountCounts); expect(frac.state).toBe('UNKNOWN');
  });
  it('after must be strictly later than before (equal and reversed are UNKNOWN, not a negative delta)', () => {
    expect(buildRealisedSavings([A, B], { beforeRunId: B.runId, afterRunId: A.runId }, EUR, true)).toMatchObject({ state: 'UNKNOWN', unknownReasons: ['AFTER_IS_NOT_LATER_THAN_BEFORE'], figure: null });
    const same = pt('run-after--0005', A.collectedAtUtc, mk(50, 33)); expect(buildRealisedSavings([A, same], { beforeRunId: A.runId, afterRunId: same.runId }, EUR, true).state).toBe('UNKNOWN');
  });
  it('large but allowed counts multiply exactly (no float rounding)', () => {
    const big = pt('run-big-before-1', '2026-01-01T00:00:00.000Z', mk(MAX_REALISED_COUNT - 10, MAX_REALISED_COUNT - 10, { customer: 0, app: 0 }));
    const small = pt('run-big-after--2', '2026-02-01T00:00:00.000Z', mk(MAX_REALISED_COUNT - 10, 0, { customer: 0, app: 0 }));
    expect(buildRealisedSavings([big, small], { beforeRunId: big.runId, afterRunId: small.runId }, { amountMinor: 100_000_000, currency: 'EUR', period: 'YEAR' }, true).figure!.amount).toBe(String(BigInt(MAX_REALISED_COUNT - 10) * 1_000_000n) + '.00');
  });
  it('inactive is never called unused: no figure or wording ties the change to non-use or promises a saving', () => {
    const r = buildRealisedSavings([A, B], cmp, EUR, true); const t = JSON.stringify(r);
    expect(t).not.toMatch(/\b(you (will|can) save|guaranteed|saves you)\b/i); expect(t).not.toMatch(/inactive[^.]{0,40}(equals?|means|=) unused/i); expect(t).toMatch(/not a count of billed seats/); expect(t).toMatch(/does not know why/);
    expect(r.limits.join(' ')).toMatch(/says nothing about whether the person used the platform/);
  });
});

describe('inside the licence review (display, CSV)', () => {
  const input = (compare: boolean, price: boolean, assume: boolean, series: RunPoint[] = [A, B]): LicenceReviewInput => ({ accounts: { runId: B.runId, collectedAtUtc: B.collectedAtUtc, state: 'COMPLETE', counts: B.counts }, flagEnabled: false, licence: null, groupCounts: null, series,
    request: { price: price ? { amountMinor: 1050, currency: 'EUR', period: 'MONTH' } : null, assumeInactiveHoldSeats: false, ...(compare ? { compare: cmp } : {}), ...(assume ? { assumeActiveHoldSeats: true as const } : {}) } });
  it('no compare: model has no realised key and no change section; collections are listed when a series is given', () => {
    const m = buildLicenceReview(input(false, false, false)); expect('realised' in m).toBe(false); expect(m.collections!.map((c) => c.runId)).toEqual([A.runId, B.runId]);
    expect(licenceReviewDisplay(m).sections.some((s) => s.heading.startsWith('Change between'))).toBe(false); expect(licenceReviewCsv(m, 'h')).not.toMatch(/REALISED/);
    expect('collections' in buildLicenceReview({ ...input(false, false, false), series: undefined })).toBe(false);
  });
  it('display and CSV keep the delta (OBSERVED_DELTA) apart from the owner-priced figure and state the limits', () => {
    const m = buildLicenceReview(input(true, true, true)); const sec = licenceReviewDisplay(m).sections.find((s) => s.heading.startsWith('Change between'))!; const t = JSON.stringify(sec);
    expect(t).toMatch(/OBSERVED CHANGE, OWNER-PRICED, UNVERIFIED: 73\.50 EUR per month/); expect(t).toMatch(/Not a verified saving/); expect(sec.rows.filter((r) => r.label.startsWith('Limit')).length).toBe(5);
    const csv = licenceReviewCsv(m, 'h'); const lines = csv.split('\r\n');
    expect(lines.find((l) => l.startsWith('REALISED,active_atlassian_change_abs'))).toMatch(/^REALISED,active_atlassian_change_abs,OBSERVED_DELTA,7,"?DECREASE after minus before.*,OBSERVED_DELTA$/);
    expect(lines.find((l) => l.startsWith('REALISED_FIGURE,EUR_per_month'))).toMatch(/,73\.50,.*,OWNER_PRICED_DELTA_UNVERIFIED$/); expect(lines.filter((l) => l.startsWith('REALISED_LIMIT')).length).toBe(5);
    expect(lines.find((l) => l.startsWith('REQUEST,assume_active_hold_seats'))).toMatch(/OWNER_ENTERED,true/);
  });
  it('UNKNOWN comparison shows no figure row value and no delta rows in display or CSV', () => {
    const m = buildLicenceReview(input(true, true, true, [{ ...A, state: 'PARTIAL' }, B])); const d = JSON.stringify(licenceReviewDisplay(m)); const csv = licenceReviewCsv(m, 'h');
    expect(d).toMatch(/Change: UNKNOWN/); expect(d).toMatch(/BEFORE_COVERAGE_PARTIAL/); expect(d).not.toMatch(/73\.50/); expect(csv).not.toMatch(/active_atlassian_change_abs/); expect(csv).toMatch(/REALISED,change,UNKNOWN/); expect(csv).toMatch(/REALISED_FIGURE,currency_figure,NOT_AVAILABLE/); expect(csv).not.toMatch(/REALISED_FIGURE,EUR/); expect(csv).toMatch(/assume_active_hold_seats,OWNER_ENTERED,true/);
  });
  it('hostile run ids cannot reach the CSV as formulas (parse refuses them; stored ids are neutralised)', () => {
    expect(parseLicenceRequest({ compare: { beforeRunId: '=cmd|x', afterRunId: 'run-after--0002' } })).toMatchObject({ ok: false });
    const evil = pt('=HYPERLINK-evil-run', '2026-12-05T00:00:00.000Z', mk(50, 30)); const m = buildLicenceReview({ ...input(false, false, false, [A, evil]), request: { price: null, assumeInactiveHoldSeats: false, compare: { beforeRunId: A.runId, afterRunId: evil.runId } } });
    const csv = licenceReviewCsv(m, 'h'); for (const l of csv.split('\r\n').filter(Boolean)) for (const cell of l.split(',')) expect(cell).not.toMatch(/^[=+@]/);
  });
});
