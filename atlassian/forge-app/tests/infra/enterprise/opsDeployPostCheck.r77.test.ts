/**
 * XP12 post-migration verification (R77): `ft_opsDeployPostCheck_v1` re-reads, with the EXISTING read scopes only, the TARGET object of every item deployed through the deployment journey and reports whether it still holds.
 * Reuses readTargetState and the journey's recommendation lifecycle; reads only; never a claim that two sites are equal or that a migration is complete. Failing-first behavioural tests through the real resolvers.
 */
import { describe, it, expect } from 'vitest';
import { opsDeployModule, OPS_DEPLOY_LAPSE_CLASS } from '../../../src/resolvers/enterprise/modules/opsDeploy';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { deployWorld, GRANT_MAPPING, ACTOR_MAPPING } from '../../support/r77/deployWorld.mts';

const K = 'ft_opsDeployPostCheck_v1';
async function deployed(w: ReturnType<typeof deployWorld>, mapping: any = GRANT_MAPPING) {
  const j = await w.planned(mapping); const r = await w.run(j); expect(r.ok, JSON.stringify(r)).toBe(true);
  const v = await w.invoke('ft_opsDeployVerify_v1', { changeId: j.changeId, recId: j.recId }, 2); expect(v.data.verified).toBe(true); return j;
}
const dropGrant = (w: ReturnType<typeof deployWorld>) => { const s = (w.jira as any).schemes.get('20000'); s.grants = s.grants.filter((g: any) => g.holder?.parameter !== 'prod-group' && g.parameter !== 'prod-group'); };

describe('post-migration verification of items deployed through the journey', () => {
  it('nothing deployed: an empty, honest report that names what it does NOT cover (workflows and schemes need scopes the app does not hold)', async () => {
    const w = deployWorld(); const r = await w.invoke(K, {}); expect(r.ok, JSON.stringify(r)).toBe(true); expect(r.data.items).toEqual([]); expect(r.data.summary).toMatchObject({ checked: 0 });
    expect(r.data.notCovered.join(' ')).toMatch(/workflow/i); expect(r.data.notCovered.join(' ')).toMatch(/scope/i); expect(r.data.statement).toMatch(/not a migration|not migration/i); expect(w.jira.posts).toHaveLength(0);
  });
  it('a deployed and verified item HOLDS while the target shows it; REGRESSED when the target no longer shows it; UNKNOWN when the target cannot be fully read (never "absent"); reads only', async () => {
    const w = deployWorld(); await deployed(w); await deployed(w, ACTOR_MAPPING); const posts = w.jira.posts.length;
    let r = await w.invoke(K, {}); expect(r.data.items).toHaveLength(2); expect(r.data.items.every((i: any) => i.result === 'HOLDS' && i.counted === true)).toBe(true); expect(r.data.summary).toMatchObject({ checked: 2, holds: 2, regressed: 0, unknown: 0 });
    dropGrant(w); r = await w.invoke(K, {}); expect(r.data.items.map((i: any) => i.result).sort()).toEqual(['HOLDS', 'REGRESSED']); expect(r.data.summary).toMatchObject({ holds: 1, regressed: 1 });
    (w.port.permissions as any).readScheme = async () => ({ status: 'ERROR', transient: true }); r = await w.invoke(K, {}); expect(r.data.items.map((i: any) => i.result).sort()).toEqual(['HOLDS', 'UNKNOWN']); expect(r.data.summary.unknown).toBe(1);
    expect(w.jira.posts).toHaveLength(posts);
  });
  it('a planned-but-not-applied item is NOT_DEPLOYED, never counted as holding; the target is not assumed', async () => {
    const w = deployWorld(); await w.planned(GRANT_MAPPING); const r = await w.invoke(K, {}); expect(r.data.items[0]).toMatchObject({ result: 'NOT_DEPLOYED', counted: false }); expect(r.data.summary.holds).toBe(0);
  });
  it('administrator-only, unwired answers ENTERPRISE_ADAPTER_NOT_WIRED, unknown fields refused, classified, in the central lapse table', async () => {
    expect(await deployWorld({ wired: false }).invoke(K, {})).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' });
    const w = deployWorld(); expect(await w.invoke(K, { x: 1 })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    const c = w.call(1); c.authz = { adminCheck: 'NOT_ADMIN', entitlement: 'LICENSED' }; expect(await (opsDeployModule.resolvers as any)[K]({ payload: {} }, c)).toMatchObject({ ok: false, code: 'ADMIN_REQUIRED' });
    expect(opsDeployModule.classification?.[K]).toMatchObject({ class: 'ADMIN', capability: 'VIEW_EVIDENCE' }); expect((KEY_LAPSE_CLASS as any)[K]).toBe('EVIDENCE_ACCESS'); expect(OPS_DEPLOY_LAPSE_CLASS[K]).toBe('EVIDENCE_ACCESS');
  });
});
