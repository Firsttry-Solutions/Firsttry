/** a failed read must never regenerate the installation id (R77 SILENT class C3). Registry: docs/enterprise/SILENT_FAILURE_TRIAGE_R77.json */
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

import { getOrCreateInstallationId } from '../../src/enterprise/installation';

beforeEach(() => { store.clear(); failGet.clear(); failSet = false; failList = false; setSpy.mockClear(); vi.spyOn(console, 'error').mockImplementation(() => undefined); });
describe('installation id', () => {
  it('a failed read rejects and never writes a new id over the stored one', async () => {
    failGet.add('*');
    await expect(getOrCreateInstallationId('t1')).rejects.toThrow('KVS_DOWN');
    expect(setSpy).not.toHaveBeenCalled();
  });
  it('first call creates, later calls return the same id', async () => {
    const a = await getOrCreateInstallationId('t1'); expect(await getOrCreateInstallationId('t1')).toBe(a);
  });
});

