import { describe, it, expect } from 'vitest';
import { createCounterfactualProof, verifyCounterfactualHash, checkCounterfactualHash, computeCounterfactualHash } from '../../src/phase9_5a/counterfactual_ledger';
import { LEGACY_HASH_LABEL } from '../../src/shared/canonicalV2';
import crypto from 'crypto';

const mk = () => createCounterfactualProof({ tenant_id: 't1', first_install_detected_at: '2026-01-01T00:00:00Z', first_snapshot_at: '2026-01-02T00:00:00Z', missing_permission_gaps: ['A', 'B'] } as any);
describe('counterfactual proof hash (hv:2)', () => {
  it('new proofs are hv:2, verify, and cover the nested pre_install_gap', () => {
    const p: any = mk(); expect(p.hash_version).toBe('hv:2'); expect(verifyCounterfactualHash(p)).toBe(true);
    const t = JSON.parse(JSON.stringify(p)); t.pre_install_gap.description = 'tampered'; expect(verifyCounterfactualHash(t)).toBe(false);
    const u = JSON.parse(JSON.stringify(p)); u.pre_install_gap.missing_permission_gaps = ['A']; expect(verifyCounterfactualHash(u)).toBe(false);
  });
  it('legacy proofs verify as hv:1-legacy with the label', () => {
    const p: any = JSON.parse(JSON.stringify(mk())); delete p.hash_version;
    p.canonical_hash = computeCounterfactualHash(p);
    expect(checkCounterfactualHash(p)).toMatchObject({ ok: true, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL });
  });
  it('downgrade: v2 proof with the tag removed is rejected, also with a nested edit', () => {
    const p: any = JSON.parse(JSON.stringify(mk())); delete p.hash_version; expect(verifyCounterfactualHash(p)).toBe(false);
    p.pre_install_gap.description = 'x'; expect(verifyCounterfactualHash(p)).toBe(false);
  });
});
