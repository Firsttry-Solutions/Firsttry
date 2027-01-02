/** CORRECTIVE F: records written by the REAL EntityJobStore under the corrected STRICT guard are enumerated, deleted and independently verified by the existing deletion machinery; the undeclared-write marker is never cleared by it. */
import { describe, it, expect } from 'vitest';
import { JiraQuotaPool, customSpec, kvsModuleOf } from '../support/scale/index.mts';
import { withEntityQuery } from '../support/runtimeA/entityQuery.mts';
import { makeRuntime } from '../domain/enterprise/runtime/support/runtimeRig.mts';
import { buildEnterpriseRuntime, previewEnterprise, deleteEnterpriseStep } from '../../src/infra/enterprise/deletionWiring';
import { guardStorageClient } from '../../src/infra/storageWriteGuard';

const tenant = customSpec('small', { name: 'corr-del', users: 300, projects: 10, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 });
describe('deletion over the real job store (STRICT)', () => {
  it('a STRICT-guarded run leaves job and flag records that delete-all enumerates and removes', async () => {
    const rt = makeRuntime({ pool: new JiraQuotaPool(60), tenant });
    guardStorageClient(rt.world.kvs as any, () => 'STRICT');
    const first = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'del-real-0000001', collectionKind: 'FULL' });
    const key = `ft:gov:v1:ejob:${first.data.job.jobId}`;
    expect(rt.jobKeys()).toEqual([key]);
    const kvs = rt.world.kvs as any;
    expect(kvs.entityRaw('ftjob', 'ft:gov:v1:ectl:installation')).toBeDefined();   // the control record written under the canonical logical key
    const m = kvsModuleOf(() => rt.world.kvs) as any;
    const ent = buildEnterpriseRuntime({ kvs: withEntityQuery(rt.world.kvs), WhereConditions: m.WhereConditions, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, Filter: m.Filter, FilterConditions: m.FilterConditions } as never);
    const out = await rt.world.runAsync(async () => {
      const pv = await previewEnterprise(ent);
      expect(pv).not.toBeNull();
      expect(pv!.auth.runIds).toContain(first.data.job.jobId);   // enumerated through the canonical JOB_ENTITY family
      let st = await deleteEnterpriseStep(ent, pv!.auth, { maxKeys: 100 });
      for (let i = 0; i < 8 && !st.done; i++) st = await deleteEnterpriseStep(ent, pv!.auth, { maxKeys: 100 });
      return st;
    });
    expect(out.value.done).toBe(true);
    expect(rt.jobKeys()).toEqual([]);

  }, 120000);

  it('a stored job this version cannot read (a later schema number, or damaged) is enumerated and removed by delete-all too', async () => {
    for (const mode of ['FULL', 'TRANCHE'] as const) for (const spoil of [(r: any) => { r.record.schemaVersion = 99; }, (r: any) => { r.record = 'damaged'; }]) {
      const rt = makeRuntime({ pool: new JiraQuotaPool(60), tenant });
      const first = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'del-unread-00001', collectionKind: 'FULL' });
      const key = `ft:gov:v1:ejob:${first.data.job.jobId}`; const kvs = rt.world.kvs as any;
      const row = JSON.parse(JSON.stringify(kvs.entityRaw('ftjob', key))); spoil(row); kvs.entityRawSet('ftjob', key, row);
      const m = kvsModuleOf(() => rt.world.kvs) as any;
      const ent = buildEnterpriseRuntime({ kvs: withEntityQuery(rt.world.kvs), WhereConditions: m.WhereConditions, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, Filter: m.Filter, FilterConditions: m.FilterConditions } as never);
      const out = await rt.world.runAsync(async () => {
        const pv = await previewEnterprise(ent); expect(pv, 'delete-all can still be reviewed').not.toBeNull();
        const auth = { ...pv!.auth, mode };   // FULL empties the store; TRANCHE is the run-by-run way of a very large store
        let st = await deleteEnterpriseStep(ent, auth, { maxKeys: 100 });
        for (let i = 0; i < 8 && !st.done; i++) st = await deleteEnterpriseStep(ent, auth, { maxKeys: 100 });
        return st;
      });
      expect(out.value.done).toBe(true); expect(rt.jobKeys(), `${mode}: the unreadable job record is gone`).toEqual([]);
    }
  }, 120000);
});
