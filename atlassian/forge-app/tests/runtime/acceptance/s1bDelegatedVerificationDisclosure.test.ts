/**
 * S1b (delegated roles): qualification is not authorisation. A delegated reader (VIEW_AUDIT_HISTORY role holder), an auditor or an unknown reader never receives the VERIFIED outcome or the
 * evidence citation of a record resting on evidence of unknown authority; a verified administrator receives it qualified. Stored records are not rewritten.
 */
import { describe, it, expect } from 'vitest';
import { qualifyVerificationForReader } from '../../../src/resolvers/enterprise/modules/decisions';

const ref = (over: Record<string, unknown>) => ({ hashKind: 'CONTENT_HASH', evidenceSchemaVersion: 'ft.evidence@1', collectionContext: 'SCHEDULED_APP', coverage: { legacy: false }, ...over });
const rec = (evidence: unknown) => ({ recordId: 'r1', payload: { evidence } }) as any;
const dto = () => ({ verification: { recordId: 'r1', outcome: 'VERIFIED', reasonCodes: ['X'], evidenceSnapshotId: 's', evidenceContentHash: 'h', evidenceCollectedAtUtc: 't' } });

describe('delegated and auditor readers cannot obtain unknown-authority verification', () => {
  const legacy = { hashKind: 'CANONICAL_HASH', evidenceSchemaVersion: 'ecl.snapshot@2' };
  for (const reader of ['NONE', 'GRANTED_AUDITOR', 'DELEGATE_FORGED', '']) {
    it(`legacy evidence: reader ${JSON.stringify(reader)} gets no outcome and no citation`, () => {
      const d: any = dto(); qualifyVerificationForReader(d, [rec(legacy)], reader);
      expect(d.verification).toMatchObject({ outcome: 'NOT_DISCLOSED_AUTHORITY_UNKNOWN', evidenceSnapshotId: null, evidenceContentHash: null, evidenceCollectedAtUtc: null, reasonCodes: [] });
      expect(d.verificationAuthority).toBe('LEGACY_UNKNOWN');
    });
  }
  it('legacy evidence: a verified administrator receives the stored outcome, qualified with the approved notice', () => {
    const d: any = dto(); qualifyVerificationForReader(d, [rec(legacy)], 'VERIFIED_ADMIN');
    expect(d.verification.outcome).toBe('VERIFIED'); expect(d.verificationAuthority).toBe('LEGACY_UNKNOWN'); expect(d.authorityNotice).toMatch(/could not be independently established/);
  });
  it('a missing or malformed evidence reference is treated as unknown, never as established', () => {
    for (const e of [null, undefined, 'x', 7, [], {}]) { const d: any = dto(); qualifyVerificationForReader(d, [rec(e)], 'NONE'); expect(d.verification.outcome).toBe('NOT_DISCLOSED_AUTHORITY_UNKNOWN'); }
    const d: any = dto(); qualifyVerificationForReader(d, [], 'NONE'); expect(d.verification.outcome).toBe('NOT_DISCLOSED_AUTHORITY_UNKNOWN');
  });
  it('admin-run (user-principal, not attested) evidence is labelled for every reader and not hidden', () => {
    const e = ref({ collectionContext: 'ADMIN_INITIATED' });
    const d: any = dto(); qualifyVerificationForReader(d, [rec(e)], 'NONE');
    expect(d.verificationAuthority).toBe('INVOKING_USER_UNVERIFIED'); expect(d.verification.outcome).toBe('VERIFIED');   // qualified, not withheld
  });
  it('a record resting on established scheduled evidence is untouched; a non-VERIFIED outcome is untouched', () => {
    const d: any = dto(); qualifyVerificationForReader(d, [rec(ref({}))], 'NONE');
    expect(d.verification.outcome).toBe('VERIFIED'); expect(d.authorityNotice).toBeUndefined();
    const n: any = { verification: { recordId: 'r1', outcome: 'NOT_VERIFIABLE' } }; qualifyVerificationForReader(n, [rec(legacy)], 'NONE'); expect(n.verification.outcome).toBe('NOT_VERIFIABLE');
    expect(() => qualifyVerificationForReader(null, [], 'NONE')).not.toThrow();
  });
});
