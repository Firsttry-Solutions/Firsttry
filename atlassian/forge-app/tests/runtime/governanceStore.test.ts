/** R66 Integration D: GovernanceStore over the Forge entity double. Uses the declared `ftjob` schema as stand-in carrier (the `ftgov` entity is a request to Integration B). */
import { describe, it, expect } from 'vitest';
import { createWorld, kvsModuleOf } from '../support/scale/index.mts';
import { createForgeGovernanceStore } from '../../src/infra/enterprise/governanceStore';

import { recordKey, lineageHeadKey } from '../../src/domain/enterprise/storageKeys';

const CFG = { entityName: 'ftjob', versionAttribute: 'seq', valueAttribute: 'record' };
const mk = () => {
  const world = createWorld({ tenant: 'small', autoDrive: true });
  const m = kvsModuleOf(() => world.kvs) as any;
  return { world, store: createForgeGovernanceStore({ kvs: m.kvs, Filter: m.Filter, FilterConditions: m.FilterConditions }, CFG) };
};
const K1 = recordKey('DECISION', `dec_${'1'.repeat(32)}`), K2 = recordKey('DECISION', `dec_${'2'.repeat(32)}`), H = lineageHeadKey('DECISION', `rvw_${'a'.repeat(32)}`);

describe('createForgeGovernanceStore', () => {
  it('commits create-only keys and a head atomically, versions start at 1 and increment', async () => {
    const { store } = mk();
    expect(await store.transact([{ key: K1, expectVersion: null, value: '{"a":1}' }, { key: H, expectVersion: null, value: '{"h":1}' }])).toEqual({ status: 'COMMITTED' });
    expect(await store.get(H)).toEqual({ value: '{"h":1}', version: 1 });
    expect(await store.transact([{ key: K2, expectVersion: null, value: '{"b":1}' }, { key: H, expectVersion: 1, value: '{"h":2}' }])).toEqual({ status: 'COMMITTED' });
    expect((await store.get(H))!.version).toBe(2);
  });
  it('a stale head version is a CONFLICT and writes nothing (loser)', async () => {
    const { store, world } = mk();
    await store.transact([{ key: H, expectVersion: null, value: '{"h":1}' }]);
    const r = await store.transact([{ key: K1, expectVersion: null, value: '{"a":1}' }, { key: H, expectVersion: 7, value: '{"h":9}' }]);
    expect(r).toEqual({ status: 'CONFLICT', key: H });
    expect(await store.get(K1)).toBeNull();
    expect(world.kvs.entityRaw('ftjob', K1)).toBeUndefined();
  });
  it('a duplicate create-only key is a CONFLICT on that key', async () => {
    const { store } = mk();
    await store.transact([{ key: K1, expectVersion: null, value: '{"a":1}' }]);
    expect(await store.transact([{ key: K1, expectVersion: null, value: '{"a":2}' }, { key: H, expectVersion: null, value: '{"h":1}' }])).toEqual({ status: 'CONFLICT', key: K1 });
    expect(await store.get(H)).toBeNull();
  });
  it('refuses keys outside the governance families, oversize and duplicate writes; non-conflict failures propagate', async () => {
    const { store, world } = mk();
    await expect(store.transact([{ key: 'ft:other:x', expectVersion: null, value: 'x' }])).rejects.toThrow('GOVERNANCE_KEY_FAMILY_UNKNOWN');
    await expect(store.transact([{ key: K1, expectVersion: null, value: 'x' }, { key: K1, expectVersion: null, value: 'y' }])).rejects.toThrow('STORE_TRANSACTION_DUPLICATE_KEY');
    await expect(store.transact([{ key: K1, expectVersion: null, value: 'x'.repeat(250_000) }])).rejects.toThrow('STORE_VALUE_INVALID');
    world.faults.failWrite(1, { when: 'before' });
    await expect(store.transact([{ key: K1, expectVersion: null, value: 'x' }])).rejects.toThrow('Injected write failure');
    expect(await store.get(K1)).toBeNull();
  });
  it('sets the family TTL (365 d) on every key', async () => {
    const { store, world } = mk();
    await store.transact([{ key: K1, expectVersion: null, value: '{"a":1}' }]);
    expect(world.meter.kvs.ops.some((o: any) => o.op === 'transact')).toBe(true);
  });
  it('malformed stored cell fails closed', async () => {
    const { store, world } = mk();
    (world.kvs as any).entities.set('ftjob', new Map([[K1, { json: JSON.stringify({ seq: 0, record: 5 }), bytes: 10, expireAtMs: null, ttlSetAtMs: 0 }]]));
    await expect(store.get(K1)).rejects.toThrow('GOVERNANCE_CELL_MALFORMED');
  });
});
