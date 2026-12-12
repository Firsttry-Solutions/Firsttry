/** R76-03: access policy violations are routed into the ops-access journey through the existing journey kit. PROPOSE ONLY: the evaluation step never executes; execution is the existing governed lane (flag default OFF, kill switch, second administrator, typed confirmation). Synthetic Jira only. */
import { describe, it, expect } from 'vitest';
import { buildEnforcementPolicy, recommendViolations, type RuleReport, type Violation } from '../../../src/domain/enterprise/opintel/policyEnforcement';
import { saveRecommendationVersion } from '../../../src/infra/enterprise/opintelStore';
import { accessRemovalEngine } from '../../../src/domain/enterprise/writes/accessRemoval';
import { restoreWorld, GRANT_CHANGE, type RestoreWorld } from '../../support/r77/restoreWorld.mts';

const EFF = accessRemovalEngine.effectsHash; const T0 = '2026-12-01T00:00:00.000Z';
const inv = (w: RestoreWorld, k: string, p: Record<string, unknown>, who = 1) => w.invoke('access', `ft_opsAccess${k}_v1`, p, who);
const confirm = (v: any) => ({ planHash: v.planHash, effectsHash: EFF, actions: ['ACCESS_REMOVAL'], itemCount: v.items.length, refs: v.items.map((i: any) => i.ref) });
const viol = (over: Partial<Violation>): Violation => ({ ruleId: 'PE_NO_PUBLIC_GRANTS', section: 'project', subjectId: 'PUBLIC_PROJECT_ACCESS:100', subjectName: 'PUB', detail: 'x', remediation: 'NARROW_ACCESS', executable: false, fieldType: null, ...over });
async function raise(w: RestoreWorld, vs: Violation[], ruleId: 'PE_NO_PUBLIC_GRANTS' | 'PE_FIELD_HYGIENE' = 'PE_NO_PUBLIC_GRANTS') {
  const p = buildEnforcementPolicy([{ ruleId, mode: 'ENFORCE_WITH_APPROVAL', ...(ruleId === 'PE_FIELD_HYGIENE' ? { parameters: { maxDuplicateGroups: 0, maxNoScreenFields: 0 } } : {}) }], T0, null); if (!p.ok) throw new Error(p.errors.join());
  const rep: RuleReport = { ruleId, mode: 'ENFORCE_WITH_APPROVAL', outcome: 'FAIL', reason: null, violations: vs, violationTotal: vs.length, coverageLimits: [] };
  const out = recommendViolations({ policy: p.value, reports: [rep], activeExceptions: [], inventoryHash: 'b'.repeat(64), nowUtc: new Date(w.clock.t).toISOString() });
  for (const r of out.recommendations) { const s = await saveRecommendationVersion(w.kv, r); if (s.status === 'REFUSED') throw new Error(s.code); } return out.recommendations;
}
const ADDRESSABLE = { schemeId: GRANT_CHANGE.schemeId, permission: GRANT_CHANGE.permission, holderType: 'group', holderParameter: GRANT_CHANGE.holderParameter } as const;

