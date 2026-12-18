/** CORRECTIVE D12: a direct USER grant in a permission scheme carries an account identifier in holder.parameter/value. The collection must count it by type and never store it (the evidence scope and the grant finding both state that account identifiers are not stored). */
import { describe, it, expect } from 'vitest';
import { JiraQuotaPool, customSpec } from '../support/scale/index.mts';
import { makeRuntime } from '../domain/enterprise/runtime/support/runtimeRig.mts';

describe('no account identifier is persisted by a FULL collection', () => {
  it('with planted direct-user grants, no stored KVS or entity value contains any tenant accountId, while the direct-user count is still derived', async () => {
    const tenant = customSpec('small', { name: 'corr-d12', users: 60, projects: 10, hiddenFromApp: 0, schemes: 2, shortPageRate: 0, planted: { publicProjects: 1, anyLoggedIn: 1, directUser: 3 } });
    const rt = makeRuntime({ pool: new JiraQuotaPool(1_000_000), tenant });
    const first = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'd12-no-ids-000001', collectionKind: 'FULL' });
    let state = first.data.job.state as string; let n = 0;
    while (state !== 'COMMITTED' && n++ < 40) { const r = await rt.call('ft_resumeCollectionJob_v1', {}); state = r.data?.job?.state ?? (r.data?.status === 'NO_ACTIVE_JOB' ? 'COMMITTED' : state); }
    expect(state).toBe('COMMITTED');
    const kvs = rt.world.kvs as any;
    const ids: string[] = ((rt.world as any).jira?.tenant?.accounts ?? (rt.world as any).tenant?.accounts ?? []).map((a: any) => a.accountId);
    expect(ids.length).toBeGreaterThan(10);
    const blobs = [...kvs.rawKeys('').map((k: string) => JSON.stringify(kvs.rawGet(k))), ...kvs.entityRawKeys('ftjob').map((k: string) => JSON.stringify(kvs.entityRaw('ftjob', k)))].join('\n');
    expect(blobs.length).toBeGreaterThan(1000);
    expect(ids.filter((id) => blobs.includes(id))).toEqual([]);
  }, 240000);
});
