/** R68 batch: groups catalogue, issue types and permission schemes in the inventory (current scopes only), candidates labelled observed vs unknown, diff, and the explicit list of what the current scopes cannot read. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { collectInventoryAll } from '../../support/runtime/inventoryHelpers.mts';

const who = { accountId: 'SYN_admin' };
const fresh = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'cat', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); }

describe('catalogues beyond fields', () => {
  it('reads groups (paged), issue types and the permission schemes of the newest full run; groups not seen in grants are leads with membership UNKNOWN; unreadable entries make a section PARTIAL; nothing identifying is stored', async () => {
    const a = fresh(); await full(a, 'cat-full-00001');
    const observed: string[] = (await a.call('ft_getHygieneView_v1', {}, who)).data.groups.names; expect(observed.length).toBeGreaterThan(0);
    const jira = a.rt.world.jira;
    jira.fieldData.groups = [...observed.map((n, k) => ({ groupId: `g-${k}`, name: n })), ...Array.from({ length: 118 }, (_, k) => ({ groupId: `x-${k}`, name: `orphan-group-${k}` })), { groupId: 'bad', name: 'someone@example.com' }, { name: 'no-id' }];
    jira.fieldData.issueTypes = [{ id: '10001', name: 'Bug', subtask: false, hierarchyLevel: 0 }, { id: '10002', name: 'Task' }, { id: '10003', name: 'bug' }, { id: 'zz', name: 'Bad id' }];
    const { last } = await collectInventoryAll(a, 'cat-snap-0001');
    expect(last, JSON.stringify(last).slice(0, 240)).toMatchObject({ ok: true, data: { status: 'CREATED' } });
    const s = (await a.call('ft_getInventorySnapshot_v1', {}, who)).data; const c = s.snapshot.catalogs;
    expect(c.groupCatalogue).toMatchObject({ state: 'PARTIAL', reason: 'UNREADABLE_ENTRIES', readCount: observed.length + 118 }); expect(c.issueTypes).toMatchObject({ state: 'PARTIAL', reason: 'UNREADABLE_ENTRIES', readCount: 3 });
    expect(c.schemes.state).toBe('COMPLETE'); expect(c.schemes.items.reduce((n: number, x: any) => n + x.p, 0)).toBe(6);
    expect(s.catalogCandidates.groupsNotInGrants.length).toBe(118); expect(s.catalogCandidates.groupsNotInGrants[0]).toMatchObject({ label: 'OBSERVED_IN_CATALOGUE_NOT_IN_PERMISSION_GRANTS', membership: 'UNKNOWN', useElsewhere: 'UNKNOWN' });
    expect(s.catalogCandidates.duplicateIssueTypes).toEqual([{ name: 'Bug', ids: ['10001', '10003'], label: 'OBSERVED_SAME_NAME' }]);
    expect(JSON.stringify(s)).not.toContain('someone@example.com');
    const rows = s.display.sections.find((x: any) => /Not readable with the current scopes/.test(x.heading)).rows; expect(rows.length).toBe(8);
    expect(rows.map((r: any) => r.detail).join(' ')).toMatch(/manage:jira-configuration/); expect(rows.every((r: any) => r.state === 'UNKNOWN')).toBe(true);
    // second version: a group and an issue type added, one renamed -> semantic diff per section
    jira.fieldData.groups = [...jira.fieldData.groups.slice(0, 10), { groupId: 'new-1', name: 'brand-new' }]; jira.fieldData.issueTypes = [{ id: '10001', name: 'Defect' }, { id: '10002', name: 'Task' }, { id: '10004', name: 'Epic' }];
    await collectInventoryAll(a, 'cat-snap-0002');
    const d = (await a.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2 }, who)).data;
    expect(d.issueTypes).toMatchObject({ status: 'NOT_COMPARABLE' });   // version 1 had an unreadable entry: never compared as if complete
    expect(d.schemes.status).toBe('COMPARED'); expect(d.groupCatalogue.status).toBe('NOT_COMPARABLE');
  }, 300000);

  it('a clean pair of versions is compared per section; a version without a full collection leaves schemes UNKNOWN; a version taken before catalogues existed reads as UNKNOWN', async () => {
    const a = fresh(); const jira = a.rt.world.jira;
    jira.fieldData.groups = [{ groupId: 'g1', name: 'alpha' }, { groupId: 'g2', name: 'beta' }]; jira.fieldData.issueTypes = [{ id: '1', name: 'Bug' }, { id: '2', name: 'Task' }];
    await collectInventoryAll(a, 'cat-snap-0010');
    const s1 = (await a.call('ft_getInventorySnapshot_v1', {}, who)).data; expect(s1.snapshot.catalogs.schemes).toMatchObject({ state: 'UNKNOWN', reason: 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS' });
    expect(s1.catalogCandidates.groupsNotInGrants).toBeNull();   // no evaluated grants: cannot list, says so
    jira.fieldData.groups = [{ groupId: 'g1', name: 'alpha-renamed' }, { groupId: 'g3', name: 'gamma' }]; jira.fieldData.issueTypes = [{ id: '1', name: 'Bug' }, { id: '3', name: 'Story' }];
    await collectInventoryAll(a, 'cat-snap-0011');
    const d = (await a.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2 }, who)).data;
    expect(d.groupCatalogue).toMatchObject({ status: 'COMPARED', added: [{ id: 'g3' }], removed: [{ id: 'g2' }], changed: [{ id: 'g1', changes: ['name'] }] }); expect(d.issueTypes).toMatchObject({ status: 'COMPARED', added: [{ id: '3' }], removed: [{ id: '2' }] });
    expect(d.schemes).toMatchObject({ status: 'NOT_COMPARABLE' });
    const display = (await a.call('ft_getInventorySnapshot_v1', {}, who)).data.display; expect(JSON.stringify(display)).toMatch(/Groups: added 1, removed 1, changed 1/);
  }, 300000);
});
