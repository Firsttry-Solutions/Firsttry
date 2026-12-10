/** WS6 (XP22 rank 3) M365 subscribedSkus + usage CSV fixtures and the platform-neutral licence-waste calculator. FAKE fixtures; no price invented; no platform support claimed. */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { buildHolders, parseActiveUserDetailCsv, parseCsv, parseSubscribedSkus, parseUsersWithLicences } from '../../../src/domain/platform/adapters/m365';
import { computeLicenceWaste, type WasteInput } from '../../../src/domain/platform/licenceWaste';
import { ACTIVE_USER_CSV, SENTINELS, SKU, SUBSCRIBED_SKUS, TENANT, USERS } from '../../support/platform/m365Fixtures.mts';

const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'm365-test-secret').update(m).digest('hex') };
const ASOF = '2026-12-10T00:00:00Z';
const setup = () => { const skus = parseSubscribedSkus(SUBSCRIBED_SKUS), usage = parseActiveUserDetailCsv(ACTIVE_USER_CSV), users = parseUsersWithLicences(USERS); return { skus, usage, users, h: buildHolders(TENANT, usage, users, hmac) }; };
const input = (o: Partial<WasteInput> = {}): WasteInput => { const s = setup(); return { products: s.skus.products, holders: s.h.holders, activityWindowDays: 180, inactiveThresholdDays: 90, asOfUtc: ASOF, ...o }; };
const get = (r: any, id: string) => r.products.find((p: any) => p.id === id);

describe('M365 parsers', () => {
  it('subscribedSkus: enabled SKUs give unit counts; a non-Enabled SKU is not billing-comparable; duplicates and malformed rows are skipped', () => {
    const s = parseSubscribedSkus(SUBSCRIBED_SKUS);
    expect(s.products.length).toBe(5); expect(s.notComparable).toEqual(['SPE_E3']);
    expect(s.products.find((p) => p.id === SKU.SUSP)).toMatchObject({ enabledUnits: null, consumedUnits: 20 });
    expect(s.products.find((p) => p.id === SKU.E3)).toMatchObject({ enabledUnits: 10, consumedUnits: 5, label: 'ENTERPRISEPACK' });
    const bad = parseSubscribedSkus({ value: [SUBSCRIBED_SKUS.value[0], SUBSCRIBED_SKUS.value[0], { skuId: 'nope' }, null, { skuId: SKU.E3, skuPartNumber: 'has space' }] });
    expect(bad.products.length).toBe(1); expect(bad.skipped).toBe(4); expect(bad.reasons).toContain('RECORDS_SKIPPED_MALFORMED');
    for (const b of [null, 5, 'x', [], {}, { value: {} }]) expect(parseSubscribedSkus(b).reasons).toContain('PAGE_SHAPE_INVALID');
  });
  it('CSV: BOM, CRLF, quoted comma, deleted flag, blank vs invalid dates; latest workload date wins; header-driven', () => {
    const u = parseActiveUserDetailCsv(ACTIVE_USER_CSV); const by = (n: string) => u.rows.find((r) => r.upn.startsWith(n))!;
    expect(u.rows.length).toBe(8); expect(by('alice').lastActivityDate).toBe('2026-12-05T00:00:00Z'); expect(by('bob').lastActivityDate).toBe('2026-07-01T00:00:00Z');
    expect(by('carol').lastActivityDate).toBeNull(); expect(by('erin').deleted).toBe(true); expect(by('ivy').lastActivityDate).toBeNull();
    expect(u.reasons).toContain('ACTIVITY_DATE_INVALID');
    expect(parseCsv('a,b\r\n"x,1","y ""q"""\r\n')!.rows).toEqual([['x,1', 'y "q"']]);
  });
  it('CSV hostile: missing header column, no activity columns, ragged rows, NUL, empty, unterminated quote, formula-looking cells (never evaluated), oversize rows cap', () => {
    expect(parseActiveUserDetailCsv('Display Name\r\nx\r\n').reasons).toContain('CSV_HEADER_MISSING_USER_PRINCIPAL_NAME');
    expect(parseActiveUserDetailCsv('User Principal Name\r\na@x.invalid\r\n').reasons).toContain('NO_ACTIVITY_COLUMNS');
    const rag = parseActiveUserDetailCsv('User Principal Name,Teams Last Activity Date\r\na@x.invalid,2026-12-01\r\nb@x.invalid\r\n');
    expect(rag.rows.length).toBe(1); expect(rag.reasons).toContain('ROWS_SKIPPED_MALFORMED');
    for (const t of ['', 'a\u0000b', null as any, 5 as any]) expect(parseActiveUserDetailCsv(t).reasons).toEqual(['CSV_INVALID']);
    expect(parseActiveUserDetailCsv('User Principal Name,Teams Last Activity Date\r\n"unterminated,2026-12-01').reasons).toContain('ROWS_SKIPPED_MALFORMED');
    const f = parseActiveUserDetailCsv('User Principal Name,Teams Last Activity Date\r\n=cmd|calc,2026-12-01\r\n'); expect(f.rows[0].upn).toBe('=cmd|calc');
    expect(parseActiveUserDetailCsv('User Principal Name,Teams Last Activity Date\r\n' + 'a@x.invalid,2026-12-01\r\n'.repeat(3)).rows.length).toBe(3);
  });
});

