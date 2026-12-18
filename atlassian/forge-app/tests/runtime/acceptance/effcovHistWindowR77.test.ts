/** R77 EFFCOV-HIST: the 12-collection read budget is kept; older collections are reached by a bounded, resumable window (`offset`); the response states what was analysed and what remains, and never claims completeness for a window. Simulated platform only. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { accessCoverage } from '../../../src/infra/enterprise/accessIntelService';

const admin = { accountId: 'SYN_admin' };
async function full(a: any, req: string) { for (let i = 0; i < 60; i++) { const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, admin); if (r?.data?.job?.terminal) return r; await a.rt.world.advance(1000); } throw new Error('collection did not finish'); }

describe('EFFCOV-HIST bounded continuation', () => {
  it('window of 1 over 3 collections: remaining/nextOffset are reported, the window is never "complete", the next window resumes, and the resolver validates offset', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'effcovhist', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);
    for (const n of [1, 2, 3]) { await a.rt.world.advance(25 * 3_600_000); await full(a, `effcov-hist-000${n}`); }
    const whole = (await a.call('ft_getAccessCoverage_v1', {}, admin)).data;
    expect(whole.historyWindow).toMatchObject({ offset: 0, analysed: 3, totalDeepRuns: 3, remaining: 0, nextOffset: null }); expect(whole.history.truncated).toBe(false);
    const kv = a.rt.kv as never;
    const w1 = await accessCoverage(kv, 0, 1); expect(w1.historyWindow).toMatchObject({ offset: 0, analysed: 1, totalDeepRuns: 3, remaining: 2, nextOffset: 1 }); expect(w1.history.truncated).toBe(true); expect(w1.history.state).toBe('PARTIAL_HISTORY'); expect(w1.historyWindow.statement).toMatch(/not analysed in this window/);
    const w2 = await accessCoverage(kv, 1, 1); expect(w2.historyWindow).toMatchObject({ offset: 1, analysed: 1, remaining: 1, nextOffset: 2 });
    const w3 = await accessCoverage(kv, 2, 1); expect(w3.historyWindow).toMatchObject({ offset: 2, remaining: 0, nextOffset: null }); expect(w3.history.truncated).toBe(true);   // still not the whole series: the offset > 0 window never claims it
    expect((await accessCoverage(kv, 99, 1)).historyWindow).toMatchObject({ offset: 3, analysed: 0, remaining: 0 });
    expect((await a.call('ft_getAccessCoverage_v1', { offset: -1 }, admin)).ok).toBe(false); expect((await a.call('ft_getAccessCoverage_v1', { offset: 'x' }, admin)).ok).toBe(false); expect((await a.call('ft_getAccessCoverage_v1', { bogus: 1 }, admin)).ok).toBe(false);
    expect((await a.call('ft_getAccessCoverage_v1', { offset: 1 }, admin)).data.historyWindow.offset).toBe(1);
  });
});
