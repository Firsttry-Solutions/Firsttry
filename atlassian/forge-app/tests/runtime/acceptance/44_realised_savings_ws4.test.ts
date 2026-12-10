/**
 * R77 WS4 XP09 realised change through the REAL registry (central guard, authorisation, licence evidence) over a synthetic tenant and the virtual clock: the before/after delta of two COMMITTED collections.
 * Local harness proof only: NOT hosted, NOT a real Jira, no Marketplace/billing data. The tenant is mutated between two real collections (accounts deactivated in the fake Jira) so the delta is observed, not injected.
 */
import { describe, it, expect, vi } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { canonicalJson, sha256Hex } from '../../../src/domain/enterprise/canonical';

const who = { accountId: 'SYN_admin' };
const spec = (name: string) => customSpec('small', { name, users: 40, projects: 6, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 } as never);
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); }
const PRICE = { amount: '10.00', currency: 'EUR', period: 'MONTH' };

describe('XP09 realised change between two committed collections', () => {
  it('observed delta of two real collections; figure only with entered price AND stated seat assumption; export carries the same; unknown ids and one-sided requests are UNKNOWN or refused', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('ws4a') as never });
    await full(a, 'ws4a-full-0001');
    const first = (await a.call('ft_getLicenceReview_v1', {}, who)).data; expect(first.collections).toHaveLength(1); expect('realised' in first).toBe(false);
    // between the two collections an administrator deactivates 3 Atlassian-type accounts (the fake Jira stands in for the real action)
    const accts = a.rt.world.jira.tenant.accounts as Array<{ accountType: string; active: boolean }>; let n = 0; for (const x of accts) if (n < 3 && x.accountType === 'atlassian' && x.active) { x.active = false; n++; }
    expect(n).toBe(3);
    await a.rt.world.advance(13 * 3_600_000); await full(a, 'ws4a-full-0002');
    const lst = (await a.call('ft_getLicenceReview_v1', {}, who)).data; expect(lst.collections).toHaveLength(2);
    const [b, f] = lst.collections.map((c: any) => c.runId); const compare = { beforeRunId: b, afterRunId: f };

    const bare = (await a.call('ft_getLicenceReview_v1', { compare }, who)).data.realised;
    expect(bare).toMatchObject({ state: 'MEASURED', reduction: 3, figure: null, figureReason: 'PRICE_NOT_ENTERED' }); expect(bare.delta).toMatchObject({ activeAtlassian: -3, active: -3, inactiveState: 3, total: 0 });
    expect(JSON.stringify(bare)).not.toMatch(/\bEUR\b|\bUSD\b/);
    const priceOnly = (await a.call('ft_getLicenceReview_v1', { compare, price: PRICE }, who)).data.realised; expect(priceOnly).toMatchObject({ figure: null, figureReason: 'SEAT_ASSUMPTION_NOT_STATED' });
    const full2 = (await a.call('ft_getLicenceReview_v1', { compare, price: PRICE, assumeActiveHoldSeats: true }, who)).data;
    expect(full2.realised.figure).toMatchObject({ amount: '30.00', currency: 'EUR', period: 'MONTH', label: 'OBSERVED CHANGE, OWNER-PRICED, UNVERIFIED' });
    const text = JSON.stringify(full2.display); expect(text).toMatch(/OBSERVED CHANGE, OWNER-PRICED, UNVERIFIED: 30\.00 EUR per month/); expect(text).toMatch(/Not a verified saving/); expect(text).not.toMatch(/\b(you (will|can) save|guaranteed|saves you)\b/i);
    expect(JSON.stringify(full2)).not.toMatch(/SYN_|accountId/);
    // the reverse order is UNKNOWN, never a negative figure
    const rev = (await a.call('ft_getLicenceReview_v1', { compare: { beforeRunId: f, afterRunId: b }, price: PRICE, assumeActiveHoldSeats: true }, who)).data.realised;
    expect(rev).toMatchObject({ state: 'UNKNOWN', delta: null, figure: null, unknownReasons: ['AFTER_IS_NOT_LATER_THAN_BEFORE'] });
    // an id that is not a committed collection is UNKNOWN (not zero)
    const miss = (await a.call('ft_getLicenceReview_v1', { compare: { beforeRunId: 'no-such-run-id', afterRunId: f }, price: PRICE, assumeActiveHoldSeats: true }, who)).data.realised;
    expect(miss).toMatchObject({ state: 'UNKNOWN', figure: null, unknownReasons: ['BEFORE_NOT_COMMITTED_OR_OUTSIDE_WINDOW'] });
    // hostile / malformed requests are refused with a named reason
    for (const [bad, reason] of [[{ compare: { beforeRunId: b } }, 'COMPARE_RUN_ID_INVALID'], [{ compare: { beforeRunId: b, afterRunId: b } }, 'COMPARE_SAME_RUN'], [{ compare: { ...compare, x: 1 } }, 'COMPARE_UNKNOWN_FIELD'], [{ assumeActiveHoldSeats: true }, 'ASSUMPTION_NEEDS_COMPARE'],
      [{ compare, assumeActiveHoldSeats: true }, 'ASSUMPTION_NEEDS_PRICE'], [{ compare: { beforeRunId: '=cmd|x', afterRunId: f } }, 'COMPARE_RUN_ID_INVALID'], [{ compare: 'x' }, 'COMPARE_INVALID']] as const)
      expect(await a.call('ft_getLicenceReview_v1', bad, who), JSON.stringify(bad)).toMatchObject({ ok: false, code: 'REQUEST_INVALID', reasons: [reason] });

    // export: JSON hash verifies, audited once, request records the compare and the stated assumption; CSV keeps the classes apart
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const e = (await a.call('ft_exportLicenceReview_v1', { format: 'JSON', compare, price: PRICE, assumeActiveHoldSeats: true }, who)).data;
    const events = spy.mock.calls.map((x) => String(x[0])).filter((l) => l.includes('LICENCE_REVIEW_EXPORTED')); spy.mockRestore();
    expect(events).toHaveLength(1); const { contentHash, ...body } = e.document; expect(contentHash).toBe(sha256Hex(canonicalJson(body)));
    expect(e.document.request).toMatchObject({ compare, assumeActiveHoldSeats: true }); expect(e.document.result.realised.figure.amount).toBe('30.00');
    const c = (await a.call('ft_exportLicenceReview_v1', { format: 'CSV', compare, price: PRICE, assumeActiveHoldSeats: true }, who)).data.csv as string; const lines = c.split('\r\n');
    expect(lines.find((l) => l.startsWith('REALISED_FIGURE,EUR_per_month'))).toMatch(/,30\.00,.*,OWNER_PRICED_DELTA_UNVERIFIED$/); expect(lines.find((l) => l.startsWith('REALISED,active_atlassian_change_abs'))).toMatch(/,3,"?DECREASE/);
    for (const l of lines.filter(Boolean)) expect(l.split(',')[1] ?? '').not.toMatch(/^[=+@-]/);
    // without compare nothing changes: no realised key
    expect('realised' in (await a.call('ft_getLicenceReview_v1', { price: PRICE }, who)).data).toBe(false);
  }, 600000);

  it('two unchanged real collections give a measured zero change (not UNKNOWN); PARTIAL ends are proven UNKNOWN in the pure model test', async () => {
    const mk = (name: string) => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name, users: 40, projects: 6, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 } as never) as never });
    const a = mk('ws4b'); await full(a, 'ws4b-full-0001'); await a.rt.world.advance(13 * 3_600_000); await full(a, 'ws4b-full-0002');
    const ids = (await a.call('ft_getLicenceReview_v1', {}, who)).data.collections.map((c: any) => c.runId);
    expect((await a.call('ft_getLicenceReview_v1', { compare: { beforeRunId: ids[0], afterRunId: ids[1] } }, who)).data.realised).toMatchObject({ state: 'MEASURED', reduction: 0, delta: { activeAtlassian: 0 } });   // no change is 0, not UNKNOWN
  }, 600000);
});
