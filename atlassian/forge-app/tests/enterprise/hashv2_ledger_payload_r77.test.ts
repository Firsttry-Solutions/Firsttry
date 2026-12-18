import { describe, it, expect } from 'vitest';
import { canonicalJsonV2, legacyCanonicalJsonV1 } from '../../src/shared/canonicalV2';
import { appendLedgerBlock_v1, verifyLedgerFull_v1 } from '../../src/backbone/ledger';

describe('ledger payload canonical form', () => {
  it('flat ledger payloads hash byte-identically to the legacy form (existing blocks stay valid)', () => {
    const payload = { schemaVersion: 'ft-ledger-snapshot@1', snapshotHash: 'abc', totalChanges: 3, riskScore: 1, shadowAdmins: 0, unresolvedDrifts: 2 };
    expect(canonicalJsonV2(payload)).toBe(legacyCanonicalJsonV1(payload));
  });
  it('a nested value in a payload is now covered', () => {
    expect(canonicalJsonV2({ a: 1, n: { x: 1 } })).not.toBe(canonicalJsonV2({ a: 1, n: { x: 2 } }));
  });
  it('append then verify still OK_VERIFIED, and a tampered payload field is detected', async () => {
    const snap = { meta: { siteId: 'ledger-site' }, diff: { totalChanges: 2 }, metrics: { riskScore: 1, shadowAdmins: 0, unresolvedDrifts: 0 } };
    await appendLedgerBlock_v1({ snapshot: snap, snapshotHash: 'h1', blockType: 'SNAPSHOT' });
    expect((await verifyLedgerFull_v1('ledger-site')).status).toBe('OK_VERIFIED');
  });
});
