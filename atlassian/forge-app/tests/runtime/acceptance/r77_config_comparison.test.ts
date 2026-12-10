/** R77 CFG-CMP: ft_compareExtendedDatasets_v1 through the registered runtime (fake Jira, no network). Flag ENTERPRISE_CONFIG_COMPARISON default OFF. BRANCH_PROVEN only: no gadget screen, hosted behaviour UNVERIFIED. */
import { describe, it, expect, afterEach } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';

const who = { accountId: 'SYN_admin' };
const save = process.env.ENTERPRISE_EXTENDED_DATASETS;
afterEach(() => { if (save === undefined) delete process.env.ENTERPRISE_EXTENDED_DATASETS; else process.env.ENTERPRISE_EXTENDED_DATASETS = save; });
const fresh = (on: boolean) => { process.env.ENTERPRISE_EXTENDED_DATASETS = 'true'; return makeAcceptance({ identity: 'ON', ...(on ? { extraEnv: { ENTERPRISE_CONFIG_COMPARISON: 'ON' } } : {}), tenant: customSpec('small', { name: 'cmp', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never }); };
const wf = (id: string, name: string, transitions = 1) => ({ id, name, scope: { type: 'GLOBAL' }, statuses: [{}], transitions: Array.from({ length: transitions }, () => ({})) });
const collect = (a: ReturnType<typeof fresh>, ds = ['workflows']) => a.call('ft_collectExtendedDatasets_v1', { datasets: ds }, who);
const xdsKeys = async (a: ReturnType<typeof fresh>): Promise<string[]> => { const out: string[] = []; let cursor: string | null = null; do { const p: any = await (a.rt as any).kv.list('ft:gov:v1:xds:', cursor, 50); out.push(...p.keys); cursor = p.nextCursor; } while (cursor); return out.sort(); };
const cmp = async (a: ReturnType<typeof fresh>, p: object = { datasets: ['workflows'] }) => a.call('ft_compareExtendedDatasets_v1', p, who);

describe('configuration comparison via the registered keys', () => {
  it('flag OFF (default): DISABLED, nothing read, and collecting keeps no previous capture', async () => {
    const a = fresh(false); const j = a.rt.world.jira; j.extended.scopeGranted = true; j.extended.lists.workflows = [wf('w1', 'A')];
    expect((await cmp(a)).data).toEqual({ status: 'DISABLED', reason: 'FLAG_OFF' });
    await collect(a); j.extended.lists.workflows = [wf('w1', 'A'), wf('w2', 'B')]; await collect(a);
    expect(await xdsKeys(a)).toEqual(['ft:gov:v1:xds:workflows']);   // the current record only: no previous capture while the flag is OFF
    expect((await cmp(a)).data).toEqual({ status: 'DISABLED', reason: 'FLAG_OFF' });
  });
  it('flag ON: first capture has no baseline; the second shows added, changed and removed; an unchanged third shows no change for the compared dataset only', async () => {
    const a = fresh(true); const j = a.rt.world.jira; j.extended.scopeGranted = true;
    j.extended.lists.workflows = [wf('w1', 'A'), wf('w3', 'C')]; await collect(a);
    expect(await xdsKeys(a)).toEqual(['ft:gov:v1:xds:workflows']);
    const first = (await cmp(a)).data; expect(first.status).toBe('NOTHING_COMPARABLE'); expect(first.comparison.datasets[0]).toMatchObject({ status: 'NOT_COMPARABLE', reason: 'NO_PREVIOUS_CAPTURE' });
    j.extended.lists.workflows = [wf('w1', 'A', 3), wf('w2', 'B')]; await collect(a);
    expect(await xdsKeys(a)).toEqual(['ft:gov:v1:xds:workflows', 'ft:gov:v1:xds:workflows.prev']);
    const second = (await cmp(a)).data; expect(second.status).toBe('CHANGES_OBSERVED');
    expect(second.comparison.datasets[0]).toMatchObject({ status: 'COMPARED', counts: { added: 1, removed: 1, changed: 1 } });
    expect(second.display.sections[0].rows[0].state).toBe('ATTENTION');
    await collect(a);
    const third = (await cmp(a)).data; expect(third.status).toBe('NO_CHANGE_IN_COMPARED_DATASETS'); expect(third.comparison.notComparable).toBe(0);
  });
  it('NEGATIVE: permission lost after a good capture is NOT_COMPARABLE (never "no change"), and the last good baseline survives the denied run', async () => {
    const a = fresh(true); const j = a.rt.world.jira; j.extended.scopeGranted = true;
    j.extended.lists.workflows = [wf('w1', 'A')]; await collect(a); await collect(a);
    j.extended.scopeGranted = false; await collect(a);
    const denied = (await cmp(a)).data; expect(denied.status).toBe('NOTHING_COMPARABLE'); expect(denied.comparison.datasets[0]).toMatchObject({ status: 'NOT_COMPARABLE', reason: 'CURRENT_NOT_PERMITTED', counts: null });
    expect(JSON.stringify(denied)).not.toMatch(/NO_CHANGE/);
    j.extended.scopeGranted = true; j.extended.lists.workflows = [wf('w1', 'A'), wf('w2', 'B')]; await collect(a);
    expect((await cmp(a)).data.comparison.datasets[0]).toMatchObject({ status: 'COMPARED', counts: { added: 1, removed: 0, changed: 0 } });
  });
  it('NEGATIVE: tenant isolation: another installation never sees this installation\'s captures', async () => {
    const a = fresh(true); const b = fresh(true); a.rt.world.jira.extended.scopeGranted = true; a.rt.world.jira.extended.lists.workflows = [wf('w1', 'SecretWorkflowA')];
    await collect(a); await collect(a);
    expect((await cmp(a)).data.status).toBe('NO_CHANGE_IN_COMPARED_DATASETS');
    const other = (await cmp(b)).data; expect(other.status).toBe('NO_DATA'); expect(JSON.stringify(other)).not.toContain('SecretWorkflowA');
  });
  it('NEGATIVE: authorisation: a non-administrator is refused and nothing is read; invalid requests are refused', async () => {
    const a = fresh(true); a.rt.world.jira.extended.scopeGranted = true; a.rt.world.jira.extended.lists.workflows = [wf('w1', 'A')]; await collect(a);
    for (const bad of [{ datasets: [] }, { datasets: ['nope'] }, { datasets: 'workflows' }, { x: 1 }]) expect(await cmp(a, bad)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    a.transport.script = 'NOT_ADMIN'; expect(await cmp(a)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  });
  it('person data in the source never reaches the stored previous capture or the comparison', async () => {
    const a = fresh(true); const j = a.rt.world.jira; j.extended.scopeGranted = true;
    j.extended.lists.workflowSchemes = [{ id: 1, name: 'S', issueTypeMappings: { 1: 'w' }, lastModifiedUser: { accountId: 'SYN_member', displayName: 'Ann Person' } }];
    await collect(a, ['workflowSchemes']); await collect(a, ['workflowSchemes']);
    const out = JSON.stringify((await cmp(a, { datasets: ['workflowSchemes'] })).data) + JSON.stringify(await Promise.all((await xdsKeys(a)).map((k) => (a.rt as any).kv.get(k))));
    for (const s of ['SYN_member', 'Ann Person']) expect(out, s).not.toContain(s);
  });
});
