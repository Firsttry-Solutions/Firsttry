/** R68 batch (XP13, XP08): dry-run change planning (no execution path, unknowns and non-reversibility stated) and licence review candidates (verified data only, no saving, no inactive-equals-unused claim). Local proof. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { collectInventoryAll } from '../../support/runtime/inventoryHelpers.mts';

const who = { accountId: 'SYN_admin' };
const fld = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, schema: { type: 'string', custom: 'c' }, screensCount: 2, contextsCount: 1, ...over });
const fresh = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'plan', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); }

describe('dry-run change plan', () => {
  it('lists affected projects from the collected permissions, states the unknowns, the non-reversibility and that nothing is executed; a missing target and missing evidence are stated, never guessed', async () => {
    const a = fresh();
    expect((await a.call('ft_planChange_v1', { kind: 'SCHEME', name: 'x', action: 'MODIFY' }, who)).data).toMatchObject({ status: 'NOT_AVAILABLE', mode: 'DRY_RUN', execution: 'NONE' });
    await full(a, 'plan-full-00001');
    const dep = (await a.call('ft_getDependencyImpact_v1', {}, who)).data.view.schemes[0];
    const p = (await a.call('ft_planChange_v1', { kind: 'SCHEME', name: dep.name, action: 'REMOVE' }, who)).data;
    expect(p).toMatchObject({ status: 'PLANNED', mode: 'DRY_RUN', execution: 'NONE' }); expect(p.affected[0].label).toContain(`${dep.projectCount} project(s)`);
    expect(p.reversibility).toMatch(/NOT reversible by FirstTry/); expect(p.statement).toMatch(/holds no write permission/); expect(p.unknown.map((u: any) => u.label).join('|')).toMatch(/Workflows.*Filters.*Automation.*Issues/);
    expect(p.beforeYouStart.join(' ')).toMatch(/not backups/); expect(p.steps.join(' ')).toMatch(/do it in Jira administration yourself/); expect(p.steps.join(' ')).toMatch(/does not say who/);
    expect((await a.call('ft_planChange_v1', { kind: 'SCHEME', name: dep.name, action: 'REMOVE' }, who)).data.planHash).toBe(p.planHash);   // deterministic
    expect((await a.call('ft_planChange_v1', { kind: 'SCHEME', name: dep.name, action: 'MODIFY' }, who)).data.reversibility).toMatch(/not verified here/);
    expect((await a.call('ft_planChange_v1', { kind: 'GROUP', name: 'no-such', action: 'REMOVE' }, who)).data).toMatchObject({ status: 'TARGET_NOT_FOUND', reason: 'NOT_SEEN_IN_COLLECTED_PERMISSIONS' });
    // fields and issue types from the newest inventory version
    expect((await a.call('ft_planChange_v1', { kind: 'FIELD', name: 'Team', action: 'REMOVE' }, who)).data).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'NO_INVENTORY_SNAPSHOT' });
    a.rt.world.jira.fieldData.fields = [fld('customfield_1', 'Team'), fld('customfield_2', 'team', { screensCount: 0 })]; a.rt.world.jira.fieldData.issueTypes = [{ id: '10', name: 'Bug' }];
    await collectInventoryAll(a, 'plan-snap-0001');
    const f = (await a.call('ft_planChange_v1', { kind: 'FIELD', name: 'Team', action: 'REMOVE' }, who)).data;
    expect(f.status).toBe('PLANNED'); expect(f.affected.length).toBe(2); expect(f.unknown[0].label).toBe('More than one match'); expect(f.affected[1].detail).toMatch(/observed on 0 screen/);
    expect((await a.call('ft_planChange_v1', { kind: 'FIELD', name: 'customfield_1', action: 'MODIFY' }, who)).data.affected.length).toBe(1);
    expect((await a.call('ft_planChange_v1', { kind: 'ISSUE_TYPE', name: 'bug', action: 'MODIFY' }, who)).data.affected[0].label).toBe('Bug (10)');
    expect((await a.call('ft_planChange_v1', { kind: 'FIELD', name: 'Nothing', action: 'MODIFY' }, who)).data).toMatchObject({ status: 'TARGET_NOT_FOUND', reason: 'NOT_IN_LATEST_INVENTORY' });
    expect(f.display.sections.some((s: any) => /Reversibility/.test(s.heading))).toBe(true);
    for (const bad of [{}, { kind: 'WORKFLOW', name: 'x', action: 'MODIFY' }, { kind: 'FIELD', name: '', action: 'MODIFY' }, { kind: 'FIELD', name: 'x', action: 'DELETE' }, { kind: 'FIELD', name: 'x'.repeat(257), action: 'MODIFY' }, { kind: 'FIELD', name: 'a\u0000b', action: 'MODIFY' }, { kind: 'FIELD', name: 'x', action: 'MODIFY', extra: 1 }]) expect(await a.call('ft_planChange_v1', bad as never, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    a.transport.script = 'NOT_ADMIN'; expect(await a.call('ft_planChange_v1', { kind: 'FIELD', name: 'x', action: 'MODIFY' }, who)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  }, 300000);
  it('there is no execution path: the planning code and its module never reference a Jira write, asUser, asApp or a mutating HTTP method', () => {
    for (const f of ['src/domain/enterprise/inventory/changePlan.ts', 'src/resolvers/enterprise/modules/inventory.ts']) { const c = readFileSync(join(__dirname, '../../../', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''); expect(c, f).not.toMatch(/asUser|asApp|requestJira|method:\s*['"](POST|PUT|DELETE|PATCH)/i); }
  });
});

describe('licence review candidates', () => {
  it('shows account state counts and states what is unknown; no saving figure, no inactive-equals-unused claim; NOT_AVAILABLE without evidence', async () => {
    const a = fresh();
    expect((await a.call('ft_getLicenceCandidates_v1', {}, who)).data).toMatchObject({ status: 'NOT_AVAILABLE' });
    await full(a, 'lic-full-00001');
    const l = (await a.call('ft_getLicenceCandidates_v1', {}, who)).data;
    expect(l).toMatchObject({ status: 'OK', estimatedSavings: 'UNKNOWN' }); expect(l.totals.active + l.totals.inactive).toBe(l.totals.accounts); expect(l.byType.reduce((n: number, t: any) => n + t.total, 0)).toBe(l.totals.accounts);
    expect(l.statement).toMatch(/does not mean the person does not use Jira/); expect(l.statement).toMatch(/cannot deactivate anyone and computes no saving/);
    expect(JSON.stringify(l)).not.toMatch(/SYN_|accountId|"saving"|\$|EUR|USD/); expect(l.unknown.map((x: any) => x.label)).toEqual(['Estimated savings', 'Last activity', 'Which accounts']);
    expect(l.display.sections.some((s: any) => /Candidates/.test(s.heading))).toBe(true);
    expect(await a.call('ft_getLicenceCandidates_v1', { x: 1 } as never, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    a.transport.script = 'NOT_ADMIN'; expect(await a.call('ft_getLicenceCandidates_v1', {}, who)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  }, 300000);
});