describe('licence-waste calculator', () => {
  it('counts unassigned units and proven-inactive holders per product; no price means no cost and an explicit note', () => {
    const r = computeLicenceWaste(input()); if (!r.ok) throw new Error('x');
    expect(get(r, SKU.E3)).toMatchObject({ enabledUnits: 10, consumedUnits: 5, unassignedUnits: 5, overConsumedUnits: null, cost: null });
    // E3 holders: alice active, bob >90d, carol blank (window 180 >= 90 -> inactive), gina no row (unknown) -> proven inactive 2, lower bound
    expect(get(r, SKU.E3)).toMatchObject({ inactiveHolders: 2, inactiveBasis: 'LOWER_BOUND' });
    expect(get(r, SKU.E5)).toMatchObject({ enabledUnits: 4, unassignedUnits: 1, inactiveHolders: 1 });   // dave 2026-09-01 inactive, frank active, erin deleted excluded
    expect(r.priceNote).toMatch(/No price/); expect(r.totals).toEqual({});
    expect(get(r, SKU.OVER)).toMatchObject({ unassignedUnits: 0, overConsumedUnits: 1 });
    expect(get(r, SKU.SUSP)).toMatchObject({ enabledUnits: null, unassignedUnits: null });
    expect(r.unattributedHolders).toBe(2);                       // hank and ivy: activity row but no user record
    expect(r.unknown.some((u) => u.reason.startsWith('PRODUCTS_NOT_KNOWN'))).toBe(true);
  });
  it('a price exists only when the owner supplies it per product; arithmetic is exact minor units; totals are per currency/period; label is POTENTIAL, UNVERIFIED', () => {
    const r = computeLicenceWaste(input({ prices: { [SKU.E3]: { amount: '33.30', currency: 'EUR', period: 'MONTH' }, [SKU.E5]: { amount: '0.01', currency: 'USD', period: 'YEAR' } } })); if (!r.ok) throw new Error('x');
    expect(get(r, SKU.E3).cost).toMatchObject({ currency: 'EUR', unassignedMinor: '166.50', inactiveMinor: '66.60', label: 'POTENTIAL, UNVERIFIED' });
    expect(r.totals['EUR/MONTH']).toMatchObject({ unassignedMinor: '166.50', inactiveMinor: '66.60' }); expect(r.totals['USD/YEAR']).toMatchObject({ unassignedMinor: '0.01', inactiveMinor: '0.01' });
    expect(get(r, SKU.FREE).cost).toBeNull(); expect(r.priceNote).toBeNull();
    const ign = computeLicenceWaste(input({ prices: { 'not-a-sku': { amount: '5', currency: 'EUR', period: 'MONTH' } } })); if (!ign.ok) throw new Error('x'); expect(ign.unknown.some((u) => u.reason === 'PRICE_FOR_UNKNOWN_PRODUCT_IGNORED')).toBe(true);
  });
  it('hostile inputs: invalid price shapes, floats, negatives, huge values, bad currency, bad window/threshold/asOf are rejected with fixed codes', () => {
    for (const price of [{ amount: 12.5, currency: 'EUR', period: 'MONTH' }, { amount: '-1', currency: 'EUR', period: 'MONTH' }, { amount: '0', currency: 'EUR', period: 'MONTH' }, { amount: '99999999', currency: 'EUR', period: 'MONTH' }, { amount: '1.234', currency: 'EUR', period: 'MONTH' }, { amount: '1', currency: 'eur', period: 'MONTH' }, { amount: '1', currency: 'EUR', period: 'WEEK' }, { amount: '1', currency: 'EUR', period: 'MONTH', extra: 1 }, null, 'x'])
      expect(computeLicenceWaste(input({ prices: { [SKU.E3]: price as any } })), JSON.stringify(price)).toMatchObject({ ok: false, reasons: ['PRICE_INVALID'] });
    expect(computeLicenceWaste(input({ prices: [] as any }))).toMatchObject({ ok: false });
    expect(computeLicenceWaste(input({ asOfUtc: 'yesterday' }))).toMatchObject({ ok: false, reasons: ['AS_OF_INVALID'] });
    expect(computeLicenceWaste(input({ inactiveThresholdDays: 0 }))).toMatchObject({ ok: false, reasons: ['THRESHOLD_INVALID'] });
    expect(computeLicenceWaste(input({ activityWindowDays: 1.5 }))).toMatchObject({ ok: false, reasons: ['WINDOW_INVALID'] });
  });
  it('a blank activity date proves inactivity only when the report window covers the threshold; otherwise UNKNOWN (never assumed inactive)', () => {
    const r = computeLicenceWaste(input({ activityWindowDays: 30, inactiveThresholdDays: 90 })); if (!r.ok) throw new Error('x');
    expect(get(r, SKU.E3).inactiveHolders).toBe(1);   // only bob (dated 2026-07-01) is proven inactive
    expect(r.unknown.some((u) => u.reason === 'WINDOW_SHORTER_THAN_THRESHOLD')).toBe(true); expect(get(r, SKU.E3).inactiveBasis).toBe('LOWER_BOUND');
  });
  it('counts above the safe maximum or non-integers become UNKNOWN, never summed; consumed above enabled is over-consumption, not negative waste', () => {
    const r = computeLicenceWaste({ products: [{ id: 'p', label: null, enabledUnits: 1e9, consumedUnits: 5 }, { id: 'q', label: null, enabledUnits: 5.5, consumedUnits: 1 }, { id: 'r', label: null, enabledUnits: 5, consumedUnits: 9 }], holders: [], activityWindowDays: 30, inactiveThresholdDays: 30, asOfUtc: ASOF }); if (!r.ok) throw new Error('x');
    expect(r.products.map((p) => p.unassignedUnits)).toEqual([null, null, 0]); expect(r.products[2].overConsumedUnits).toBe(4);
  });
  it('privacy and determinism: no UPN, name or object id in the result or holders; pseudonyms are platform-qualified; equal inputs give equal output', () => {
    const s = setup(); const r = computeLicenceWaste(input()); const blob = JSON.stringify([r, s.h.holders]);
    for (const x of SENTINELS) expect(blob.includes(x), x).toBe(false); expect(blob.includes('00000000-0000-4000-8000-000000000001')).toBe(false);
    expect(s.h.holders.every((h) => h.principal.platform === 'M365' && h.principal.actor.kind === 'PSEUDONYM')).toBe(true);
    expect(JSON.stringify(computeLicenceWaste(input()))).toBe(JSON.stringify(r));
    expect(s.h.unmatchedActivityRows).toBe(2); expect(s.h.usersWithoutActivityRow).toBe(1);
  });
  it('without a users list, every holder is unattributed and no product is guessed', () => {
    const usage = parseActiveUserDetailCsv(ACTIVE_USER_CSV); const h = buildHolders(TENANT, usage, null, hmac).holders;
    const r = computeLicenceWaste({ products: parseSubscribedSkus(SUBSCRIBED_SKUS).products, holders: h, activityWindowDays: 180, inactiveThresholdDays: 90, asOfUtc: ASOF }); if (!r.ok) throw new Error('x');
    expect(r.unattributedHolders).toBe(h.length); expect(r.products.every((p) => p.inactiveHolders === 0 && p.inactiveBasis === 'LOWER_BOUND')).toBe(true);
  });
});
