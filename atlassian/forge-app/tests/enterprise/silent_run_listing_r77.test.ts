/** run listing must not read a storage failure or a key-build error as 'no runs' (R77 SILENT class C4). Registry: docs/enterprise/SILENT_FAILURE_TRIAGE_R77.json */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
const failGet = new Set<string>();   // keys whose read rejects ('*' = every key)
let failSet = false; let failList = false;
const setSpy = vi.fn();
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (k: string) => { if (failGet.has('*') || failGet.has(k)) throw new Error('KVS_DOWN'); return store.get(k); },
    set: async (k: string, v: unknown) => { setSpy(k, v); if (failSet) throw new Error('KVS_SET_DOWN'); store.set(k, v); },
    delete: async (k: string) => { store.delete(k); },
  },
}));
vi.mock('../../src/infra/list_by_prefix', () => ({ listByPrefix: async () => { if (failList) throw new Error('LIST_DOWN'); return []; } }));

import { SnapshotRunStorage } from '../../src/phase6/snapshot_storage';

beforeEach(() => { store.clear(); failGet.clear(); failSet = false; failList = false; setSpy.mockClear(); vi.spyOn(console, 'error').mockImplementation(() => undefined); });
describe('scheduled snapshot idempotency listing', () => {
  it('listRuns builds a valid tenant prefix (it used to throw on an empty run id and always read as no runs)', async () => {
    const rs = new SnapshotRunStorage('tenant', 'cloud');
    await expect(rs.listRuns({ snapshot_type: 'daily' } as any, 0, 100, { strict: true })).resolves.toMatchObject({ items: [] });
  });
  it('strict listRuns throws when the listing fails; non-strict keeps the legacy empty result', async () => {
    failList = true;
    const rs = new SnapshotRunStorage('tenant', 'cloud');
    await expect(rs.listRuns({ snapshot_type: 'daily' } as any, 0, 100, { strict: true })).rejects.toThrow('RUN_LIST_FAILED');
    expect((await rs.listRuns({ snapshot_type: 'daily' } as any, 0, 100)).items).toEqual([]);
  });
});

