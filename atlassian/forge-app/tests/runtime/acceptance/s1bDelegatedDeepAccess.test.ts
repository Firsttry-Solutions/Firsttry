/**
 * S1b delegated readers, deep access. The person-access, group-member and issue-security keys join STORED grants of the latest committed run (collection authority at best
 * INVOKING_USER_UNVERIFIED) with a live read. A delegated role holder (AUDITOR slot, not a Jira administrator) must not receive them: administrator-only, decided from the sealed call before any
 * stored or Jira read; the administrator is unaffected; revocation is irrelevant because the key never opened for the delegate.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';

const admin = { accountId: 'SYN_admin' };
async function full(a: any, req: string) { for (let i = 0; i < 60; i++) { const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, admin); if (r?.data?.job?.terminal) return r; await a.rt.world.advance(1000); } throw new Error('collection did not finish'); }
const KEYS: Array<[string, Record<string, unknown>]> = [['ft_getPersonAccess_v1', { accountId: 'SYN_user' }], ['ft_getGroupMembers_v1', { groupName: 'jira-administrators' }], ['ft_getIssueSecurityOverview_v1', {}]];

describe('delegated reader cannot reach stored-grant-derived deep access', () => {
  it('with a committed deep run present: refused for the AUDITOR delegate with no Jira read and no stored evidence disclosed; the administrator still reads', async () => {
    const a: any = makeAcceptance({ identity: 'ON', auditors: 'ON', tenant: customSpec('small', { name: 's1bdeepd', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);
    await a.rt.world.advance(25 * 3_600_000); await full(a, 's1b-deepd-00001');
    expect((await a.call('ft_assignRole_v1', { requestId: 'g-request-00001', accountId: 'SYN_deleg', slot: 'AUDITOR' }, admin)).ok).toBe(true);
    for (const [k, p] of KEYS) { a.transport.script = 'ADMIN'; const r: any = await a.call(k, p, admin); expect(r.ok, `${k} admin`).toBe(true); }
    const jira0 = a.rt.world.meter.jira.calls;
    a.transport.script = 'NOT_ADMIN';
    for (const [k, p] of KEYS) {
      const r: any = await a.call(k, p, { accountId: 'SYN_deleg' }); expect(r.ok, k).toBe(false); expect(r.debugCode, k).toBe('NOT_ADMINISTRATOR');
      expect(JSON.stringify(r), k).not.toMatch(/runId|collectedAtUtc|levelNames|projectKey|"members"|grants/);
    }
    expect(a.rt.world.meter.jira.calls - jira0).toBe(0);
    a.transport.script = 'ADMIN';
  }, 400000);
  it('a forged payload cannot elevate the reader class', async () => {
    const a: any = makeAcceptance({ identity: 'ON', auditors: 'ON', tenant: customSpec('small', { name: 's1bdeepf', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never } as never);
    await a.call('ft_assignRole_v1', { requestId: 'g-request-00002', accountId: 'SYN_deleg', slot: 'AUDITOR' }, admin); a.transport.script = 'NOT_ADMIN';
    const r: any = await a.call('ft_getIssueSecurityOverview_v1', { reader: 'VERIFIED_ADMIN', adminCheck: 'VERIFIED_ADMIN' }, { accountId: 'SYN_deleg' }); expect(r.ok).toBe(false);
  }, 200000);
});
