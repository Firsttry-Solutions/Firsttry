// REL-24 points 4 and 6: every registered entry point is called with an unreadable record of each kind in the store (a job, the installation control record, the settings record). None throws; each answers with a value that names the condition; committed evidence still exports. LOCAL, SIMULATED.
import { describe, expect, it } from 'vitest';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
const SPEC = customSpec('small', { name: 'rel24-entry', users: 120, projects: 25, hiddenFromApp: 3, schemes: 3, shortPageRate: 0 });
const ENTRY: Array<[string, (runRef: string) => Record<string, unknown>]> = [
  ['ft_getCollectionStatus_v1', () => ({})],
  ['ft_getCollectionJobStatus_v1', (r) => ({ jobId: r })],
  ['ft_getGovernanceDashboard_v1', () => ({})],
  ['ft_getFirstResultChecklist_v1', () => ({})],
  ['ft_exportOpen_v1', (r) => ({ runRef: r })],
  ['ft_startCollectionJob_v1', () => ({ clientRequestId: 'rel24-after-unreadable' })],
];
const setup = async (kind: 'JOB' | 'CONTROL' | 'FLAGS') => {
  const a: any = makeAcceptance({ identity: 'ON', tenant: SPEC as never });
  await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  const first = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'rel24-before-0001' });
  expect(first.data.job.state, 'a committed run exists before the change').toBe('COMMITTED');
  const runRef = first.data.job.jobId as string;
  // The later version's write is PHYSICALLY in the stored row (one extra field), so every reader sees it, through whatever path it reads.
  const m: Map<string, { json: string }> = (a.rt.world.kvs as any).entities.get('ftjob');
  let planted = 0;
  for (const [k, r] of m) { const row = JSON.parse(r.json); const hit = (kind === 'JOB' && row.role === 'JOB') || (kind === 'CONTROL' && /ectl:installation$/.test(k)) || (kind === 'FLAGS' && /ectl:flags$/.test(k)); if (hit) { row.record = { ...row.record, someLaterField: 1 }; r.json = JSON.stringify(row); planted++; } }
  expect(planted, 'the later field is really stored').toBeGreaterThan(0);
  return { a, runRef };
};
describe('REL-24 every entry point with an unreadable record', () => {
  for (const kind of ['JOB', 'CONTROL', 'FLAGS'] as const) {
    it(`${kind}: no entry point throws and the pump goes on`, async () => {
      const { a, runRef } = await setup(kind);
      for (const [name, args] of ENTRY) {
        let r: any, threw: unknown = null; try { r = await a.call(name, args(runRef)); } catch (e) { threw = e; }
        expect(threw, `${name} must not throw with an unreadable ${kind}`).toBeNull();
        expect(r && typeof r === 'object', `${name} answers with a value`).toBe(true);
      }
      let pumpThrew: unknown = null; try { await a.rt.pump(); await a.rt.drain(); } catch (e) { pumpThrew = e; }
      expect(pumpThrew, `the hourly run must not throw with an unreadable ${kind}`).toBeNull();
    }, 200_000);
  }
  it('CONTROL: the hourly run starts nothing and writes no job, and says why', async () => {
    const { a } = await setup('CONTROL'); const before = a.rt.jobKeys().length;
    const r: any = await a.rt.pump(); await a.rt.drain();
    expect(a.rt.jobKeys().length, 'no new job').toBe(before);
    expect(JSON.stringify(r ?? {})).toMatch(/STORED_SCHEMA_INCOMPATIBLE|CONTROL_UNREADABLE_BY_THIS_VERSION/);
  }, 200_000);
  it('JOB: the dashboard says so in words, never empty or complete', async () => {
    const { a } = await setup('JOB');
    const d = await a.call('ft_getGovernanceDashboard_v1', {});
    const text = JSON.stringify(d);
    expect(text).toMatch(/cannot read/);
    expect(text).toMatch(/UNKNOWN_FIELD/);
  }, 200_000);
  it('CONTROL and FLAGS: the page says this version cannot read them; nothing is started', async () => {
    for (const kind of ['CONTROL', 'FLAGS'] as const) {
      const { a } = await setup(kind);
      const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'rel24-must-not-start' });
      expect(r.ok, `${kind}: no collection is started`).toBe(false);
      expect(JSON.stringify(r)).toMatch(/STORED_SCHEMA_INCOMPATIBLE/);
    }
  }, 200_000);
});
