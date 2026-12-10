/**
 * R77 FEAT-FIN licence and seat review through the REAL registry (central guard, authorisation, licence evidence) over a synthetic tenant and the virtual clock. Local harness proof only: NOT hosted, NOT a real Jira.
 * Stored-evidence reads, owner-entered price only, POTENTIAL/UNVERIFIED wording, unsigned export wording, installation isolation, bounded output, lapse matrix, no new storage key.
 */
import { describe, it, expect, vi } from 'vitest';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { canonicalJson, sha256Hex } from '../../../src/domain/enterprise/canonical';
import { extendedDatasetKey } from '../../../src/domain/enterprise/storageKeys';
import { findProhibitedClaims, findUnsignedContextOverclaims } from '../../../src/domain/enterprise/reporting/claimsGuard';

const who = { accountId: 'SYN_admin' };
const spec = (name: string) => customSpec('small', { name, users: 40, projects: 6, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 } as never);
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); }
const ON = { extraEnv: { ENTERPRISE_EXTENDED_DATASETS: 'true' } };
const entry = (i: string, n: string, a: number | null, b: number | null, c: string | null = null) => ({ i, n, a, b, c });
const result = (id: string, state: string, items: unknown[], reason: string | null = null) => ({ id, state, reason, readCount: items.length, unreadable: 0, pagesRead: 1, retryAfterSeconds: null, items, missingScopes: [] });
const seed = (a: any, id: string, state: string, items: unknown[], reason: string | null = null) => a.rt.kv.set(extendedDatasetKey(id), { schema: 'ft.extended-dataset@1', collectedAtUtc: '2026-12-01T10:00:00.000Z', result: result(id, state, items, reason) });
const ROLES = [entry('jira-software', 'Jira Software', 40, 50), entry('jira-servicedesk', 'Jira Service Management', 7, null, 'UNLIMITED'), entry('jira-core', 'Jira Work Management', 12, 10)];
const PRICE = { amount: '10.00', currency: 'EUR', period: 'MONTH' };
const TOKENS = /\b(you (will|can) save|will save|guaranteed|you save|saves you)\b/i;   // promise wording; "not a verified saving" and "not tamper-evident" are the negated, required limits

