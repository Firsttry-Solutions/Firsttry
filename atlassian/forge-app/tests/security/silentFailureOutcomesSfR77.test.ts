// Silent-failure P1 (R77): typed outcomes for tenant-key resolution and snapshot integrity hashing (no bare null).
import { describe, it, expect, vi } from 'vitest';
import { resolveTenantKeyOutcome, resolveTenantKeyOrNull } from '../../src/security/resolveTenantKey';
import { computeSnapshotIntegrityOutcome, computeSnapshotIntegrityHash } from '../../src/shared/snapshotIntegrity';

describe('typed outcomes (SF-P1)', () => {
  it('resolveTenantKeyOutcome carries a code on failure and the key on success', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const bad = resolveTenantKeyOutcome(null);
    expect(bad.ok).toBe(false);
    expect(bad.ok === false && typeof bad.code).toBe('string');
    expect(resolveTenantKeyOrNull(null)).toBeNull();
    const good = resolveTenantKeyOutcome({ installationId: 'inst-0001' });
    expect(good.ok).toBe(true);
    expect(resolveTenantKeyOrNull({ installationId: 'inst-0001' })).toEqual(good.ok ? good.key : null);
  });
  it('computeSnapshotIntegrityOutcome carries a code when hashing throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const cyc: any = { }; cyc.self = cyc;
    const bad = computeSnapshotIntegrityOutcome({ data: cyc });
    expect(bad.ok).toBe(false);
    expect(computeSnapshotIntegrityHash({ data: cyc })).toBeNull();
    const good = computeSnapshotIntegrityOutcome({ data: { a: 1 } });
    expect(good.ok).toBe(true);
    expect(computeSnapshotIntegrityHash({ data: { a: 1 } })).toBe(good.ok ? good.hash : null);
  });
});
