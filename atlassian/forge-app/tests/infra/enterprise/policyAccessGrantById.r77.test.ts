/** R76-03 (real findings): a PE_NO_PUBLIC_GRANTS finding (anyone / any logged-in) is identified as ONE exact permission-scheme grant and removed BY THAT GRANT ID through the existing ops-access lane (current authorisation, impact from stored evidence, independent approval, typed confirmation, read-back). Synthetic Jira only; flags are not activated except in the test env. */
import { describe, it, expect } from 'vitest';
import { buildEnforcementPolicy, evaluateEnforcementPolicy, recommendViolations } from '../../../src/domain/enterprise/opintel/policyEnforcement';
import { saveRecommendationVersion } from '../../../src/infra/enterprise/opintelStore';
import { accessRemovalEngine } from '../../../src/domain/enterprise/writes/accessRemoval';
import { normalisePermissionItem } from '../../../src/domain/enterprise/writes/permissionScheme';
import { buildInventoryPayload } from '../../../src/domain/enterprise/inventory/inventory';
import { buildComparableSubset, buildDescriptor, comparableSubsetHash } from '../../../src/domain/enterprise/drift/comparableSubset';
import { buildProjectAccess } from '../../../src/resolvers/accessGrants';
import { COVERAGE_DATASETS } from '../../../src/resolvers/coverage';
import { restoreWorld, type RestoreWorld } from '../../support/r77/restoreWorld.mts';