describe('FEAT-FIN licence review', () => {
  it('without stored evidence: accounts NOT_AVAILABLE, licence DISABLED, no price means no figure and no currency; nothing to export', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('fin1') as never });
    const r = (await a.call('ft_getLicenceReview_v1', {}, who)).data;
    expect(r.accounts).toMatchObject({ state: 'NOT_AVAILABLE', counts: null }); expect(r.licence.state).toBe('DISABLED'); expect(r.range).toBeNull(); expect(r.priceEntered).toBe(false);
    const rows = r.display.sections.flatMap((s: any) => s.rows); expect(rows.some((x: any) => x.state === 'NOT_AVAILABLE')).toBe(true);
    expect(JSON.stringify(r.display)).toMatch(/FirstTry has no built-in price/); expect(JSON.stringify(r.display)).not.toMatch(/[$€£]|\bEUR\b|\bUSD\b/);
    expect(await a.call('ft_exportLicenceReview_v1', { format: 'CSV' }, who)).toMatchObject({ ok: false, code: 'NOTHING_TO_EXPORT' });
  }, 120000);

  it('counts equal the utilisation review and reconcile; unknowns stay UNKNOWN; no price, no figure; no person identifier; group membership per account is UNKNOWN', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('fin2') as never }); await full(a, 'fin2-full-0001');
    const r = (await a.call('ft_getLicenceReview_v1', {}, who)).data; const u = (await a.call('ft_getUtilisationReview_v1', {}, who)).data.series.at(-1);
    expect(r.accounts.counts).toEqual(u.counts); expect(r.accounts.reconciles).toBe(true); expect(r.accounts.runId).toBe(u.runId);
    const t = JSON.stringify(r); expect(t).not.toMatch(/SYN_|accountId|"email|@[a-z]+\.[a-z]/i); expect(t).toMatch(/Group membership of any single account/); expect(t).toMatch(/Last active \/ last login/);
    expect(r.candidates.find((c: any) => c.id === 'UNASSIGNED_SEATS')).toMatchObject({ count: null, countBasis: 'UNKNOWN' });
    expect(r.candidates.find((c: any) => c.id === 'INACTIVE_STATE_ACCOUNTS').includedInRange).toBe(false);
    expect(r.range).toBeNull();
  }, 200000);

  it('cost model: only the entered price, 0.00 to a stated upper figure labelled POTENTIAL, UNVERIFIED, assumptions listed; the held-seat assumption changes the range only when stated', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('fin3') as never, ...ON } as never); await full(a, 'fin3-full-0001');
    await seed(a, 'licence', 'COMPLETE', ROLES);
    const base = (await a.call('ft_getLicenceReview_v1', {}, who)).data;
    expect(base.licence.state).toBe('COMPLETE'); expect(base.licence.roles.find((x: any) => x.key === 'jira-core')).toMatchObject({ overSeats: 2, unassignedSeats: 0 });
    expect(base.candidates.find((c: any) => c.id === 'UNASSIGNED_SEATS')).toMatchObject({ count: 10, countBasis: 'EXACT' });   // 50-40 only; unlimited and over-assigned roles add none
    const priced = (await a.call('ft_getLicenceReview_v1', { price: PRICE }, who)).data;
    expect(priced.range).toEqual({ from: '0.00', to: '100.00', toReason: null, currency: 'EUR', period: 'MONTH', label: 'POTENTIAL, UNVERIFIED' });
    const txt = JSON.stringify(priced.display); expect(txt).toMatch(/POTENTIAL, UNVERIFIED: 0\.00 to 100\.00 EUR per month/); expect(txt).toMatch(/not a saving, not a quote/); expect(txt).toMatch(/Assumption 1/); expect(txt).not.toMatch(TOKENS);
    const inactiveAtl = priced.accounts.counts.byType.atlassian - priced.accounts.counts.activeByType.atlassian;
    const held = (await a.call('ft_getLicenceReview_v1', { price: PRICE, assumeInactiveHoldSeats: true }, who)).data;
    expect(held.range.to).toBe(`${(10 + inactiveAtl) * 10}.00`); expect(held.assumptions.length).toBe(priced.assumptions.length + 1);
    expect((await a.call('ft_getLicenceReview_v1', { price: { amount: '12.5', currency: 'USD', period: 'YEAR' } }, who)).data.range).toMatchObject({ to: '125.00', period: 'YEAR', currency: 'USD' });
    // nothing is stored by asking: a second call with no price shows no trace of the first price
    expect(JSON.stringify((await a.call('ft_getLicenceReview_v1', {}, who)).data)).not.toMatch(/\b(100\.00|125\.00|EUR|USD)\b/);
  }, 300000);

  it('PARTIAL / NOT_PERMITTED / UNKNOWN / not collected licence data never yields an upper figure; states use the explicit vocabulary', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('fin4') as never, ...ON } as never); await full(a, 'fin4-full-0001');
    for (const [state, rowState] of [['PARTIAL', 'PARTIAL'], ['NOT_PERMITTED', 'NOT_PERMITTED'], ['UNKNOWN', 'UNKNOWN']] as const) {
      await seed(a, 'licence', state, state === 'PARTIAL' ? ROLES : [], state === 'NOT_PERMITTED' ? 'SCOPE_MISSING' : null);
      const r = (await a.call('ft_getLicenceReview_v1', { price: PRICE }, who)).data;
      expect(r.range).toMatchObject({ from: '0.00', to: null, label: 'POTENTIAL, UNVERIFIED' }); expect(r.range.toReason).toMatch(/UNKNOWN/);
      const lic = r.display.sections.find((s: any) => s.heading.startsWith('Seats by application role')).rows[0]; expect(lic.state).toBe(rowState);
      expect(JSON.stringify(r.display)).not.toMatch(/to \d+\.\d\d EUR/);
    }
    await a.rt.kv.delete?.(extendedDatasetKey('licence'));
    const none = (await a.call('ft_getLicenceReview_v1', { price: PRICE }, who)).data; expect(none.licence.state).toBe('NOT_COLLECTED'); expect(none.range.to).toBeNull();
  }, 300000);

  it('bounded: more than 50 roles are cut and the cut is disclosed (the upper figure is then UNKNOWN)', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('fin5') as never, ...ON } as never); await full(a, 'fin5-full-0001');
    await seed(a, 'licence', 'COMPLETE', Array.from({ length: 120 }, (_, i) => entry(`role-${i}`, `Role ${i}`, 1, 5)));
    const r = (await a.call('ft_getLicenceReview_v1', { price: PRICE }, who)).data;
    expect(r.licence.roles).toHaveLength(50); expect(r.licence.rolesTruncated).toBe(true); expect(r.range.to).toBeNull(); expect(JSON.stringify(r.display)).toMatch(/Role list cut/);
  }, 200000);

  it('hostile requests are refused with a named reason and nothing is read', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('fin6') as never });
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ z: 1 }, 'REQUEST_UNKNOWN_FIELD'], [{ price: 12 }, 'PRICE_INVALID'], [{ price: [] }, 'PRICE_INVALID'], [{ price: { amount: 12.5, currency: 'EUR', period: 'MONTH' } }, 'PRICE_AMOUNT_INVALID'],
      [{ price: { amount: '-1', currency: 'EUR', period: 'MONTH' } }, 'PRICE_AMOUNT_INVALID'], [{ price: { amount: '1e3', currency: 'EUR', period: 'MONTH' } }, 'PRICE_AMOUNT_INVALID'], [{ price: { amount: '0', currency: 'EUR', period: 'MONTH' } }, 'PRICE_AMOUNT_OUT_OF_RANGE'],
      [{ price: { amount: '1.234', currency: 'EUR', period: 'MONTH' } }, 'PRICE_AMOUNT_INVALID'], [{ price: { amount: '99999999', currency: 'EUR', period: 'MONTH' } }, 'PRICE_AMOUNT_INVALID'], [{ price: { amount: '1000000.01', currency: 'EUR', period: 'MONTH' } }, 'PRICE_AMOUNT_OUT_OF_RANGE'],
      [{ price: { amount: '1', currency: 'eur', period: 'MONTH' } }, 'PRICE_CURRENCY_INVALID'], [{ price: { amount: '1', currency: 'EURO', period: 'MONTH' } }, 'PRICE_CURRENCY_INVALID'], [{ price: { amount: '1', currency: 'EUR', period: 'WEEK' } }, 'PRICE_PERIOD_INVALID'],
      [{ price: { amount: '1', currency: 'EUR', period: 'MONTH', extra: 1 } }, 'PRICE_INVALID'], [{ assumeInactiveHoldSeats: true }, 'ASSUMPTION_NEEDS_PRICE'], [{ price: PRICE, assumeInactiveHoldSeats: 'yes' }, 'ASSUMPTION_INVALID'],
    ];
    for (const [p, reason] of bad) { const r = await a.call('ft_getLicenceReview_v1', p, who); expect(r, JSON.stringify(p)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); expect(r.reasons, JSON.stringify(p)).toContain(reason); }
    for (const p of [{}, { format: 'XML' }, { format: 'csv' }, { format: 'CSV', price: 5 }]) expect(await a.call('ft_exportLicenceReview_v1', p, who), JSON.stringify(p)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
  }, 120000);

  it('export: JSON hash verifies, audited once, UNSIGNED and not anchored with honest wording; CSV neutralises formula cells; no overclaim in either', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('fin7') as never, ...ON } as never); await full(a, 'fin7-full-0001');
    await seed(a, 'licence', 'COMPLETE', [entry('x1', '=HYPERLINK("http://x")', 3, 5), entry('x2', '+SUM(A1)', 1, 2), entry('x3', 'Role, "quoted"', 0, 1)]);
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const j = (await a.call('ft_exportLicenceReview_v1', { format: 'JSON', price: PRICE }, who)).data;
    const c = (await a.call('ft_exportLicenceReview_v1', { format: 'CSV', price: PRICE }, who)).data;
    const events = spy.mock.calls.map((x) => String(x[0])).filter((l) => l.includes('LICENCE_REVIEW_EXPORTED')); spy.mockRestore();
    expect(events).toHaveLength(2);
    const { contentHash, ...body } = j.document; expect(contentHash).toBe(sha256Hex(canonicalJson(body))); expect(j.document.schema).toBe('ft.licence-review-export@1');
    expect(j.document.integrity).toMatchObject({ anchored: false, signed: false }); expect(j.text).toContain(contentHash); expect(j.text).toMatch(/not tamper-evident/); expect(j.text).toMatch(/not a verified saving/);
    expect(j.document.request.price).toEqual(PRICE);
    for (const t of [j.text, c.csv]) { expect(findProhibitedClaims(t)).toEqual([]); expect(findUnsignedContextOverclaims(t)).toEqual([]); expect(t).not.toMatch(TOKENS); }
    const lines = (c.csv as string).split('\r\n'); expect(lines[0]).toBe('section,item,state,value,note,data_class'); expect(c.csv).toContain("'=HYPERLINK"); expect(c.csv).toContain("'+SUM(A1)"); expect(c.csv).toContain('"Role, ""quoted"""');
    for (const l of lines.slice(1).filter(Boolean)) expect(l.split(',')[1] ?? '').not.toMatch(/^[=+@-]/);
    expect(c.csv).toMatch(/POTENTIAL, UNVERIFIED/); expect(c.csv).toMatch(/not tamper-evident/); expect(c.csv).toContain(c.contentHash);
    expect(JSON.stringify([j, c])).not.toMatch(/SYN_|accountId/);
  }, 300000);

  it('every key refuses a non-administrator and a call without an installation; another installation sees none of this installation\'s licence data; every licence state answers', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('fin8') as never, ...ON } as never); await full(a, 'fin8-full-0001'); await seed(a, 'licence', 'COMPLETE', ROLES);
    const b = makeAcceptance({ identity: 'ON', tenant: spec('fin8b') as never, ...ON } as never);
    const KEYS: Array<[string, Record<string, unknown>]> = [['ft_getLicenceReview_v1', { price: PRICE }], ['ft_exportLicenceReview_v1', { format: 'JSON' }]];
    a.transport.script = 'NOT_ADMIN'; for (const [k, p] of KEYS) expect(await a.call(k, p, who), k).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
    a.transport.script = 'ADMIN'; for (const [k, p] of KEYS) expect((await a.call(k, p, { ...who, cloudId: null })).ok, k).toBe(false);
    const other = (await b.call('ft_getLicenceReview_v1', { price: PRICE }, who)).data; expect(other.accounts.state).toBe('NOT_AVAILABLE'); expect(other.licence.state).toBe('NOT_COLLECTED'); expect(other.licence.roles).toEqual([]);
    expect(await b.call('ft_exportLicenceReview_v1', { format: 'JSON' }, who)).toMatchObject({ ok: false, code: 'NOTHING_TO_EXPORT' });
    const jiraBefore = JSON.stringify((a.rt.world.jira as any).calls?.length ?? 0);
    for (const name of ['active', 'trial', 'inactive', 'expired', 'undefined', 'malformed'] as const) for (const [k, p] of KEYS) { const r = await a.call(k, p, { ...who, license: LICENSE[name] }); expect(r.ok, `${name} ${k}`).toBe(true); }
    expect(JSON.stringify((a.rt.world.jira as any).calls?.length ?? 0)).toBe(jiraBefore);
  }, 300000);
  it('hostile: refused or empty exports write no audit row; a hostile stored count cannot produce a figure; a PARTIAL licence export is labelled and has no upper figure', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('fin9') as never, ...ON } as never);
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await a.call('ft_exportLicenceReview_v1', { format: 'CSV' }, who); await a.call('ft_exportLicenceReview_v1', { format: 'XML' }, who); await a.call('ft_exportLicenceReview_v1', { format: 'CSV', price: { amount: '1e3', currency: 'EUR', period: 'MONTH' } }, who);
    a.transport.script = 'NOT_ADMIN'; await a.call('ft_exportLicenceReview_v1', { format: 'CSV' }, who); a.transport.script = 'ADMIN';
    expect(spy.mock.calls.map((x) => String(x[0])).filter((l) => l.includes('LICENCE_REVIEW_EXPORTED'))).toHaveLength(0);
    await full(a, 'fin9-full-0001'); await seed(a, 'licence', 'PARTIAL', [entry('big', 'Big', 0, Number.MAX_SAFE_INTEGER), entry('ok', 'Ok', 1, 3)]);
    const r = (await a.call('ft_getLicenceReview_v1', { price: PRICE }, who)).data; expect(r.range).toMatchObject({ from: '0.00', to: null });
    const c = (await a.call('ft_exportLicenceReview_v1', { format: 'CSV', price: PRICE }, who)).data;
    expect(c.csv).toMatch(/LICENCE,coverage,PARTIAL/); expect(c.csv).toMatch(/EUR_per_month_to,UNKNOWN,,Upper figure UNKNOWN/);
    expect(spy.mock.calls.map((x) => String(x[0])).filter((l) => l.includes('LICENCE_REVIEW_EXPORTED'))).toHaveLength(1); spy.mockRestore();
  }, 300000);
});
