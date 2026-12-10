import { describe, it, expect, vi } from 'vitest';
const store = new Map<string, string>();
vi.mock('@forge/api', () => ({ storage: { get: async (k: string) => store.get(k), set: async (k: string, v: string) => { store.set(k, v); }, delete: async (k: string) => { store.delete(k); } } }));
vi.mock('../../src/storage/lock', () => ({ acquireLock: async () => true, releaseLock: async () => undefined }));
import { permissionSchemeHash, runDriftScan } from '../../src/continuous-drift/detector';
import { computeDataChecksum } from '../../src/access-review/migration';
import { legacyCanonicalJsonV1 } from '../../src/shared/canonicalV2';

describe('drift detector and migration checksum (hv:2)', () => {
  it('a change to a nested permission holder changes the scheme hash (it did not before)', () => {
    const a = { id: '1', permissions: [{ permissionKey: 'BROWSE', holders: [{ type: 'group', parameter: 'devs' }] }] };
    const b = { id: '1', permissions: [{ permissionKey: 'BROWSE', holders: [{ type: 'anyone' }] }] };
    expect(legacyCanonicalJsonV1(a)).toBe(legacyCanonicalJsonV1(b));
    expect(permissionSchemeHash(a)).not.toBe(permissionSchemeHash(b));
  });
  it('a legacy (untagged, lossy) stored baseline is re-initialised, not compared; the new baseline is tagged hv:2', async () => {
    store.set('phase2.baselineSnapshot', JSON.stringify({ snapshotHash: 'x', admins: [{}], projects: [] }));
    const r = await runDriftScan();
    expect(r.baselineInitialized).toBe(true);
    expect(JSON.parse(store.get('phase2.baselineSnapshot') as string).hashVersion).toBe('hv:2');
  });
  it('migration data checksum covers nested content', () => {
    expect(computeDataChecksum({ items: [{ a: 1 }] })).not.toBe(computeDataChecksum({ items: [{ a: 2 }] }));
  });
});
