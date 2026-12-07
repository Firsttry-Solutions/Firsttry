/** R68 objective 4000, XP03/XP04/XP05/XP08: dependency intelligence, on-demand drift over deep runs (existing drift engine), health work queue with financial candidates (savings UNKNOWN). */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec, generateTenant } from '../../support/scale/index.mts';

const who = { accountId: 'SYN_admin' };
const spec = (name: string, over: Record<string, unknown> = {}) => customSpec('small', { name, users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0, ...over } as never);
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); return r.data.job.jobId as string; }

describe('dependency intelligence', () => {
  it('NOT_AVAILABLE without deep evidence; then schemes, groups and roles with project counts; impact of a named object; unknown names are UNKNOWN; hostile input refused', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('dep') as never });
    expect((await a.call('ft_getDependencyImpact_v1', {}, who)).data).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN' });
    await full(a, 'int-full-00001');
    const d = (await a.call('ft_getDependencyImpact_v1', {}, who)).data;
    expect(d.status).toBe('OK'); expect(d.view.totals.projects).toBeGreaterThan(0); expect(d.view.schemes.length).toBeGreaterThan(0); expect(d.view.statement).toMatch(/may still be in use/);
    const sch = d.view.schemes[0];
    const imp = (await a.call('ft_getDependencyImpact_v1', { kind: 'SCHEME', name: sch.name }, who)).data;
    expect(imp.impact).toMatchObject({ found: true, projectCount: sch.projectCount }); expect(imp.display.sections[0].rows[0].state).toBe('OBSERVED');
    expect((await a.call('ft_getDependencyImpact_v1', { kind: 'GROUP', name: 'no-such-group' }, who)).data.impact).toMatchObject({ found: false, projectCount: 0 });
    for (const bad of [{ kind: 'SCHEME' }, { name: 'x' }, { kind: 'WORKFLOW', name: 'x' }, { kind: 'SCHEME', name: '' }, { kind: 'SCHEME', name: 'x'.repeat(257) }, { kind: 'SCHEME', name: 'x', z: 1 }]) expect(await a.call('ft_getDependencyImpact_v1', bad, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
  }, 120000);
});

describe('drift monitor over deep runs (existing drift engine)', () => {
  it('needs two deep runs; compares like with like; reports a widened grant after the site changes; never infers who changed it', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('drift1') as never });
    expect((await a.call('ft_getDriftMonitor_v1', {}, who)).data).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS' });
    await full(a, 'int-full-00002');
    expect((await a.call('ft_getDriftMonitor_v1', {}, who)).data).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'ONLY_ONE_RUN_WITH_DEEP_DATASETS' });
    await a.rt.world.advance(13 * 3_600_000);
    await full(a, 'int-full-00003');
    const same = (await a.call('ft_getDriftMonitor_v1', {}, who)).data;
    expect(['COMPARED', 'NOT_COMPARABLE']).toContain(same.status);
    if (same.status === 'COMPARED') expect(same.summary).toMatchObject({ added: 0, removed: 0, changed: 0 });
    a.rt.world.jira.setTenant(generateTenant(spec('drift1', { planted: { publicProjects: 3, anyLoggedIn: 2, directUser: 1 } }) as never));
    await a.rt.world.advance(13 * 3_600_000);
    await full(a, 'int-full-00004');
    const d = (await a.call('ft_getDriftMonitor_v1', {}, who)).data;
    expect(d.status, JSON.stringify(d).slice(0, 300)).toBe('COMPARED');
    expect(d.summary.added + d.summary.changed + d.summary.widened + d.summary.removed).toBeGreaterThan(0);
    expect(d.limitations.join(' ')).toMatch(/nothing says who made a change/); expect(JSON.stringify(d)).not.toMatch(/SYN_|accountId/);
    expect(await a.call('ft_getDriftMonitor_v1', { x: 1 }, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
  }, 300000);
});

describe('scheduled drift (existing scheduler, app identity only)', () => {
  it('opt-in scheduled collection leaves drift records that the monitor lists; they are NOT_COMPARABLE for incomplete app-visible evidence; the response states that grants are not monitored on a schedule', async () => {
    const a = makeAcceptance({ identity: 'ON' });
    expect((await a.call('ft_getDriftMonitor_v1', {}, who)).data.scheduled).toMatchObject({ total: 0, records: [] });
    await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);
    await a.rt.pump(); await a.rt.drain(); await a.rt.world.advance(25 * 3_600_000); await a.rt.pump(); await a.rt.drain();
    const d = (await a.call('ft_getDriftMonitor_v1', {}, who)).data;
    expect(d.scheduled.total).toBeGreaterThanOrEqual(1); expect(d.scheduled.records[0]).toMatchObject({ status: 'NOT_COMPARABLE' }); expect(d.scheduled.note).toMatch(/no scheduled grant drift/);
    expect(d.display.sections.some((s: any) => /Scope of scheduled monitoring/.test(s.heading))).toBe(true);
    expect(JSON.stringify(d)).not.toMatch(/asUser|SYN_/);
  }, 120000);
});

describe('health work queue and financial candidates', () => {
  it('without evidence the first items say so (P1, UNKNOWN); after collection and a snapshot it lists findings, shared schemes, inactive accounts and field candidates by fixed rules, with no score and savings UNKNOWN', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('health', { projects: 30, schemes: 2 }) as never });
    const empty = (await a.call('ft_getHealthQueue_v1', {}, who)).data;
    expect(empty.items[0]).toMatchObject({ priority: 'P1', category: 'EVIDENCE', basis: 'UNKNOWN' }); expect(empty.financial).toMatchObject({ estimatedSavings: 'UNKNOWN', inactiveAccountsObserved: null });
    await full(a, 'int-full-00005');
    a.rt.world.jira.fieldData.fields = [{ id: 'customfield_10001', name: 'Team', schema: { type: 'string', custom: 'x' }, screensCount: 1 }, { id: 'customfield_10002', name: 'team', schema: { type: 'string', custom: 'x' }, screensCount: 0 }];
    await a.call('ft_collectInventory_v1', { clientRequestId: 'int-snap-0001' }, who);
    const h = (await a.call('ft_getHealthQueue_v1', {}, who)).data;
    const titles = h.items.map((i: any) => i.title).join('|');
    expect(h.items.every((i: any, k: number, all: any[]) => k === 0 || ['P1', 'P2', 'P3'].indexOf(all[k - 1].priority) <= ['P1', 'P2', 'P3'].indexOf(i.priority))).toBe(true);
    expect(titles).toMatch(/access finding/); expect(titles).toMatch(/share name and type/); expect(titles).toMatch(/observed on no screen/); expect(titles).toMatch(/shared by \d+ projects/);
    expect(JSON.stringify(h.items)).not.toMatch(/score|rating|compliant/i); expect(Object.keys(h)).not.toContain('score'); expect(h.statement).toMatch(/not a score/); expect(h.financial.estimatedSavings).toBe('UNKNOWN');
    expect(h.display.sections[1].rows.some((r: any) => r.state === 'UNKNOWN' && /Estimated savings/.test(r.label))).toBe(true);
    a.transport.script = 'NOT_ADMIN';
    for (const k of ['ft_getHealthQueue_v1', 'ft_getDriftMonitor_v1', 'ft_getDependencyImpact_v1']) expect(await a.call(k, {}, who), k).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  }, 120000);
});
