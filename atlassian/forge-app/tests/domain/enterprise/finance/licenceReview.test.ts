/** R77 FEAT-FIN: pure licence review model. The price is only ever the caller's; no figure without it; PARTIAL / UNKNOWN input never produces an upper figure; spreadsheet formula characters are neutralised. */
import { describe, it, expect } from 'vitest';
import { buildLicenceReview, csvCell, formatMinor, licenceReviewCsv, licenceReviewDisplay, parseLicenceRequest, MAX_PRICE_MINOR, type LicenceReviewInput } from '../../../../src/domain/enterprise/finance/licenceReview';
import { containsDirectIdentifier } from '../../../../src/domain/enterprise/actorRef';

const counts = { total: 10, active: 8, inactive: 2, byType: { atlassian: 7, customer: 2, app: 1, other: 0 }, activeByType: { atlassian: 5, customer: 2, app: 1, other: 0 } };
const accounts = (state: 'COMPLETE' | 'PARTIAL' | 'UNKNOWN' = 'COMPLETE') => ({ runId: 'r'.repeat(64), collectedAtUtc: '2026-12-01T00:00:00.000Z', state, counts });
const res = (state: string, items: unknown[]) => ({ id: 'licence', state, reason: null, readCount: items.length, unreadable: 0, pagesRead: 1, retryAfterSeconds: null, items, missingScopes: [] }) as never;
const base = (over: Partial<LicenceReviewInput> = {}): LicenceReviewInput => ({ accounts: accounts(), flagEnabled: true, licence: res('COMPLETE', [{ i: 'a', n: 'A', a: 3, b: 5 }]), groupCounts: null, request: { price: { amountMinor: 1050, currency: 'EUR', period: 'MONTH' }, assumeInactiveHoldSeats: false }, ...over });

describe('request parsing', () => {
  it('accepts a decimal string price and normalises it to integer minor units', () => {
    expect(parseLicenceRequest({})).toEqual({ ok: true, value: { price: null, assumeInactiveHoldSeats: false } });
    expect(parseLicenceRequest({ price: { amount: '12.5', currency: 'EUR', period: 'YEAR' } })).toEqual({ ok: true, value: { price: { amountMinor: 1250, currency: 'EUR', period: 'YEAR' }, assumeInactiveHoldSeats: false } });
    expect(parseLicenceRequest({ price: { amount: '0.01', currency: 'USD', period: 'MONTH' } })).toMatchObject({ ok: true, value: { price: { amountMinor: 1 } } });
    expect(parseLicenceRequest({ price: { amount: '1000000', currency: 'USD', period: 'MONTH' } })).toMatchObject({ ok: true, value: { price: { amountMinor: MAX_PRICE_MINOR } } });
  });
  it('refuses numbers, exponents, signs, spaces, too many decimals, zero, over-range, odd currency, odd period, extras and a held-seat assumption without a price', () => {
    const p = (amount: unknown, currency: unknown = 'EUR', period: unknown = 'MONTH') => parseLicenceRequest({ price: { amount, currency, period } });
    for (const a of [10, '', ' 1', '1 ', '+1', '-1', '1e2', '0x10', '1,5', '.5', '1.', '1.999', '12345678', 'NaN', 'Infinity', '٣']) expect(p(a), String(a)).toMatchObject({ ok: false });
    expect(p('0')).toMatchObject({ ok: false, reasons: ['PRICE_AMOUNT_OUT_OF_RANGE'] }); expect(p('0.00')).toMatchObject({ ok: false }); expect(p('1000000.01')).toMatchObject({ ok: false });
    for (const c of ['eur', 'EU', 'EURO', 'E1R', 5, null]) expect(p('1', c), String(c)).toMatchObject({ ok: false });
    for (const q of ['week', 'month', 5, null]) expect(p('1', 'EUR', q), String(q)).toMatchObject({ ok: false });
    expect(parseLicenceRequest({ price: { amount: '1', currency: 'EUR', period: 'MONTH', x: 1 } })).toMatchObject({ ok: false }); expect(parseLicenceRequest({ assumeInactiveHoldSeats: true })).toMatchObject({ ok: false, reasons: ['ASSUMPTION_NEEDS_PRICE'] });
    expect(parseLicenceRequest({ __proto__: null, price: 'x' } as never)).toMatchObject({ ok: false });
  });
  it('formats minor units without floating point', () => { expect(formatMinor(0)).toBe('0.00'); expect(formatMinor(5)).toBe('0.05'); expect(formatMinor(1050)).toBe('10.50'); expect(formatMinor(MAX_PRICE_MINOR * 1_000_000)).toBe('1000000000000.00'); });
});

