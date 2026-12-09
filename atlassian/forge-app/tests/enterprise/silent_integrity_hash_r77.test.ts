/** an uncomputable integrity hash is absent, never a placeholder that passes hash-present gates (R77 SILENT class C2). Registry: docs/enterprise/SILENT_FAILURE_TRIAGE_R77.json */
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

import { computeSnapshotIntegrityHash } from '../../src/shared/snapshotIntegrity';
import { canonicalHash } from '../../src/canonicalize';

beforeEach(() => { store.clear(); failGet.clear(); failSet = false; failList = false; setSpy.mockClear(); vi.spyOn(console, 'error').mockImplementation(() => undefined); });
describe('integrity hash and canonical hash', () => {
  it('returns a 64-hex hash for a normal snapshot and null (never zeros) for an uncomputable one', () => {
    expect(computeSnapshotIntegrityHash({ snapshotId: 's', createdAtUtc: 'z', schemaVersion: 'L0', data: { a: 1 } })).toMatch(/^[0-9a-f]{64}$/);
    const circular: any = {}; circular.self = circular;
    expect(computeSnapshotIntegrityHash({ snapshotId: 's', createdAtUtc: 'z', schemaVersion: 'L0', data: 1n as any })).toBeNull();
    expect(computeSnapshotIntegrityHash({ snapshotId: 's', createdAtUtc: 'z', schemaVersion: 'L0', data: circular })).toBeNull();
  });
  it('canonicalHash throws instead of returning an empty string', () => {
    const circular: any = {}; circular.self = circular;
    expect(() => canonicalHash(circular)).toThrow();
  });
});

