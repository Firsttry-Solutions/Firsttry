/**
 * @forge/kvs test module backed by the faithful fake (tests/__mocks__/kvs-fake.ts) over ONE shared Map, so a test can also write records in the
 * LEGACY shapes (what storage.set stored: plain strings under the same keys) and read them back through the new code. That legacy storage and
 * kvs address the same records is the migration's premise (docs/enterprise/KVS_MIGRATION_MAIN.md, tagged UNVERIFIED on a hosted site).
 * Usage in a test file:
 *   const h = vi.hoisted(() => ({ store: new Map<string, unknown>() }));
 *   vi.mock('@forge/kvs', async () => (await import('../support/kvs_module.mts')).makeKvsModule(h.store));
 */
import { createFakeKvs, FakeFilter, FakeFilterConditions } from '../__mocks__/kvs-fake';

export function makeKvsModule(store: Map<string, unknown>) {
  const fake = createFakeKvs(() => ({
    get: async (k: string) => store.get(k),
    set: async (k: string, v: unknown) => { store.set(k, v); },
    delete: async (k: string) => { store.delete(k); },
  }));
  const kvs = {
    ...fake.kvs,
    // writes made through the legacy path (storage.set) never went through the fake's key index: register them for query
    query: (o?: unknown) => { for (const k of store.keys()) fake.track(k); return fake.kvs.query(o); },
  };
  return {
    kvs, fake,
    Filter: FakeFilter, FilterConditions: FakeFilterConditions,
    WhereConditions: { beginsWith: (p: string) => ({ condition: 'BEGINS_WITH', values: [p] }) },
    MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME', CREATED_AT: 'CREATED_AT', UPDATED_AT: 'UPDATED_AT' },
  };
}
