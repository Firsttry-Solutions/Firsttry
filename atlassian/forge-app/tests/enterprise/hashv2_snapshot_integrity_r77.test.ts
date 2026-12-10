import { describe, it, expect } from 'vitest';
import { createHash } from 'crypto';
import { computeSnapshotIntegrityHash, verifySnapshotIntegrity } from '../../src/shared/snapshotIntegrity';
import { legacyCanonicalJsonV1, LEGACY_HASH_LABEL } from '../../src/shared/canonicalV2';

const snap = (n: number) => ({ snapshotId: 's', createdAtUtc: '2026-01-01T00:00:00Z', schemaVersion: 'L0', data: { permissionSchemes: [{ name: 'x', grants: n }] } });
describe('snapshot integrity hash (hv:2)', () => {
  it('altering a nested data field changes the hash and fails verification (v1 left it unchanged)', () => {
    const h = computeSnapshotIntegrityHash(snap(1))!;
    expect(computeSnapshotIntegrityHash(snap(999))).not.toBe(h);
    expect(verifySnapshotIntegrity(snap(1), { value: h, hashVersion: 'hv:2' })).toMatchObject({ ok: true, version: 'hv:2' });
    expect(verifySnapshotIntegrity(snap(999), { value: h, hashVersion: 'hv:2' }).ok).toBe(false);
  });
  it('legacy values (no tag) still verify as hv:1-legacy with the weaker-guarantee label, and cannot detect nested changes', () => {
    const v1 = createHash('sha256').update(legacyCanonicalJsonV1(snap(1)), 'utf8').digest('hex');
    expect(verifySnapshotIntegrity(snap(1), { value: v1 })).toMatchObject({ ok: true, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL });
    expect(verifySnapshotIntegrity(snap(999), { value: v1 }).ok).toBe(true);   // documented weakness of the legacy value
  });
  it('downgrade: a v2 value presented without its tag is rejected for the same snapshot', () => {
    const h = computeSnapshotIntegrityHash(snap(1))!;
    expect(verifySnapshotIntegrity(snap(1), { value: h }).ok).toBe(false);
  });
  it('upgrade forgery: a legacy value with an hv:2 tag is rejected', () => {
    const v1 = createHash('sha256').update(legacyCanonicalJsonV1(snap(1)), 'utf8').digest('hex');
    expect(verifySnapshotIntegrity(snap(1), { value: v1, hashVersion: 'hv:2' }).ok).toBe(false);
  });
});
