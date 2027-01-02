/** CORRECTIVE D10 (hosted "Scheduled collection: Could not be loaded (READER_FAILED)"): the dashboard collection-health reader against job and control records written by the REAL EntityJobStore through the production KvStore adapter. */
import { describe, it, expect } from 'vitest';
import { JiraQuotaPool, customSpec, kvsModuleOf } from '../support/scale/index.mts';
import { withEntityQuery } from '../support/runtimeA/entityQuery.mts';
import { makeRuntime } from '../domain/enterprise/runtime/support/runtimeRig.mts';
import { buildEnterpriseRuntime } from '../../src/infra/enterprise/deletionWiring';
import { createCollectionStatusReader } from '../../src/infra/enterprise/reportingReaders';

const tenant = customSpec('small', { name: 'corr-d10', users: 300, projects: 10, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 });
const adapterKv = (rt: ReturnType<typeof makeRuntime>) => {
  const m = kvsModuleOf(() => rt.world.kvs) as any;
  return buildEnterpriseRuntime({ kvs: withEntityQuery(rt.world.kvs), WhereConditions: m.WhereConditions, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, Filter: m.Filter, FilterConditions: m.FilterConditions } as never).kv;
};
const reader = (rt: ReturnType<typeof makeRuntime>) => createCollectionStatusReader({ kv: adapterKv(rt), clock: { nowMs: () => rt.world.clock.now() } as never });

describe('collection health reader over the real job store', () => {
  it('no monitoring configuration and no jobs: the valid empty state (null), not a failure', async () => {
    const rt = makeRuntime({ pool: new JiraQuotaPool(1_000_000), tenant });
    expect(await reader(rt).health()).toBeNull();
  });
  it('a stranded WAITING_QUOTA administrator job written by the real store is readable', async () => {
    const rt = makeRuntime({ pool: new JiraQuotaPool(60), tenant });
    const first = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'health-reader-0001', collectionKind: 'FULL' });
    expect(first.data.job.state).toBe('WAITING_QUOTA');
    const h = await reader(rt).health();
    expect(h).toMatchObject({ scheduleEnabled: false, consecutiveFailures: 0 });
    expect(h!.recentRuns.map((r) => r.state)).toEqual(['WAITING_QUOTA']);
  }, 120000);
  it('flags written by the real store (casFlags) are readable', async () => {
    const rt = makeRuntime({ pool: new JiraQuotaPool(1_000_000), tenant });
    const { DEFAULT_FLAGS } = await import('../../src/domain/enterprise/collection/controlFlags');
    expect((await rt.store.casFlags(0, { ...DEFAULT_FLAGS, version: 1, scheduleEnabled: false, maxPointsPerHour: 500 })).ok).toBe(true);
    expect(await reader(rt).health()).toMatchObject({ scheduleEnabled: false });
  });
  it('a corrupt job record is named (count and code, never an invented healthy state) and a storage exception stays an explicit failure', async () => {
    const rt = makeRuntime({ pool: new JiraQuotaPool(60), tenant });
    const first = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'health-reader-0002', collectionKind: 'FULL' });
    const key = `ft:gov:v1:ejob:${first.data.job.jobId}`;
    const kvs = rt.world.kvs as any; const row = kvs.entityRaw('ftjob', key);
    kvs.entityRawSet('ftjob', key, { ...row, record: { ...row.record, state: 'NOT_A_STATE' } });
    const named = await reader(rt).health();
    expect(named!.unreadable, 'the unreadable job is counted and named').toEqual({ jobs: 1, records: [], codes: ['UNKNOWN_VALUE'] });
    expect(named!.recentRuns.length, 'it is not shown as a run').toBe(0);
    const boom = createCollectionStatusReader({ kv: { get: async () => { throw new Error('STORAGE_DOWN'); }, list: async () => ({ keys: [] }) } as never, clock: { nowMs: () => 0 } as never });
    await expect(boom.health()).rejects.toThrow();
  }, 120000);
});
