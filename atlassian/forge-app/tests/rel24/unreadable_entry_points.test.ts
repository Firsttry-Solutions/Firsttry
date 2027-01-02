// REL-24 points 4 and 6: every registered entry point is called with an unreadable record of each kind in the store (a job, the installation control record, the settings record). None throws; each answers with a value that names the condition; committed evidence still exports. LOCAL, SIMULATED.
import { describe, expect, it } from 'vitest';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { createScheduledHandler } from '../../src/enterprise/scheduled';
import { healControl } from '../../src/domain/enterprise/collection/runner';
const SPEC = customSpec('small', { name: 'rel24-entry', users: 120, projects: 25, hiddenFromApp: 3, schemes: 3, shortPageRate: 0 });
const ENTRY: Array<[string, (runRef: string) => Record<string, unknown>]> = [
  ['ft_getCollectionStatus_v1', () => ({})],
  ['ft_getCollectionJobStatus_v1', (r) => ({ jobId: r })],
  ['ft_getGovernanceDashboard_v1', () => ({})],
  ['ft_getFirstResultChecklist_v1', () => ({})],
  ['ft_exportOpen_v1', (r) => ({ runRef: r })],
  ['ft_startCollectionJob_v1', () => ({ clientRequestId: 'rel24-after-unreadable' })],
];
const setup = async (kind: 'JOB' | 'CONTROL' | 'FLAGS', later: (record: any) => any = (record) => ({ ...record, someLaterField: 1 })) => {
  const a: any = makeAcceptance({ identity: 'ON', tenant: SPEC as never });
  await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  const first = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'rel24-before-0001' });
  expect(first.data.job.state, 'a committed run exists before the change').toBe('COMMITTED');
  const runRef = first.data.job.jobId as string;
  // The later version's write is PHYSICALLY in the stored row (one extra field), so every reader sees it, through whatever path it reads.
  const m: Map<string, { json: string }> = (a.rt.world.kvs as any).entities.get('ftjob');
  let planted = 0;
  for (const [k, r] of m) { const row = JSON.parse(r.json); const hit = (kind === 'JOB' && row.role === 'JOB') || (kind === 'CONTROL' && /ectl:installation$/.test(k)) || (kind === 'FLAGS' && /ectl:flags$/.test(k)); if (hit) { row.record = later(row.record); r.json = JSON.stringify(row); planted++; } }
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
      expect(r).toMatchObject({ debugCode: kind === 'CONTROL' ? 'STORED_SCHEMA_INCOMPATIBLE' : 'STORED_RECORD_UNREADABLE', retryable: false });   // an extra settings field WITHOUT a higher number is not the newer-version condition (tests/migration, R77-L4)
      expect(`${r.reason} ${r.nextStep}`).not.toMatch(/temporarily unavailable|please try again/i);
    }
  }, 200_000);
  // The two single records have no lifetime: whatever makes one unreadable, the hourly run must go on with the care of stored evidence, and the dashboard must say that no collection starts.
  const SWITCHES = { exceptionEvaluation: true, remediationVerification: true, briefingGeneration: true, reevaluation: true, campaignRecurrence: true };
  const VARIANTS: Array<[string, 'CONTROL' | 'FLAGS', (r: any) => any, string]> = [
    ['a field at the top', 'CONTROL', (r) => ({ ...r, later: 1 }), 'UNKNOWN_FIELD'], ['a field inside quota', 'CONTROL', (r) => ({ ...r, quota: { ...r.quota, later: 1 } }), 'UNKNOWN_FIELD'], ['a damaged value', 'CONTROL', (r) => ({ ...r, version: 'x' }), 'DAMAGED'],
    ['a field at the top', 'FLAGS', (r) => ({ ...r, later: 1 }), 'UNKNOWN_FIELD'], ['a switch inside features', 'FLAGS', (r) => ({ ...r, features: { ...SWITCHES, later: true } }), 'UNKNOWN_FIELD'], ['a damaged value', 'FLAGS', (r) => ({ ...r, scheduleEnabled: 'yes' }), 'DAMAGED'],
    ['a higher number and a new field', 'FLAGS', (r) => ({ ...r, schemaVersion: 2, later: 1 }), 'HIGHER_VERSION'], ['a higher number and a field that is gone', 'FLAGS', (r) => { const { maxPointsPerHour: _gone, ...rest } = r; return { ...rest, schemaVersion: 2 }; }, 'HIGHER_VERSION'], ['a higher number and a new field', 'CONTROL', (r) => ({ ...r, schemaVersion: 2, later: 1 }), 'HIGHER_VERSION'],
  ];
  for (const [what, kind, later, code] of VARIANTS) it(`${kind} with ${what}: the hourly run keeps its maintenance, starts nothing, and the dashboard says so`, async () => {
    const { a } = await setup(kind, later); const before = a.rt.jobKeys().length; await a.rt.world.advance(3_600_000);
    const seen: any[] = []; const hourly = createScheduledHandler(() => a.rt.ports, (() => async (_e: unknown, mode: unknown) => { seen.push(mode); return [{ step: 'probe', status: 'COMPLETED', detail: '' }]; }) as never);
    const r: any = await a.rt.world.runAsync(() => hourly({} as never, {} as never), { limitMs: 55_000 });
    expect(r.status, 'the hourly run ends normally').toBe('COMPLETED');
    expect(r.value.outcome).toBe('STORED_SCHEMA_INCOMPATIBLE'); expect(seen, 'the essential maintenance ran once, and only the essential part').toMatchObject([{ optedIn: false }]);
    expect(a.rt.jobKeys().length, 'no new job').toBe(before);
    const t = (await a.call('ft_getGovernanceDashboard_v1', {})).data.viewModel.tiles.find((x: any) => x.id === 'COLLECTION_HEALTH');
    expect(t.state, 'never shown as current').not.toBe('READY'); expect(t.statusLabel).toBe('New collections are stopped'); expect(t.summary).toContain(code);
    expect(t.summary).not.toMatch(/next due collection still starts|not enabled/);
    const s = await a.call('ft_getCollectionStatus_v1', {}); const newer = code === 'HIGHER_VERSION' || (kind === 'CONTROL' && code === 'UNKNOWN_FIELD');
    expect(s).toMatchObject({ ok: false, retryable: false, debugCode: newer ? 'STORED_SCHEMA_INCOMPATIBLE' : 'STORED_RECORD_UNREADABLE' });
    expect(`${s.reason} ${s.nextStep}`, 'lasting, never worded as an outage').not.toMatch(/temporarily unavailable|please try again/i); expect(/update the app/i.test(`${s.reason} ${s.nextStep}`), 'advice to update only for a newer version').toBe(newer);
    expect(/update the app/i.test(t.summary), 'the page gives the same advice').toBe(newer);
  }, 200_000);
  it('an administrator start whose claim the hourly run freed before the job existed still collects: nothing superseded it', async () => {
    const a: any = makeAcceptance({ identity: 'ON', tenant: SPEC as never }); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
    const port: any = (a.rt.store as any).port; const create = port.create.bind(port); let freed = 0;
    port.create = async (k: string, ...z: any[]) => { if (freed === 0 && /:ejob:/.test(k)) freed = (await healControl(a.rt.store, a.rt.world.clock.now())).releasedActive; return create(k, ...z); };
    const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'rel24-race-0001', collectionKind: 'FULL' });
    expect(freed, 'the hourly run really freed the claim in between').toBe(1);
    expect(r.data.job.state).toBe('COMMITTED');
  }, 200_000);
});