describe('model', () => {
  it('no price: no range and no currency anywhere in the display or CSV', () => {
    const m = buildLicenceReview(base({ request: { price: null, assumeInactiveHoldSeats: false } }));
    expect(m.range).toBeNull(); const t = JSON.stringify(licenceReviewDisplay(m)) + licenceReviewCsv(m, 'h'.repeat(64)); expect(t).not.toMatch(/\bEUR\b|\bUSD\b|\d+\.\d\d (EUR|USD)/); expect(t).toMatch(/no built-in price/i);
  });
  it('COMPLETE: range is 0.00 to price x unassigned seats; the held-seat assumption adds only the inactive-state Atlassian accounts', () => {
    expect(buildLicenceReview(base()).range).toMatchObject({ from: '0.00', to: '21.00', label: 'POTENTIAL, UNVERIFIED' });   // (5-3)=2 seats x 10.50
    const held = buildLicenceReview(base({ request: { price: { amountMinor: 1050, currency: 'EUR', period: 'MONTH' }, assumeInactiveHoldSeats: true } }));
    expect(held.range!.to).toBe('42.00');   // (2 + (7-5)) x 10.50; customer and app accounts are never counted
    expect(held.assumptions.join(' ')).toMatch(/cannot confirm/);
  });
  it('an over-assigned role never gives a negative or inflated candidate; an unlimited role adds none', () => {
    const m = buildLicenceReview(base({ licence: res('COMPLETE', [{ i: 'a', n: 'A', a: 9, b: 5 }, { i: 'u', n: 'U', a: 4, b: null, c: 'UNLIMITED' }]) }));
    expect(m.candidates[0]).toMatchObject({ count: 0, countBasis: 'EXACT' }); expect(m.licence.roles[0]).toMatchObject({ overSeats: 4, unassignedSeats: 0 }); expect(m.licence.roles[1]).toMatchObject({ unlimited: true, seats: null, unassignedSeats: null });
  });
  it.each(['PARTIAL', 'UNKNOWN', 'NOT_PERMITTED', 'DISABLED'])('licence %s: no upper figure, reason stated, lower figure still 0.00', (state) => {
    const m = buildLicenceReview(base({ licence: res(state, [{ i: 'a', n: 'A', a: 3, b: 5 }]) }));
    expect(m.range).toMatchObject({ from: '0.00', to: null }); expect(m.range!.toReason).toMatch(/UNKNOWN/);
  });
  it('flag off or nothing stored: DISABLED / NOT_COLLECTED, never an empty list that reads as "no roles"', () => {
    expect(buildLicenceReview(base({ flagEnabled: false })).licence).toMatchObject({ state: 'DISABLED', roles: [] });
    expect(buildLicenceReview(base({ licence: null })).licence).toMatchObject({ state: 'NOT_COLLECTED', roles: [] });
  });
  it('partial account coverage makes the held-seat count a lower bound and blocks the upper figure', () => {
    const m = buildLicenceReview(base({ accounts: accounts('PARTIAL'), request: { price: { amountMinor: 100, currency: 'EUR', period: 'MONTH' }, assumeInactiveHoldSeats: true } }));
    expect(m.candidates[1].countBasis).toBe('LOWER_BOUND'); expect(m.range!.to).toBeNull();
    expect(buildLicenceReview(base({ accounts: null })).accounts).toMatchObject({ state: 'NOT_AVAILABLE', counts: null });
  });
  it('group member counts: zero-member groups are counted from totals only, partial reads say "at least"', () => {
    const g = (state: string) => ({ id: 'groupMemberCounts', state, reason: null, readCount: 3, unreadable: 0, pagesRead: 1, retryAfterSeconds: null, items: [{ i: 'g1', n: '', a: 0 }, { i: 'g2', n: '', a: 4 }, { i: 'g3', n: '', a: 0 }], missingScopes: [] }) as never;
    expect(buildLicenceReview(base({ groupCounts: g('COMPLETE') })).groups).toEqual({ state: 'COMPLETE', groupsRead: 3, zeroMember: 2 });
    expect(JSON.stringify(licenceReviewDisplay(buildLicenceReview(base({ groupCounts: g('PARTIAL') }))))).toMatch(/at least/);
  });
  it('the display uses only the explicit state vocabulary; no state word is invented', () => {
    const allowed = new Set(['OBSERVED', 'ATTENTION', 'UNKNOWN', 'NOT_AVAILABLE', 'PARTIAL', 'NOT_PERMITTED']);
    for (const s of ['COMPLETE', 'PARTIAL', 'NOT_PERMITTED', 'UNKNOWN', 'DISABLED']) for (const r of licenceReviewDisplay(buildLicenceReview(base({ licence: res(s, [{ i: 'a', n: 'A', a: 1, b: 2 }]) }))).sections.flatMap((x) => x.rows)) expect(allowed.has(r.state)).toBe(true);
  });
  it('carries no personal data: a name that looks like an identifier is already refused upstream, and nothing but counts and role names is read', () => {
    expect(containsDirectIdentifier('someone@example.com')).toBe(true);
    const t = JSON.stringify(buildLicenceReview(base())); expect(t).not.toMatch(/accountId|@|email/i);
  });
});

describe('CSV', () => {
  it('quotes per RFC 4180 and neutralises formula-leading characters', () => {
    expect(csvCell('plain')).toBe('plain'); expect(csvCell('a,b')).toBe('"a,b"'); expect(csvCell('say "x"')).toBe('"say ""x"""'); expect(csvCell('l1\nl2')).toBe('"l1\nl2"'); expect(csvCell(null)).toBe(''); expect(csvCell(0)).toBe('0');
    for (const c of ['=1+1', '+1', '-1', '@x', '\tx', '\rx']) expect(csvCell(c).replace(/^"/, '')[0], JSON.stringify(c)).toBe("'");
  });
  it('has a fixed header, the notice rows come first, and the hash is stated as unpinned', () => {
    const lines = licenceReviewCsv(buildLicenceReview(base()), 'h'.repeat(64)).split('\r\n');
    expect(lines[0]).toBe('section,item,state,value,note'); expect(lines[1]).toMatch(/^NOTICE,figures,POTENTIAL_UNVERIFIED|^NOTICE,figures,"?POTENTIAL, UNVERIFIED/); expect(lines[2]).toMatch(/not tamper-evident/);
  });
});
