/**
 * HOTFIX r77-prod-3-0-0, D2 evidence: the legacy form `JSON.stringify(x, Object.keys(x).sort())` is an ARRAY replacer (a property allow-list applied at every depth), so nested
 * fields not named like a top-level key do not reach the hash. These assertions document the legacy form that production 4628a279 used for the dashboard integrity value; the
 * shipped path now uses hv:2 (see hashv2_snapshot_integrity_r77.test.ts and the resolver-level test below).
 */
import { describe, it, expect } from 'vitest';
import { legacySha256HexV1 } from '../../src/shared/canonicalV2';
import { computeSnapshotIntegrityHash } from '../../src/shared/snapshotIntegrity';

const mk = (n: number) => ({ snapshotId: 's', createdAtUtc: 'z', schemaVersion: 'L0', data: { permissionSchemes: [{ name: 'x', grants: n }] } });
describe('legacy hv:1 weakness (production 4628a279 behaviour) vs hv:2', () => {
  it('legacy: a nested change does not change the hash', () => { expect(legacySha256HexV1(mk(1))).toBe(legacySha256HexV1(mk(999))); });
  it('control: legacy covers a nested field that shares a top-level key name', () => {
    const k = (n: number) => ({ snapshotId: 's', createdAtUtc: 'z', schemaVersion: 'L0', data: { snapshotId: n } });
    expect(legacySha256HexV1(k(1))).not.toBe(legacySha256HexV1(k(2)));
  });
  it('hv:2: the same nested change changes the hash', () => { expect(computeSnapshotIntegrityHash(mk(1))).not.toBe(computeSnapshotIntegrityHash(mk(999))); });
});
