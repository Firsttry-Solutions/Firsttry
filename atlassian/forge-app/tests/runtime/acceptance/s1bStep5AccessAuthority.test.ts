/**
 * S1b step 5/6: access intelligence through the REAL administrator collection and the REAL resolvers. A run collected by an administrator-initiated job is labelled from its stored context
 * (derived, never a grant); app-principal breadth is qualified; a non-administrator is refused; runs of different authority are never compared.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { listRuns, compareAccessRuns, sameCollectionAuthority } from '../../../src/infra/enterprise/accessIntelService';

const admin = { accountId: 'SYN_admin' };
async function full(a: any, req: string) { for (let i = 0; i < 60; i++) { const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, admin); if (r?.data?.job?.terminal) return r; await a.rt.world.advance(1000); } throw new Error('NOT_TERMINAL'); }
const mk = (probe?: string) => makeAcceptance({ identity: 'ON', ...(probe ? { probe } : {}), tenant: customSpec('small', { name: 's1bstep5', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);

describe('S1b access intelligence authority', () => {
  it('an administrator-initiated deep run is labelled INVOKING_USER_UNVERIFIED (never ADMIN_INITIATED_USER) with the qualification text, through the stored run', async () => {
    const a = mk();
    await a.rt.world.advance(25 * 3_600_000); await full(a, 's1b-step5-0001');
    const { runs } = await listRuns(a.rt.kv as never);
    expect(runs.length).toBeGreaterThan(0);
    for (const r of runs) { expect(r.authority).not.toBe('ADMIN_INITIATED_USER'); expect(r.authority).not.toBe('LEGACY_UNKNOWN'); expect(typeof r.authorityNotice).toBe('string'); }
    expect(runs.find((r) => r.deep)?.authority).toBe('INVOKING_USER_UNVERIFIED');
    const cov = (await a.call('ft_getAccessCoverage_v1', {}, admin));
    expect(cov.ok).toBe(true);
  });
  it('a non-administrator is refused by the real resolvers (no authority label discloses anything)', async () => {
    const a = mk('NOT_ADMIN');
    for (const key of ['ft_getEffectiveAccess_v1', 'ft_getAccessCoverage_v1', 'ft_compareAccessConfig_v1']) {
      const r = await a.call(key, key === 'ft_getEffectiveAccess_v1' ? { lens: 'PROJECT', key: 'AAA' } : {}, { accountId: 'SYN_user' });
      expect(r.ok, key).toBe(false);
      expect(JSON.stringify(r), key).not.toMatch(/INVOKING_USER_UNVERIFIED|APP_SCHEDULED|runContentHash/);
    }
  });
  it('compare of two runs of the SAME authority proceeds (the AUTHORITY_MISMATCH refusal needs a scheduled deep run, which the app principal cannot produce yet: APP_DEEP_READABILITY is not SUPPORTED, so no mismatching pair exists to test)', async () => {
    const a = mk();
    await a.rt.world.advance(25 * 3_600_000); await full(a, 's1b-step5-0002');
    await a.rt.world.advance(25 * 3_600_000); await full(a, 's1b-step5-0003');
    const { runs } = await listRuns(a.rt.kv as never); const deep = runs.filter((r) => r.deep);
    expect(deep.length).toBeGreaterThanOrEqual(2);
    const same = await compareAccessRuns(a.rt.kv as never, { fromRunId: deep[1].runId, toRunId: deep[0].runId }, null, new Date(a.rt.world.nowMs?.() ?? Date.now()).toISOString());
    expect((same as { reason?: string }).reason).not.toBe('AUTHORITY_MISMATCH');
  });
  it('authority mismatch contract (the pair cannot be produced end to end yet; the decision itself is exercised): different, unexpected or forged labels are never comparable', () => {
    expect(sameCollectionAuthority('INVOKING_USER_UNVERIFIED', 'INVOKING_USER_UNVERIFIED')).toBe(true);
    for (const [x, y] of [['INVOKING_USER_UNVERIFIED', 'APP_SCHEDULED'], ['APP_SCHEDULED', 'APP_IN_ADMIN_RUN'], ['LEGACY_UNKNOWN', 'INVOKING_USER_UNVERIFIED'], ['GOD', 'GOD'], [undefined, undefined], [null, null], [{}, {}], ['', '']] as Array<[unknown, unknown]>)
      expect(sameCollectionAuthority(x, y), `${String(x)}/${String(y)}`).toBe(false);
  });
  it('live deep access (person access, group members, issue security) is administrator-only, reads as the invoking administrator, and a refused caller causes no Jira read and no stored label disclosure', async () => {
    const a = mk('NOT_ADMIN'); const jira0 = a.rt.world.meter.jira.calls;
    for (const [key, payload] of [['ft_getPersonAccess_v1', { accountId: 'SYN_user' }], ['ft_getGroupMembers_v1', { groupName: 'jira-administrators' }], ['ft_getIssueSecurityOverview_v1', {}]] as Array<[string, Record<string, unknown>]>) {
      const r = await a.call(key, payload, { accountId: 'SYN_user' }); expect(r.ok, key).toBe(false);
      expect(JSON.stringify(r), key).not.toMatch(/INVOKING_USER_UNVERIFIED|APP_SCHEDULED|runId|collectedAtUtc/);
    }
    expect(a.rt.world.meter.jira.calls - jira0).toBe(0);
  });
});
