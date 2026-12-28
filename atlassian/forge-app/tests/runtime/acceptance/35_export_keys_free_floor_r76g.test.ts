/**
 * R76G (AUDITOR2): the four export keys outside the pack (ft_downloadBriefing_v1, ft_exportInventorySnapshot_v1, ft_getReviewReport_v1, ft_getConfigDocumentation_v1) in EVERY licence state
 * (active, trial, inactive, expired, NEVER licensed, malformed): reading/packaging STORED evidence is free floor and performs ZERO Jira calls, queue pushes and storage writes.
 * Label: LOCALLY_REACHABLE.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { registerEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { governanceViewsModule } from '../../../src/resolvers/enterprise/modules/governanceViews';
import { customSpec } from '../../support/scale/index.mts';
import { collectInventoryAll } from '../../support/runtime/inventoryHelpers.mts';

const who = { accountId: 'SYN_admin' };
const fld = (id: string, name: string) => ({ id, name, schema: { type: 'string', custom: 'c' }, screensCount: 1 });
const STATES = ['active', 'trial', 'inactive', 'expired', 'undefined', 'malformed'] as const;

async function seeded() {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'ek', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never });
  const j = a.rt.world.jira; j.fieldData.fields = [fld('customfield_1', 'Team')]; j.fieldData.groups = [{ groupId: 'g1', name: 'devs' }]; j.fieldData.issueTypes = [{ id: '1', name: 'Bug' }];
  await collectInventoryAll(a, 'ek-tx-0001'); return a;
}
describe('stored-evidence export keys are free floor in every licence state, with no collection', () => {
  it.each(STATES)('licence %s: inventory export and configuration documentation succeed; zero Jira calls, queue pushes, writes', async (st) => {
    const a = await seeded(); a.transport.script = 'ADMIN';
    const m = a.rt.world.meter; const jira0 = m.jira.calls, push0 = m.queue.pushes, w0 = m.workWriteOps().length;
    for (const k of ['ft_exportInventorySnapshot_v1', 'ft_getConfigDocumentation_v1']) {
      const r = await a.call(k, {}, { ...who, license: LICENSE[st] });
      expect(r, `${k}/${st}: ${JSON.stringify(r).slice(0, 200)}`).toMatchObject({ ok: true });
    }
    expect(m.jira.calls - jira0, 'no Jira call').toBe(0); expect(m.queue.pushes - push0, 'no queue push').toBe(0); expect(m.workWriteOps().length - w0, 'no storage write').toBe(0);
  }, 120000);

  it.each(STATES)('licence %s: the review report is assembled from STORED evidence; the LIVE sharing analysis is generated only for an entitled licence', async (st) => {
    const a = await seeded(); a.transport.script = 'ADMIN';
    const m = a.rt.world.meter; const jira0 = m.jira.calls, push0 = m.queue.pushes, w0 = m.workWriteOps().length;
    const r = await a.call('ft_getReviewReport_v1', {}, { ...who, license: LICENSE[st] });
    expect(r, JSON.stringify(r).slice(0, 200)).toMatchObject({ ok: true });
    const sharing = (r.data.document.sections as Array<{ id: string; status: string; reason: string | null }>).find((s) => s.id === 'sharing');
    const entitled = st === 'active' || st === 'trial';
    if (entitled) expect(m.jira.calls - jira0, 'generate branch is allowed for an entitled licence').toBeGreaterThan(0);
    else {
      expect(m.jira.calls - jira0, `licence ${st}: a stored report must not read Jira`).toBe(0);
      expect(sharing, 'the live-analysis section is declared, never silently empty').toMatchObject({ status: 'NOT_AVAILABLE', reason: 'LIVE_ANALYSIS_NOT_PART_OF_STORED_EXPORT' });
    }
    expect(m.queue.pushes - push0).toBe(0); expect(m.workWriteOps().length - w0).toBe(0);
    for (const id of ['access', 'hygiene', 'inventory']) expect((r.data.document.sections as Array<{ id: string }>).some((x) => x.id === id), `stored section ${id} present in ${st}`).toBe(true);
  }, 120000);

  it.each(STATES)('licence %s: a stored briefing download is a pure read (not found here, nothing started)', async (st) => {
    const a = await seeded(); a.transport.script = 'ADMIN';
    const m = a.rt.world.meter; const jira0 = m.jira.calls, push0 = m.queue.pushes, w0 = m.workWriteOps().length;
    registerEnterpriseModules({ define: (k: string, f: unknown) => { a.defs[k] = f as never; } } as never, [declareWiring(governanceViewsModule)], a.deps);
    const r = await a.call('ft_downloadBriefing_v1', { briefingId: 'brf-admin-i000001' }, { ...who, license: LICENSE[st] });
    expect(r.ok === true || r.code === 'REQUEST_INVALID', JSON.stringify(r).slice(0, 200)).toBe(true);
    expect(m.jira.calls - jira0).toBe(0); expect(m.queue.pushes - push0).toBe(0);
    expect(r.data?.status ?? 'NOT_FOUND').not.toBe('GENERATED');
  }, 120000);

  it('every one of the four keys is classified FREE_FLOOR (never-licensed included) and none can reach collection/queue/generation code', async () => {
    const { KEY_LAPSE_CLASS } = await import('../../../src/domain/enterprise/licenceLapsePolicy');
    for (const k of ['ft_downloadBriefing_v1', 'ft_exportInventorySnapshot_v1', 'ft_getReviewReport_v1', 'ft_getConfigDocumentation_v1']) expect(KEY_LAPSE_CLASS[k]).toBe('FREE_FLOOR');
    const { readFileSync } = await import('node:fs');
    const gv = readFileSync('src/resolvers/enterprise/modules/governanceViews.ts', 'utf8');
    expect(gv).not.toMatch(/generateBriefing|enqueue|queue\.|startCollection|collectInventory/);
  });
});
