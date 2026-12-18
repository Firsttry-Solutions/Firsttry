/**
 * R76 continuation A, item 3: scheduled processing must not RECREATE deleted information. Entry is the REAL scheduled `handler` (src/enterprise/scheduled.ts) and the REAL deletion tool
 * (src/resolvers/ft_deleteSnapshots_v1.ts) over the harness doubles of `@forge/kvs` (same wiring as 30_pump_shipped_path). SOURCE-level proof: NOT hosted.
 *   - while a deletion job is open EVERY pump invocation (licensed or lapsed) writes nothing at all (the licence-lapse ledger record and the free-floor maintenance used to run before the deletion check);
 *   - after a COMPLETE deletion the next N pump invocations (all steps) write nothing customer-derived: the installation is NOT opted in (the opt-in flag was deleted with the control records) and a fresh,
 *     explicit opt-in is required before any scheduled collection;
 *   - the only record that may remain is the spent-confirmation tombstone {spent, at} (no customer data).
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any, pushes: 0 }));
vi.mock('@forge/kvs', async () => {
  const sc = await import('../../support/scale/index.mts'); const { withEntityQuery } = await import('../../support/runtimeA/entityQuery.mts');
  const m: any = sc.forgeKvsMock(() => H.world); const lazy = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  const WhereConditions = new Proxy(m.WhereConditions, { get: (t: any, p: any) => (p === 'equalTo' ? (v: unknown) => ({ condition: 'EQUAL_TO', values: [v] }) : t[p]) });
  return { ...m, WhereConditions, Sort: { ASC: 'ASC', DESC: 'DESC' }, kvs: lazy, default: lazy };
});
vi.mock('@forge/events', () => ({ Queue: class { async push(e: unknown[]) { H.pushes += e.length; return { jobId: 'job-1' }; } }, InvocationError: class extends Error {}, InvocationErrorCode: { FUNCTION_RETRY_REQUEST: 'FUNCTION_RETRY_REQUEST' } }));
vi.mock('@forge/api', async () => (await import('../../support/scale/index.mts')).forgeApiMock(() => H.world));
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { handler as pump } from '../../../src/enterprise/scheduled';
import { handler as deletion } from '../../../src/resolvers/ft_deleteSnapshots_v1';
import { ALL_SECRET_KEYS } from '../../../src/domain/enterprise/deletionCoverage';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const HOUR = 3_600_000; const who = { accountId: 'SYN_admin' };
const fresh = () => { const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'delpump', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); H.world = a.rt.world; return a; };
async function collect(a: any, req: string) { for (let i = 0; i < 60; i++) { const r: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) return r; await a.rt.world.advance(30_000); } throw new Error('collection did not finish'); }
async function pumpOnce(a: any, license: unknown = LICENSE.active) {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(a.rt.world.clock.now());
  try { const o: any = await a.rt.world.runAsync(() => (pump as any)({}, { cloudId: CLOUD, license }), { limitMs: 55_000 }); if (o.value === undefined) throw new Error(`pump ${o.status}: ${o.error?.message}`); return o.value as { outcome: string }; } finally { vi.useRealTimers(); }
}
const del = async (a: any, payload: any) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(a.rt.world.clock.now()); try { return ((await a.rt.world.runAsync(() => (deletion as any)({ payload, context: { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'SYN_admin' } }))) as any).value; } finally { vi.useRealTimers(); } };
const entityKeys = (world: any, name: string): string[] => [...((world.kvs as any).entities.get(name)?.keys() ?? [])].sort();
/** R76 monitoring: the pump status record (step names, bounded codes, instants; no customer data, shape checked below) is operational metadata the essential steps keep; it is excluded from the "nothing customer-derived" comparison. */
const PST = 'ft:gov:v1:exl:pst:status';
const pstIsDataFree = (world: any): boolean => { const r = world.kvs.rawGet(PST); return r === undefined || /^[\x20-\x7e]*$/.test(JSON.stringify(r)) && !/accountId|projectKey|issue|rvw_|fsc_|@/.test(JSON.stringify(r)); };
const everything = (world: any) => ({ plain: world.kvs.rawKeys('').filter((k: string) => k !== PST), jobs: entityKeys(world, 'ftjob'), gov: entityKeys(world, 'ftgov'), secrets: world.kvs.rawSecretKeys('') });
const TOMBSTONE = ['ft:delete:token:v1'];

