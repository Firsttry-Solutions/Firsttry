/** R77 D1 (XP18/P01): the first-run preflight through the REAL registry and harness: it must agree with what the server actually does. Synthetic actors; no Jira call is added by the preflight. */
import { describe, it, expect } from 'vitest';
import { customSpec } from '../../support/scale/index.mts';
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

  it('per-kind readability: UNKNOWN for all five kinds before any collection; after a full collection the kinds the collection read are READABLE (or PARTLY_READABLE), and the preflight added ZERO Jira calls', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'r77d1', users: 30, projects: 5, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
    const before = (await a.call('ft_getCollectionPreflight_v1', {}, who)).data;
    expect(before.datasets.map((d: any) => [d.kind, d.readability])).toEqual([['accounts', 'UNKNOWN'], ['projects', 'UNKNOWN'], ['projectSchemeMapping', 'UNKNOWN'], ['projectRoles', 'UNKNOWN'], ['permissionSchemes', 'UNKNOWN']]);
    expect(before.disclosure.reads.join(' ')).toMatch(/read:jira-user/); expect(before.disclosure.neverDoes.join(' ')).toMatch(/No Jira write permission/);
    let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'r77-d1-0002', collectionKind: 'FULL' }, who); if (r.data.job.terminal) break; await a.rt.world.advance(30_000); }
    expect(r.data.job.state).toBe('COMMITTED');
    const jira0 = a.rt.world.meter.jira.calls; const after = (await a.call('ft_getCollectionPreflight_v1', {}, who)).data; expect(a.rt.world.meter.jira.calls).toBe(jira0);
    for (const d of after.datasets) expect(['READABLE', 'PARTLY_READABLE'], d.kind).toContain(d.readability);
    process.stdout.write(`\n[R77_D1_READABILITY] ${after.datasets.map((d: any) => `${d.kind}=${d.readability}`).join(' ')}\n`);
  }, 300000);

  it('a non-administrator gets no preflight (no datasets, no licence detail)', async () => {
    const a = makeAcceptance({ identity: 'ON' }); a.transport.script = 'NOT_ADMIN';
    const d = await a.call('ft_getCollectionPreflight_v1', {}, who); expect(d).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' }); expect(JSON.stringify(d)).not.toMatch(/datasets|LICENSED|read:jira/);
  });
});
