/** R77 D1 (XP18/P01): the first-run preflight through the REAL registry and harness: it must agree with what the server actually does. Synthetic actors; no Jira call is added by the preflight. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';

const who = { accountId: 'SYN_admin' };
describe('R77 D1 preflight agrees with the server (licence free floor)', () => {
  it('a lapsed licence: preflight says collection can start AND the start is accepted (no contradiction between the checklist and the server); the first-run guide offers the collect step', async () => {
    const a = makeAcceptance({ identity: 'ON' }); const lapsed = { ...who, license: { active: false } };
    const pf = (await a.call('ft_getCollectionPreflight_v1', {}, lapsed)).data;
    expect(pf.canStart).toBe(true);
    const guide = (await a.call('ft_getFirstRunGuide_v1', {}, lapsed)).data;
    expect(guide.steps.find((s: any) => s.id === 'COLLECT')).toMatchObject({ state: 'NEXT', action: 'START_COLLECTION' });
    const st = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'r77-d1-0001', collectionKind: 'FULL' }, lapsed);
    expect(st.ok).toBe(true);
  });
});