describe('R76-03: policy access violations in the ops-access journey', () => {
  it('collect lists an addressable violation as eligible and names the blocker of the others; a field-hygiene violation is not routed here; nothing is read from or written to the platform', async () => {
    const w = restoreWorld(); const [ok] = await raise(w, [viol({ accessHolder: ADDRESSABLE })]);
    const w2 = restoreWorld(); const [blocked] = await raise(w2, [viol({ subjectId: 'PUBLIC_PROJECT_ACCESS:101', accessHolder: { schemeId: '7', permission: 'BROWSE_PROJECTS', holderType: 'anyone', holderParameter: '' } })]);
    const c = await inv(w, 'Collect', {}); expect(c.ok, JSON.stringify(c)).toBe(true); expect(c.data.eligible.map((e: any) => e.recId)).toEqual([ok.recId]); expect(c.data.eligible[0].source).toBe('POLICY_ENFORCEMENT'); expect(w.jira.calls).toHaveLength(0);
    const c2 = await inv(w2, 'Collect', {}); expect(c2.data.eligible).toEqual([]); expect(c2.data.policyViolations).toEqual([{ recId: blocked.recId, ruleId: 'PE_NO_PUBLIC_GRANTS', blocker: 'NO_EXECUTABLE_CHANGE' }]);
    const w3 = restoreWorld(); await raise(w3, [viol({ ruleId: 'PE_FIELD_HYGIENE', section: 'custom_field', subjectId: 'customfield_10001', remediation: 'CLEAN_UP', executable: true, fieldType: 'string' })], 'PE_FIELD_HYGIENE');
    const c3 = await inv(w3, 'Collect', {}); expect(c3.data.eligible).toEqual([]); expect(c3.data.policyViolations).toEqual([]); expect(c3.data.unsupportedByReason).toEqual({});
  });
  it('PROPOSE ONLY: raising the violation executes nothing; propose, a DIFFERENT administrator approves, a dry run deletes nothing, execution needs the typed confirmation, then an independent read counts it', async () => {
    const w = restoreWorld(); const [rec] = await raise(w, [viol({ accessHolder: ADDRESSABLE })]); expect(w.jira.deletes).toHaveLength(0); expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors')).toBe(true);
    const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); expect(p.ok, JSON.stringify(p)).toBe(true); const ids = { changeId: p.data.view.changeId, recId: rec.recId };
    expect(await inv(w, 'Approve', { ...ids, planHash: p.data.view.planHash }, 1)).toMatchObject({ ok: false }); const a = await inv(w, 'Approve', { ...ids, planHash: p.data.view.planHash }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
    expect((await inv(w, 'Execute', ids, 2)).ok).toBe(true); expect(w.jira.deletes).toHaveLength(0);
    expect(await inv(w, 'Execute', { ...ids, mode: 'EXECUTE' }, 2)).toMatchObject({ ok: false, code: 'CONFIRMATION_MISSING' }); expect(w.jira.deletes).toHaveLength(0);
    const x = await inv(w, 'Execute', { ...ids, mode: 'EXECUTE', confirm: confirm(a.data.view) }, 2); expect(x.ok, JSON.stringify(x)).toBe(true); expect(w.jira.deletes).toHaveLength(1); expect(x.data.recommendation).toMatchObject({ countsAsRemediation: false });
    const v = await inv(w, 'Verify', ids, 1); expect(v.data.verified).toBe(true); expect(v.data.recommendation.countsAsRemediation).toBe(true);
  });
  it('flag default OFF and the kill switch hold: no DELETE, the recommendation stays APPROVED and does not count', async () => {
    const w = restoreWorld(); const [rec] = await raise(w, [viol({ accessHolder: ADDRESSABLE })]); const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); const ids = { changeId: p.data.view.changeId, recId: rec.recId };
    const a = await inv(w, 'Approve', { ...ids, planHash: p.data.view.planHash }, 2); const go = () => inv(w, 'Execute', { ...ids, mode: 'EXECUTE', confirm: confirm(a.data.view) }, 2);
    w.kill.allow = false; expect(await go()).toMatchObject({ ok: false, code: 'KILL_SWITCH_OFF' }); w.kill.allow = true; w.env.ENTERPRISE_WRITE_ACCESS_REMOVAL = undefined; expect(await go()).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); expect(w.jira.deletes).toHaveLength(0);
    expect((await inv(w, 'Get', { recId: rec.recId })).data.recommendation.state).toBe('APPROVED');
  });
  it('a review-only violation (anyone / any logged in holder) is refused by propose with the typed reason and writes nothing', async () => {
    const w = restoreWorld(); const [rec] = await raise(w, [viol({ accessHolder: { schemeId: '7', permission: 'BROWSE_PROJECTS', holderType: 'anyone', holderParameter: '' } })]);
    const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); expect(p).toMatchObject({ ok: false, code: 'RECOMMENDATION_NOT_EXECUTABLE' }); expect(w.jira.deletes).toHaveLength(0);
  });
});
