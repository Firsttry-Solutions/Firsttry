/**
 * Light (SHALLOW) collections never hide the full one. A newest-first window that is cut BEFORE the permission-data filter used to make access screens say no permission data existed
 * (full run + 8 light) and made campaign creation bind to a light run (scope resolves to zero items). The window now counts only matching runs; each light run that was passed over is named
 * (at most 3, then the count). Light collections remain usable for the hygiene, licence, utilisation, dashboard, support and status screens.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { deepRun } from '../../../../src/infra/enterprise/inventoryService';
import { displayToText } from '../../../../src/domain/enterprise/inventory/display';
import { TEMPLATE, createReq } from '../runtimeC/harness.mts';

const who = { accountId: 'SYN_admin' };
async function collect(a: any, req: string, kind: 'FULL' | 'SHALLOW'): Promise<string> {
  let last: any;
  for (let i = 0; i < 400; i++) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: kind }, who);
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined; await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
  }
  expect(last.data.job.state, req).toBe('COMMITTED'); return last.data.job.jobId as string;
}
async function world(name: string, full: boolean, light: number) {
  const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name, users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 } as any), sizeClass: 'small' } as never);
  const ids: { full: string | null; light: string[] } = { full: null, light: [] };
  if (full) { ids.full = await collect(a, `${name}-f0001`, 'FULL'); await a.rt.world.advance(25 * 3_600_000); }
  for (let i = 0; i < light; i++) { ids.light.push(await collect(a, `${name}-l${String(i).padStart(4, '0')}`, 'SHALLOW')); await a.rt.world.advance(2 * 3_600_000); }
  return { a, ids };
}
const text = (d: any) => (d.display ? displayToText(d.display) : '') + '\n' + String(d.text ?? '') + '\n' + String(d.fallbackNotice ?? '');

describe('light collections after a full one', () => {
  for (const light of [1, 9]) it(`full + ${light} light: permission screens use the full run and name the light ones passed over (max 3, then the count); campaigns bind to the full run`, async () => {
    const { a, ids } = await world(`lr${light}`, true, light);
    const deep: any = await deepRun(a.rt.kv); expect(deep.status, 'a full run is found behind the light ones').toBe('OK'); expect(deep.runId).toBe(ids.full);
    expect(deep.newerRunsSkipped.length).toBe(light); expect(deep.newerRunsSkipped.every((x: any) => x.reason === 'NO_DEEP_DATASETS')).toBe(true);
    const r: any = await a.call('ft_getEffectiveAccessReview_v1', {}, who); expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true);
    expect(text(r.data)).not.toMatch(/no permission data (exists|was collected)|NO_COMMITTED_RUN_WITH_DEEP_DATASETS/i);
    expect(r.data.fallback.shownRunId).toBe(ids.full); const t = text(r.data); expect(t).toContain('An older collection is shown');
    if (light > 3) expect(t, 'at most 3 named, then the count').toContain(`and ${light - 3} more`); else expect(t).not.toContain('more;');
    expect(t).not.toMatch(/NO_DEEP_DATASETS/);
    await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who);
    const c: any = await a.call('ft_campCreateCampaign_v1', createReq({ requestId: `create-request-l${light}` }), who);
    expect(c.ok, JSON.stringify(c).slice(0, 300)).toBe(true);
    const f = c.data.evidenceFallback; expect(f.shownSnapshotId).toBe(ids.full); expect(f.newerRunsSkipped.length).toBe(light);
    for (const k of ['ft_getHygieneView_v1', 'ft_getUtilisationReview_v1', 'ft_getLicenceReview_v1', 'ft_getGovernanceDashboard_v1', 'ft_getSupportDetails_v1']) { const x: any = await a.call(k, {}, who); expect(x.ok, k).toBe(true); }
  }, 1_800_000);
  it('no full run at all: permission screens say so and campaign creation is refused, as before', async () => {
    const { a } = await world('lr0full', false, 2);
    const deep: any = await deepRun(a.rt.kv); expect(deep.status).toBe('NONE'); expect(deep.reason).toBe('NO_COMMITTED_RUN_WITH_DEEP_DATASETS');
    await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who);
    const c: any = await a.call('ft_campCreateCampaign_v1', createReq({ requestId: 'create-request-l0' }), who); expect(c.ok).toBe(false);
    const h: any = await a.call('ft_getHygieneView_v1', {}, who); expect(h.ok).toBe(true);
  }, 1_800_000);
  it('1 full + 60 light: the full run is still found, and the storage reads stay bounded', async () => {
    const { a, ids } = await world('lr60', true, 60);
    let reads = 0; const kv: any = a.rt.kv; const get = kv.get.bind(kv), list = kv.list ? kv.list.bind(kv) : null;
    kv.get = async (...x: any[]) => { reads++; return get(...x); }; if (list) kv.list = async (...x: any[]) => { reads++; return list(...x); };
    const deep: any = await deepRun(kv); expect(deep.status).toBe('OK'); expect(deep.runId).toBe(ids.full); expect(deep.newerRunsSkipped.length).toBe(60);
    expect(reads, `storage reads for one deepRun at 1 full + 60 light: ${reads}`).toBeLessThanOrEqual(900);
  }, 3_600_000);
});
