/** R68 batch: filters and dashboards inventory (visibility gap stated, no JQL/owner, partial honest) and the per-project configuration review (observed vs unknown). Local proof. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';

const who = { accountId: 'SYN_admin' };
const fresh = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'shr', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(60 * 60 * 1000 + 1000); } return r; }
const flt = (id: string, name: string, share: Array<{ type: string }>, active = true) => ({ id, name, jql: 'project = SECRET', owner: { accountId: 'SYN_owner_secret', active }, sharePermissions: share });

describe('filters and dashboards inventory', () => {
  it('summarises sharing scope, flags all-user sharing, inactive owners and same names; never shows JQL or owner ids; states the visibility gap', async () => {
    const a = fresh(); const jf = a.rt.world.jira.fieldData;
    jf.filters = [flt('1', 'Open bugs', []), flt('2', 'Everyone', [{ type: 'global' }]), flt('3', 'Team', [{ type: 'group' }, { type: 'project' }], false), flt('4', 'open bugs', [{ type: 'user' }]), { id: 5 }];
    jf.dashboards = [flt('10', 'Board', [{ type: 'loggedin' }])];
    const r = (await a.call('ft_getSharingInventory_v1', {}, who)).data;
    expect(r.filters).toMatchObject({ state: 'PARTIAL', read: 4, unreadable: 1, byScope: { PRIVATE: 1, ALL_USERS: 1, GROUP: 1, PROJECT: 1, USER: 1 } });
    expect(r.filters.sharedWithAllUsers).toEqual([{ id: '2', name: 'Everyone' }]); expect(r.filters.ownerNotActive).toEqual([{ id: '3', name: 'Team' }]); expect(r.filters.duplicateNames[0].ids).toEqual(['1', '4']);
    expect(r.dashboards).toMatchObject({ state: 'COMPLETE', read: 1, byScope: { ALL_USERS: 1 } });
    const text = JSON.stringify(r); expect(text).not.toMatch(/SECRET|SYN_owner_secret/);
    expect(r.display.statement).toMatch(/never says that none exist/); expect(JSON.stringify(r.display)).toMatch(/nothing is called unused/);
    expect(r.display.sections.map((s: any) => s.heading).join('|')).toMatch(/Filters seen by this administrator.*Dashboards seen/);
  }, 120000);
  it('a stop before the end (error, time or page budget) is PARTIAL with its reason; a non-admin is refused; unknown fields are refused', async () => {
    const a = fresh(); const jf = a.rt.world.jira.fieldData;
    jf.filters = Array.from({ length: 2300 }, (_, i) => flt(String(i + 1), `F${i}`, [])); jf.dashboards = [];
    const r = (await a.call('ft_getSharingInventory_v1', {}, who)).data;
    expect(r.filters.state).toBe('PARTIAL'); expect(r.filters.reason).toBe('PAGE_BUDGET'); expect(r.filters.read).toBe(2000); expect(r.filters.totalReported).toBe(2300);
    expect(r.dashboards).toMatchObject({ state: 'COMPLETE', read: 0 });
    expect(await a.call('ft_getSharingInventory_v1', { x: 1 }, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    a.transport.script = 'NOT_ADMIN'; expect(await a.call('ft_getSharingInventory_v1', {}, who)).toMatchObject({ ok: false, debugCode: 'ROLE_NOT_ASSIGNED' });   // R77-L2: a licensed-class key: the central decision answers a non-administrator before any licence read
  }, 120000);
});

describe('per-project configuration review', () => {
  it('shows observed scheme and access with what was not read; a project that was not evaluated is UNKNOWN; bad keys and missing evidence are handled', async () => {
    const a = fresh();
    expect((await a.call('ft_getProjectReview_v1', { key: 'ABC' }, who)).data).toMatchObject({ status: 'NOT_AVAILABLE' });
    await full(a, 'proj-full-00001');
    const dep = (await a.call('ft_getDependencyImpact_v1', {}, who)).data.view.schemes[0];
    const key = (await a.call('ft_getDependencyImpact_v1', { kind: 'SCHEME', name: dep.name }, who)).data.impact.projectKeys[0];
    const r = (await a.call('ft_getProjectReview_v1', { key }, who)).data;
    expect(r.status).toBe('OK'); expect(r.project.schemeName).toBe(dep.name);
    const before = a.rt.world.meter.jira.calls; const again = (await a.call('ft_getProjectReview_v1', { key }, who)).data; expect(a.rt.world.meter.jira.calls).toBe(before);   // measured: 1 call, 0 Jira calls (committed evidence)
    expect(again.text).toBe(r.text); expect(r.text).toMatch(/^Project configuration review/); expect(r.text).toMatch(/\[OBSERVED\] Permission scheme/); expect(r.text).toMatch(/\[UNKNOWN\] Workflow/);
    const rows = JSON.stringify(r.display); expect(rows).toMatch(/Who can browse/); expect(rows).toMatch(/Workflow, screens, fields/); expect(rows).toMatch(/Group membership/);
    expect((await a.call('ft_getProjectReview_v1', { key: 'NOPE' }, who)).data).toMatchObject({ status: 'PROJECT_NOT_EVALUATED' });
    for (const bad of [{}, { key: '1ab' }, { key: 'A' }, { key: 'ABC', x: 1 }, { key: 'abc def' }]) expect(await a.call('ft_getProjectReview_v1', bad as never, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
  }, 300000);
});

describe('support details (pain point P12)', () => {
  it('returns plain text of checklist, settings, running collections and saved results; no Jira content or identifiers; 1 call and 0 Jira calls; admin only', async () => {
    const a = fresh();
    const before = a.rt.world.meter.jira.calls;
    const r = (await a.call('ft_getSupportDetails_v1', {}, who)).data;
    expect(a.rt.world.meter.jira.calls).toBe(before);
    expect(r.text).toMatch(/^Support details/); expect(r.text).toMatch(/Attach this text to your support request/); expect(r.text).toMatch(/No saved collection yet/); expect(r.text).toMatch(/\[OBSERVED\] Collection on/);
    expect(r.text).not.toMatch(/SYN_|accountId|@/);
    await full(a, 'sup-full-000001');
    const r2 = (await a.call('ft_getSupportDetails_v1', {}, who)).data; expect(r2.text).toMatch(/Latest saved collection: /);
    expect(await a.call('ft_getSupportDetails_v1', { x: 1 }, who)).toBeTruthy();
    a.transport.script = 'NOT_ADMIN'; expect(await a.call('ft_getSupportDetails_v1', {}, who)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  }, 300000);
});

describe('access and configuration review report', () => {
  it('combines the existing reviews with explicit NOT_AVAILABLE and UNKNOWN sections, a verifiable content hash, selected projects, and refuses bad input', async () => {
    const { reportHashOf } = await import('../../../src/domain/enterprise/inventory/report');
    const a = fresh(); a.rt.world.jira.fieldData.filters = [flt('1', 'F', [{ type: 'global' }])];
    const empty = (await a.call('ft_getReviewReport_v1', {}, who)).data;
    expect(empty.document.sections.map((s: any) => `${s.id}:${s.status}`)).toEqual(['access:NOT_AVAILABLE', 'hygiene:NOT_AVAILABLE', 'inventory:NOT_AVAILABLE', 'sharing:INCLUDED']);
    expect(empty.text).toMatch(/not available/); expect(empty.text).toMatch(/What was not read/); expect(empty.text).toMatch(/\[UNKNOWN\] Group membership/); expect(empty.text).toMatch(/not a certification/);
    await full(a, 'rep-full-000001'); a.rt.world.jira.fieldData.fields = [{ id: 'customfield_1', name: 'Team', schema: { type: 'string', custom: 'c' }, screensCount: 1, contextsCount: 1 }];
    const dep = (await a.call('ft_getDependencyImpact_v1', {}, who)).data.view.schemes[0];
    const key = (await a.call('ft_getDependencyImpact_v1', { kind: 'SCHEME', name: dep.name }, who)).data.impact.projectKeys[0];
    const r = (await a.call('ft_getReviewReport_v1', { projectKeys: [key] }, who)).data;
    expect(r.document.sections.find((s: any) => s.id === 'access').status).toBe('INCLUDED'); expect(r.document.sections.find((s: any) => s.id === `project-${key}`).status).toBe('INCLUDED');
    expect(r.document.contentHash).toBe(reportHashOf(r.document.sections)); expect(r.text).toContain(r.document.contentHash); expect(r.text).toMatch(/Project configuration review/);
    const again = (await a.call('ft_getReviewReport_v1', { projectKeys: [key] }, who)).data; expect(again.document.contentHash).toBe(r.document.contentHash);
    expect(JSON.stringify(r)).not.toMatch(/SYN_owner_secret|project = SECRET/);
    for (const bad of [{ projectKeys: 'ABC' }, { projectKeys: ['1x'] }, { projectKeys: Array(11).fill('ABC') }, { x: 1 }]) expect(await a.call('ft_getReviewReport_v1', bad as never, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    a.transport.script = 'NOT_ADMIN'; expect(await a.call('ft_getReviewReport_v1', {}, who)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  }, 300000);
});

describe('permission schemes with no project (pain point P08)', () => {
  it('counts schemes read minus schemes used by an evaluated project; UNKNOWN when a project could not be read; counts only', async () => {
    const a = fresh(); await full(a, 'sch-full-000001');
    const d = (await a.call('ft_getDependencyImpact_v1', {}, who)).data;
    expect(d.schemeUse.read).toBeGreaterThanOrEqual(d.schemeUse.assignedToEvaluatedProjects);
    if (d.schemeUse.projectsNotEvaluated === 0) expect(d.schemeUse.notAssignedCandidates).toBe(d.schemeUse.read - d.schemeUse.assignedToEvaluatedProjects); else expect(d.schemeUse.notAssignedCandidates).toBeNull();
    const text = JSON.stringify(d.display); expect(text).toMatch(/Permission schemes with no project/); expect(text).toMatch(/A lead only|could not be read/);
  }, 300000);
});
