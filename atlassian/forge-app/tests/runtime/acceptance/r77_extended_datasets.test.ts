/** R77: the three extended-dataset keys through the registered runtime (fake Jira, no network). Flags default OFF; scope absent = NOT_PERMITTED; person data never stored. */
import { describe, it, expect, afterEach } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { collectInventoryAll } from '../../support/runtime/inventoryHelpers.mts';

const who = { accountId: 'SYN_admin' };
const fresh = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'ext', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
const save = { a: process.env.ENTERPRISE_EXTENDED_DATASETS, b: process.env.ENTERPRISE_AUDIT_RECORD_SOURCE };
afterEach(() => { for (const [k, v] of [['ENTERPRISE_EXTENDED_DATASETS', save.a], ['ENTERPRISE_AUDIT_RECORD_SOURCE', save.b]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
const rec = (id: number, nowMs: number) => ({ id, summary: 'Permission scheme updated', category: 'permissions', eventSource: 'Jira', created: new Date(nowMs - 3_600_000).toISOString().replace('Z', '+0000'), authorAccountId: 'SYN_member', authorKey: 'x', remoteAddress: '10.0.0.1', objectItem: { name: 'Ann Person', typeName: 'PERMISSION_SCHEME' }, changedValues: [{ changedTo: 'ann@example.com' }] });

describe('extended datasets via the registered keys', () => {
  it('flag OFF (default): coverage says DISABLED, collect makes no Jira call, attribution is DISABLED', async () => {
    delete process.env.ENTERPRISE_EXTENDED_DATASETS; delete process.env.ENTERPRISE_AUDIT_RECORD_SOURCE; const a = fresh();
    const c = (await a.call('ft_getExtendedCoverage_v1', {}, who)).data; expect(c.flagEnabled).toBe(false); expect(c.datasets.every((d: any) => d.state === 'DISABLED')).toBe(true);
    expect((await a.call('ft_collectExtendedDatasets_v1', {}, who)).data).toMatchObject({ status: 'DISABLED' }); expect(a.rt.world.jira.extended.calls).toEqual([]);
    expect((await a.call('ft_getChangeAttribution_v1', { collect: true }, who)).data).toMatchObject({ state: 'DISABLED' }); expect(a.rt.world.jira.extended.calls).toEqual([]);
  });
  it('flag ON but scope absent in Jira: every dataset NOT_PERMITTED (403), nothing claimed, attribution NOT_PERMITTED', async () => {
    process.env.ENTERPRISE_EXTENDED_DATASETS = 'true'; process.env.ENTERPRISE_AUDIT_RECORD_SOURCE = 'true'; const a = fresh();
    const r = (await a.call('ft_collectExtendedDatasets_v1', { datasets: ['workflows', 'licence', 'screens'] }, who)).data;
    expect(r.results.map((x: any) => x.state)).toEqual(['NOT_PERMITTED', 'NOT_PERMITTED', 'NOT_PERMITTED']);
    const c = (await a.call('ft_getExtendedCoverage_v1', {}, who)).data; expect(c.datasets.find((d: any) => d.id === 'workflows')).toMatchObject({ state: 'NOT_PERMITTED', readCount: null }); expect(c.complete).toBe(0);
    expect((await a.call('ft_getChangeAttribution_v1', { collect: true }, who)).data).toMatchObject({ state: 'NOT_PERMITTED', window: null, eventsSeen: 0 });
  });
  it('flag ON and scope granted: datasets COMPLETE, person data never stored, audit records attributed to unattributed/pseudonymous authors with coverage statement', async () => {
    process.env.ENTERPRISE_EXTENDED_DATASETS = 'true'; process.env.ENTERPRISE_AUDIT_RECORD_SOURCE = 'true'; const a = fresh(); const j = a.rt.world.jira;
    j.extended.scopeGranted = true; j.extended.lists.workflows = [{ id: 'w1', name: 'Software workflow', scope: { type: 'GLOBAL' }, statuses: [{}], transitions: [{}, {}] }];
    j.extended.lists.workflowSchemes = [{ id: 1, name: 'Scheme', issueTypeMappings: { 1: 'w' }, lastModifiedUser: { accountId: 'SYN_admin', displayName: 'Ann Person' } }];
    j.extended.roles = [{ key: 'jira-software', name: 'Jira Software', userCount: 5, numberOfSeats: 10, groups: ['g-secret'] }]; j.extended.auditRecords = [rec(1, (a.deps as any).clock.nowMs()), rec(2, (a.deps as any).clock.nowMs())];
    const r = (await a.call('ft_collectExtendedDatasets_v1', { datasets: ['workflows', 'workflowSchemes', 'licence'] }, who)).data; expect(r.results.map((x: any) => x.state)).toEqual(['COMPLETE', 'COMPLETE', 'COMPLETE']);
    const c = (await a.call('ft_getExtendedCoverage_v1', {}, who)).data; expect(c.datasets.find((d: any) => d.id === 'workflowSchemes')).toMatchObject({ state: 'COMPLETE', readCount: 1 }); expect(c.datasets.find((d: any) => d.id === 'screens').state).toBe('UNKNOWN');
    const at = (await a.call('ft_getChangeAttribution_v1', { collect: true }, who)).data; expect(at).toMatchObject({ state: 'COMPLETE_WINDOW', eventsSeen: 2, jiraRetention: 'UNVERIFIED' });
    const all = JSON.stringify([c, at, r]) + JSON.stringify([...(a.rt.world as any).kv?.m ?? []]);
    for (const s of ['SYN_admin', 'SYN_member', 'Ann Person', 'ann@example', '10.0.0.1', 'g-secret']) expect(all, s).not.toContain(s);
    expect((await a.call('ft_getChangeAttribution_v1', {}, who)).data.eventsSeen).toBe(2);
  });
  it('fan-out datasets use the newest saved inventory (group member counts store only totals)', async () => {
    process.env.ENTERPRISE_EXTENDED_DATASETS = 'true'; const a = fresh(); const j = a.rt.world.jira;
    j.fieldData.groups = [{ groupId: 'gA', name: 'team-a' }]; j.fieldData.fields = []; j.fieldData.issueTypes = []; await collectInventoryAll(a, 'ext-snap-00001');
    j.extended.scopeGranted = true; j.extended.groupTotals = { gA: 9 };
    const r = (await a.call('ft_collectExtendedDatasets_v1', { datasets: ['groupMemberCounts'] }, who)).data; expect(r.results[0]).toMatchObject({ state: 'COMPLETE', readCount: 1 }); expect(JSON.stringify(r)).not.toMatch(/SYN_member|Member Name|m@example/);
  }, 120000);
  it('input validation and administrator-only', async () => {
    process.env.ENTERPRISE_EXTENDED_DATASETS = 'true'; const a = fresh();
    for (const bad of [{ datasets: [] }, { datasets: ['nope'] }, { datasets: 'workflows' }, { x: 1 }]) expect(await a.call('ft_collectExtendedDatasets_v1', bad, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await a.call('ft_getExtendedCoverage_v1', { x: 1 }, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    a.transport.script = 'NOT_ADMIN'; for (const k of ['ft_getExtendedCoverage_v1', 'ft_collectExtendedDatasets_v1', 'ft_getChangeAttribution_v1']) expect(await a.call(k, {}, who)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
    expect(a.rt.world.jira.extended.calls).toEqual([]);
  });
});