async function seedAndDeleteCompletely(a: any, settle: string, restoreFlags?: (row: unknown) => void) {
  process.env.FT_DELETION_SETTLE_MS = settle;
  await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);
  await collect(a, 'dp-collect-0001'); await a.rt.world.advance(2 * HOUR);
  expect((await pumpOnce(a)).outcome).toBe('RAN');                         // the installation is opted in, licensed, and the pump does work
  for (const k of ALL_SECRET_KEYS.filter((x) => /:(actsec|refsec|rcpsec):(1|2)$/.test(x))) a.rt.world.kvs.rawSecretSet(k, 'ab'.repeat(32));
  const p = await del(a, { action: 'PREVIEW' }); expect(p.status).toBe('PREVIEW');
  const flags = a.rt.world.kvs.entityRaw('ftjob', 'ft:gov:v1:ectl:flags'); expect(flags, 'the opt-in is stored under the logical key (Lane 2 layout)').toBeDefined();
  const r = await del(a, { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
  restoreFlags?.(flags);   // a pump that started BEFORE the deletion could still hold an opted-in view: model it by keeping the opt-in present while the job is open
  return r;
}

describe('R76 continuation A: the pump cannot recreate deleted data', () => {
  it('while the deletion job is open (waiting for the settle interval) every pump invocation, licensed or lapsed, writes NOTHING', async () => {
    const a = fresh();
    const first = await seedAndDeleteCompletely(a, '120000', (row) => a.rt.world.kvs.entityRawSet('ftjob', 'ft:gov:v1:ectl:flags', row));
    expect(first).toMatchObject({ status: 'IN_PROGRESS', deletionState: 'PENDING_VERIFICATION', phase: 'AWAITING_SETTLE' });
    expect(a.rt.world.kvs.rawHas('ft:delete:job:v1')).toBe(true);
    const snap = JSON.stringify(everything(a.rt.world));
    for (const lic of [LICENSE.active, LICENSE.inactive, LICENSE.expired, undefined]) {
      expect((await pumpOnce(a, lic)).outcome, JSON.stringify(lic)).toBe('DELETION_IN_PROGRESS');
      await a.rt.world.advance(2 * HOUR);
    }
    expect(JSON.stringify(everything(a.rt.world))).toBe(snap);   // not even the one-record-per-day licence-lapse ledger entry, and no maintenance write
  }, 300_000);

  it('after COMPLETE deletion the next N pump invocations (all steps, licensed and lapsed) write nothing customer-derived; scheduled collection needs a FRESH opt-in', async () => {
    const a = fresh(); let r: any = await seedAndDeleteCompletely(a, '0');
    for (let i = 0; i < 40 && r.status === 'IN_PROGRESS'; i++) r = await del(a, { action: 'CONTINUE' });
    // a collection through the legacy path registers chain entries the registry cannot prove complete: IDENTIFIED_RECORD_DELETION is the truthful state there; either terminal state must leave NOTHING behind
    expect(['DELETED', 'DELETED_IDENTIFIED']).toContain(r.status); expect(['COMPLETE_VERIFIED_DELETION', 'IDENTIFIED_RECORD_DELETION']).toContain(r.deletionState);
    const world = a.rt.world;
    console.log('DBGK', JSON.stringify(everything(world)));
    expect(world.kvs.rawKeys('')).toEqual(TOMBSTONE); expect(entityKeys(world, 'ftjob')).toEqual([]); expect(entityKeys(world, 'ftgov')).toEqual([]); expect(world.kvs.rawSecretKeys('')).toEqual([]);
    const before = JSON.stringify(everything(world)); const outcomes: string[] = [];
    for (let i = 0; i < 12; i++) { await world.advance(HOUR + i * 60_000); outcomes.push((await pumpOnce(a, i % 3 === 2 ? LICENSE.inactive : LICENSE.active)).outcome); }
    expect(new Set(outcomes)).toEqual(new Set(['NOT_OPTED_IN']));          // the opt-in flag was deleted with the control records: nothing else is read or written
    expect(JSON.stringify(everything(world))).toBe(before); expect(pstIsDataFree(world)).toBe(true);
    // a FRESH explicit opt-in is what re-enables scheduled work (and only then may data appear again)
    expect((await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who))).toBeTruthy();
    await world.advance(2 * HOUR); expect((await pumpOnce(a)).outcome).toBe('RAN');
  }, 600_000);
});
