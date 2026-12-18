/** R77 A14 (C10): every review that reads project evidence carries the same visibility disclosure (hidden projects are not covered; their number is UNKNOWN, never zero), in every state including NOT_AVAILABLE. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { VISIBILITY_DISCLOSURE_LABEL } from '../../../src/domain/enterprise/inventory/display';

const who = { accountId: 'SYN_admin' };
const KEYS = ['ft_getEffectiveAccessReview_v1', 'ft_getDependencyImpact_v1', 'ft_getHealthQueue_v1', 'ft_getDriftMonitor_v1', 'ft_getChangesSinceReview_v1'];
const textOf = (d: any) => JSON.stringify(d?.sections ?? d);
describe('hidden-project disclosure is consistent on every coverage surface', () => {
  it('present with no evidence, with evidence from a tenant with projects hidden from the app, and never claims a hidden count of zero', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'hid', users: 30, projects: 5, hiddenFromApp: 2, schemes: 3, shortPageRate: 0 }) as never });
    for (const k of KEYS) { const r = await a.call(k, {}, who); expect(r.ok, k).toBe(true); expect(textOf(r.data.display), `${k} (no evidence)`).toContain(VISIBILITY_DISCLOSURE_LABEL); }
    let n = 0; const collect = async () => { const req = `hid-collect-${++n}0000`; await a.rt.world.advance(25 * 3_600_000); let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); };
    await collect(); await collect();
    for (const k of KEYS) { const r = await a.call(k, {}, who); expect(r.ok, k).toBe(true); const t = textOf(r.data.display); expect(t, k).toContain(VISIBILITY_DISCLOSURE_LABEL); expect(t, k).toContain('UNKNOWN (not zero)'); expect(t, k).not.toMatch(/hidden projects?: 0/i); }
    const acc = (await a.call('ft_getEffectiveAccessReview_v1', {}, who)).data; expect(textOf(acc.display)).toContain(`Listed projects not evaluated: ${acc.coverage.projectsNotEvaluated}`);
    expect(a.errors).toEqual([]);
  }, 300000);
});