const EFF = accessRemovalEngine.effectsHash; const T0 = '2026-12-01T00:00:00.000Z';
const inv = (w: RestoreWorld, k: string, p: Record<string, unknown>, who = 1) => w.invoke('access', `ft_opsAccess${k}_v1`, p, who);
const confirm = (v: any) => ({ planHash: v.planHash, effectsHash: EFF, actions: ['ACCESS_REMOVAL'], itemCount: v.items.length, refs: v.items.map((i: any) => i.ref) });
function descriptor(perms: unknown[], schemeId = '10000') {
  const a = buildProjectAccess({ key: 'PUB', name: 'P PUB', style: 'classic' }, { id: schemeId, name: 's', permissions: perms as never }, new Map());
  const sub = buildComparableSubset({ inventory: [{ id: '100', key: 'PUB', name: 'P PUB', style: 'classic', schemeId }, { id: '101', key: 'TWO', name: 'P TWO', style: 'classic', schemeId }], access: [{ projectId: '100', browse: a.browse as never, administer: a.administer as never }], adminGroups: [], totals: { accounts: 1, globalAdmins: 1, accountsByType: { atlassian: 1 } } }); if (!sub.ok) throw new Error('subset');
  const datasets = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, { state: 'COMPLETE', freshness: 'FRESH', readAtUtc: T0 }])) as never; const states = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, 'COMPLETE']));
  const d = buildDescriptor({ ref: { snapshotId: 'run-1', contentHash: comparableSubsetHash(sub.value), hashKind: 'CONTENT_HASH', evidenceSchemaVersion: 'ecl.snapshot@2', collectionContext: 'ADMIN_INITIATED', collectedAtUtc: T0, coverage: { legacy: false, overall: 'COMPLETE', datasets: states, projectsBasis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID', historyTruncated: false, projectIdentityPresent: true } } as never, datasets, subset: sub.value }); if (!d.ok) throw new Error('descriptor'); return d.value;
}
/** the REAL evaluation + recommendation path over stored-style evidence, then the recommendation is stored as the pump step would */
async function raise(w: RestoreWorld, perms: unknown[]) {
  const p = buildEnforcementPolicy([{ ruleId: 'PE_NO_PUBLIC_GRANTS', mode: 'ENFORCE_WITH_APPROVAL' }], T0, null); if (!p.ok) throw new Error(p.errors.join());
  const inventory = { payload: buildInventoryPayload({ seq: 1, runId: null, runContentHash: null, accounts: null, groupNames: null, fields: { complete: true, reason: null, items: [] } as never, trashed: null, listsState: 'LOADED' } as never), fields: [], trashed: null, listsState: 'LOADED' } as never;
  const reports = evaluateEnforcementPolicy({ policy: p.value, current: inventory, baseline: null, access: descriptor(perms), nowMs: Date.parse('2026-12-10T00:00:00.000Z') });
  const out = recommendViolations({ policy: p.value, reports, activeExceptions: [], inventoryHash: 'c'.repeat(64), nowUtc: new Date(w.clock.t).toISOString() });
  for (const r of out.recommendations) { const s = await saveRecommendationVersion(w.kv, r); if (s.status === 'REFUSED') throw new Error(s.code); } return out.recommendations;
}
const ANYONE = [{ permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } }]; const LOGGED_IN = [{ permission: 'BROWSE_PROJECTS', holder: { type: 'applicationRole' } }];
const anyoneWorld = () => { const w = restoreWorld(); w.jira.withGrant('10000', 'BROWSE_PROJECTS', 'anyone', ''); return w; };
const grantIdOf = (w: RestoreWorld, type: string, param: string) => { const g = (w.jira as any).schemes.get('10000').grants.find((x: any) => x.permission === 'BROWSE_PROJECTS' && x.holder.type === type && x.holder.parameter === param); return String(g.id); };

describe('R76-03 real findings: one exact grant, removed by its id, through the existing lane', () => {
  it('an "anyone" finding becomes an eligible removal that carries the impact from stored evidence; the plan names the exact grant', async () => {
    const w = anyoneWorld(); const [rec] = await raise(w, ANYONE);
    expect(rec.proposal.intent).toBe('NARROW_ACCESS'); expect(rec.proposal.change).toMatchObject({ op: 'REMOVE_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holderType: 'anyone' }); expect(rec.proposal.evidence.join(' ')).toMatch(/impact:projects-on-scheme=2;projects-read=1;unread-projects-unknown/);
    const c = await inv(w, 'Collect', {}); expect(c.data.eligible.map((e: any) => e.recId)).toEqual([rec.recId]); expect(w.jira.deletes).toHaveLength(0);
    const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); expect(p.ok, JSON.stringify(p)).toBe(true); expect(p.data.view.items.map((i: any) => i.ref)).toEqual(['C5_PERMISSION:permissionscheme:10000:BROWSE_PROJECTS:anyone:-']);
  });
  it('propose, a DIFFERENT administrator approves, execution deletes ONLY that grant id, read-back counts it; the other holders of the permission remain', async () => {
    const w = anyoneWorld(); const [rec] = await raise(w, ANYONE); const id = grantIdOf(w, 'anyone', ''); const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); const ids = { changeId: p.data.view.changeId, recId: rec.recId };
    expect(await inv(w, 'Approve', { ...ids, planHash: p.data.view.planHash }, 1)).toMatchObject({ ok: false }); const a = await inv(w, 'Approve', { ...ids, planHash: p.data.view.planHash }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
    expect((await inv(w, 'Execute', ids, 2)).ok).toBe(true); expect(w.jira.deletes).toHaveLength(0);
    const x = await inv(w, 'Execute', { ...ids, mode: 'EXECUTE', confirm: confirm(a.data.view) }, 2); expect(x.ok, JSON.stringify(x)).toBe(true);
    expect(w.jira.deletes.map((d) => d.path)).toEqual([`/rest/api/3/permissionscheme/10000/permission/${id}`]);
    expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'anyone', '')).toBe(false); expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'applicationRole', '')).toBe(true); expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors')).toBe(true);
    const v = await inv(w, 'Verify', ids, 1); expect(v.data.verified).toBe(true); expect(v.data.recommendation.countsAsRemediation).toBe(true);
  });
  it('an any-logged-in finding removes the application-role grant WITHOUT a parameter and never a named application role', async () => {
    const w = restoreWorld(); w.jira.withGrant('10000', 'BROWSE_PROJECTS', 'applicationRole', 'jira-software'); const [rec] = await raise(w, LOGGED_IN); expect(rec.proposal.change).toMatchObject({ holderType: 'anyLoggedIn' });
    const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); expect(p.ok, JSON.stringify(p)).toBe(true); const ids = { changeId: p.data.view.changeId, recId: rec.recId }; const a = await inv(w, 'Approve', { ...ids, planHash: p.data.view.planHash }, 2);
    const x = await inv(w, 'Execute', { ...ids, mode: 'EXECUTE', confirm: confirm(a.data.view) }, 2); expect(x.ok, JSON.stringify(x)).toBe(true); expect(w.jira.deletes).toHaveLength(1);
    expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'applicationRole', '')).toBe(false); expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'applicationRole', 'jira-software')).toBe(true);
  });
  it('REVIEW outcomes with a reason code, no write: the grant is ambiguous (two identical), absent, or the last holder', async () => {
    const amb = anyoneWorld(); amb.jira.withGrant('10000', 'BROWSE_PROJECTS', 'anyone', ''); const [r1] = await raise(amb, ANYONE);
    expect(await inv(amb, 'Propose', { recId: r1.recId, acknowledgeEffects: EFF })).toMatchObject({ ok: false }); expect(amb.jira.deletes).toHaveLength(0); expect(JSON.stringify(await inv(amb, 'Propose', { recId: r1.recId, acknowledgeEffects: EFF }))).toMatch(/GRANT_AMBIGUOUS/);
    const gone = restoreWorld(); const [r2] = await raise(gone, ANYONE); expect(JSON.stringify(await inv(gone, 'Propose', { recId: r2.recId, acknowledgeEffects: EFF }))).toMatch(/GRANT_NOT_PRESENT/); expect(gone.jira.deletes).toHaveLength(0);
    const last = restoreWorld(); const g = (last.jira as any).schemes.get('10000'); g.grants = g.grants.filter((x: any) => x.permission !== 'BROWSE_PROJECTS'); last.jira.withGrant('10000', 'BROWSE_PROJECTS', 'anyone', ''); const [r3] = await raise(last, ANYONE);
    expect(JSON.stringify(await inv(last, 'Propose', { recId: r3.recId, acknowledgeEffects: EFF }))).toMatch(/LAST_HOLDER_REFUSED/); expect(last.jira.deletes).toHaveLength(0);
  });
  it('drift: a grant replaced (new id) after approval is not removed under the old plan; flag OFF and the kill switch hold', async () => {
    const w = anyoneWorld(); const [rec] = await raise(w, ANYONE); const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); const ids = { changeId: p.data.view.changeId, recId: rec.recId }; const a = await inv(w, 'Approve', { ...ids, planHash: p.data.view.planHash }, 2);
    const go = () => inv(w, 'Execute', { ...ids, mode: 'EXECUTE', confirm: confirm(a.data.view) }, 2);
    w.kill.allow = false; expect(await go()).toMatchObject({ ok: false, code: 'KILL_SWITCH_OFF' }); w.kill.allow = true; w.env.ENTERPRISE_WRITE_ACCESS_REMOVAL = undefined; expect(await go()).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); w.env.ENTERPRISE_WRITE_ACCESS_REMOVAL = 'true';
    const sc = (w.jira as any).schemes.get('10000'); sc.grants = sc.grants.filter((x: any) => x.holder.type !== 'anyone'); w.jira.withGrant('10000', 'BROWSE_PROJECTS', 'anyone', '');   // same holder, NEW grant id
    const r = await go(); expect(r.ok, JSON.stringify(r)).toBe(false); expect(JSON.stringify(r)).toMatch(/STALE_SNAPSHOT/); expect(w.jira.deletes).toHaveLength(0);
  });
  it('a public holder can never be ADDED: only the removal capability accepts it, with the fixed marker', () => {
    const item = { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'anyone', parameter: '-' } };
    expect(normalisePermissionItem(item, true)).toMatchObject({ ok: false, code: 'PUBLIC_HOLDER_REMOVAL_ONLY' }); expect(normalisePermissionItem({ ...item, op: 'REMOVE_GRANT' })).toMatchObject({ ok: false, code: 'HOLDER_TYPE_REFUSED' });
    expect(normalisePermissionItem({ ...item, op: 'REMOVE_GRANT', holder: { type: 'anyone', parameter: 'x' } }, true)).toMatchObject({ ok: false }); expect(normalisePermissionItem({ ...item, op: 'REMOVE_GRANT' }, true)).toMatchObject({ ok: true });
  });
});
