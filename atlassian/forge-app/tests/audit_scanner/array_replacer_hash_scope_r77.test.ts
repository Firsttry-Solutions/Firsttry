/**
 * R77 SILENT (read-only investigation, evidence only): `JSON.stringify(x, Object.keys(x).sort())` uses an ARRAY replacer, which is a property allow-list applied at EVERY depth.
 * Nested properties whose names are not top-level keys are omitted from the hashed text, so those fields can change without the hash changing.
 * This test documents the CURRENT behaviour of the shipped hash helpers (it asserts the weakness exists so a versioned fix must update it deliberately).
 */
import { describe, it, expect } from 'vitest';
import { computeStateHash } from '../../src/access-review/immutability';
import { computeSnapshotIntegrityHash } from '../../src/shared/snapshotIntegrity';

describe('array-replacer hashes ignore nested fields (current behaviour)', () => {
  it('access-review computeStateHash: altering a nested field does not change the hash', () => {
    const a = { id: 'r1', status: 'APPROVED', approvals: { approver: 'alice', decision: 'APPROVE' } };
    const b = { id: 'r1', status: 'APPROVED', approvals: { approver: 'mallory', decision: 'REJECT' } };
    expect(computeStateHash(a)).toBe(computeStateHash(b));
  });
  it('snapshot integrity hash: nested data fields not named like a top-level key are not covered', () => {
    const mk = (n: number) => ({ snapshotId: 's', createdAtUtc: 'z', schemaVersion: 'L0', data: { permissionSchemes: [{ name: 'x', grants: n }] } });
    expect(computeSnapshotIntegrityHash(mk(1))).toBe(computeSnapshotIntegrityHash(mk(999)));
  });
  it('control: a change to a nested field that shares a top-level key name IS covered', () => {
    const mk = (n: number) => ({ snapshotId: 's', createdAtUtc: 'z', schemaVersion: 'L0', data: { snapshotId: n } });
    expect(computeSnapshotIntegrityHash(mk(1))).not.toBe(computeSnapshotIntegrityHash(mk(2)));
  });
});
