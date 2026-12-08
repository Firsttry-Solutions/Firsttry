/** R74 finding: the remediation link ledger (family REMEDIATION_LINK, key ft:gov:v1:rdl:) is written through the GovernanceStore into the `ftgov` entity (remediationDiscovery/service.ts),
 * but GOVERNANCE_ENTITY_PREFIXES (storageKeys.ts) does not list it, so the delete-all enumeration of that prefix queries plain KVS only and never reaches the entity cell.
 * it.fails: passes while the defect exists; when the prefix is added (fix: add KEY_FAMILIES.REMEDIATION_LINK.prefix to GOVERNANCE_ENTITY_PREFIXES) it FAILS and must become a normal `it`. */
import { describe, it, expect } from 'vitest';
import { createWorld, kvsModuleOf } from '../support/scale/index.mts';
import { withEntityQuery } from '../support/runtimeA/entityQuery.mts';
import { createForgeGovernanceStore } from '../../src/infra/enterprise/governanceStore';
import { buildEnterpriseRuntime, previewEnterprise, deleteEnterpriseStep } from '../../src/infra/enterprise/deletionWiring';
import { remediationLinkKey } from '../../src/domain/enterprise/storageKeys';

const RDL = remediationLinkKey(`rvw_${'a'.repeat(32)}`);
describe('R74: remediation link cell and delete-all', () => {
  async function run() {
    const world = createWorld({ tenant: 'small', autoDrive: true });
    const m = kvsModuleOf(() => world.kvs) as any;
    const store = createForgeGovernanceStore({ kvs: m.kvs, Filter: m.Filter, FilterConditions: m.FilterConditions });
    const rt = buildEnterpriseRuntime({ kvs: withEntityQuery(world.kvs), WhereConditions: m.WhereConditions, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, Filter: m.Filter, FilterConditions: m.FilterConditions } as never);
    expect(await store.transact([{ key: RDL, expectVersion: null, value: '{"v":1}' }])).toEqual({ status: 'COMMITTED' });
    expect(world.kvs.entityRaw('ftgov', RDL)).toMatchObject({ version: 1, family: 'REMEDIATION_LINK' });
    const done = await world.runAsync(async () => {
      const pv = await previewEnterprise(rt);
      if (!pv) return null;
      let st = await deleteEnterpriseStep(rt, pv.auth, { maxKeys: 100 });
      for (let i = 0; i < 5 && !st.done; i++) st = await deleteEnterpriseStep(rt, pv.auth, { maxKeys: 100 });
      return st;
    });
    return { world, done: done.value };
  }
  it('characterisation: the cell is written to the ftgov entity (not plain KVS)', async () => {
    const { world } = await run(); expect(world.kvs.rawGet(RDL)).toBeUndefined();
  });
  it.fails('delete-all removes the remediation link entity cell', async () => {
    const { world } = await run(); expect(world.kvs.entityRaw('ftgov', RDL)).toBeUndefined();
  }, 60000);
});
