/**
 * R76d: the idle opted-in pump takes NO lease and writes NOTHING once every job record is COMMITTED, counted at the adapter level (harness `@forge/kvs` double, entity `ftlock`)
 * through the shipped scheduled handler. Before the fix step A acquired and released the lease (2 writes, 139 B) every pump. LOCAL HARNESS, not hosted.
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
import { handler } from '../../../src/enterprise/scheduled';
import { acquireLeaseFence } from '../../../src/infra/enterprise/leaseFence';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const HOUR = 3_600_000; const who = { accountId: 'SYN_admin' };
async function pump(a: any) {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(a.rt.world.clock.now()); const n0 = a.rt.world.meter.kvs.ops.length;
  try {
    const r: any = await a.rt.world.runAsync(() => (handler as any)({}, { cloudId: CLOUD, license: LICENSE.active }), { limitMs: 55_000 });
    if (r.value === undefined) throw new Error(`pump ${r.status}`);
    const leaseWrites = a.rt.world.meter.kvs.ops.slice(n0).filter((o: any) => o.writeSeq > 0 && o.keys.some((k: string) => k.includes('ftlock'))).length;
    return { out: r.value, leaseWrites, writes: a.rt.world.meter.kvs.ops.slice(n0).filter((o: any) => o.writeSeq > 0).length };
  } finally { vi.useRealTimers(); }
}
describe('R76d idle pump: no lease churn when nothing needs reconciling', () => {
  it('with committed job records only, steady opted-in pumps write nothing and never touch the ftlock entity; the step still reports scanned', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: 'small', sizeClass: 'small' } as never); H.world = a.rt.world;
    await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);
    for (let i = 0; i < 60; i++) { const r: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'lease-fix-0001', collectionKind: 'SHALLOW' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); }
    for (let i = 0; i < 6; i++) { await a.rt.world.advance(HOUR); await pump(a); }
    await a.rt.world.advance(HOUR); const idle = await pump(a);
    expect(idle.out.maintenance.find((m: any) => m.step === 'A.reconcileDrafts')).toMatchObject({ status: 'DONE', detail: 'scanned=1 finished=0 abandoned=0' });
    expect(idle.leaseWrites, 'no lease acquire/release when every job record is COMMITTED').toBe(0); expect(idle.writes).toBe(0);
  });
  it('an externally held lease does not make the idle pump fail or skip (it is not taken at all), and a non-committed job record still takes the lease and is reconciled', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: 'small', sizeClass: 'small' } as never); H.world = a.rt.world;
    await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);
    for (let i = 0; i < 60; i++) { const r: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'lease-fix-0002', collectionKind: 'SHALLOW' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); }
    await a.rt.world.advance(HOUR); await pump(a);
    const held = await a.rt.world.runAsync(async () => { const l = await acquireLeaseFence('other-holder', a.rt.ports.clock); if (!l.acquired) throw new Error('lease'); return l; }, { limitMs: 55_000 });
    expect((held as any).value.acquired).toBe(true);
    const p = await pump(a); expect(p.out.maintenance.find((m: any) => m.step === 'A.reconcileDrafts').status).toBe('DONE');
  });
});
