/** R77 mutation triage (signingPurpose): each malformed-signature condition alone, fingerprint mismatch, unverifiable key bytes and an empty trusted list. */
import { describe, it, expect } from 'vitest';
import { signWithPurpose, verifyWithPurpose } from '../../../../src/domain/enterprise/signingPurpose';
import { keyIdOfPublicKey, fingerprintOfPublicKey } from '../../../../src/domain/enterprise/receiptSignature';

const SEED = '11'.repeat(32), H = 'ab'.repeat(32), I = { formatVersion: 6, scopeDigest: H, contentDigest: 'cd'.repeat(32) };
const good = () => signWithPurpose('pack-coverage-v1', I, SEED, 1);

describe('verifyWithPurpose individual guards', () => {
  it('baseline verifies', () => { expect(verifyWithPurpose('pack-coverage-v1', I, good())).toMatchObject({ ok: true, provenance: 'UNVERIFIED_KEY_PROVENANCE' }); });
  it('an unknown expected purpose alone is MALFORMED (not a purpose mismatch)', () => { expect(verifyWithPurpose('bogus' as never, I, good())).toEqual({ ok: false, code: 'SIGNATURE_MALFORMED' }); });
  it('invalid input alone (bad scope digest / format version) is MALFORMED', () => {
    expect(verifyWithPurpose('pack-coverage-v1', { ...I, scopeDigest: 'zz' }, good())).toEqual({ ok: false, code: 'SIGNATURE_MALFORMED' });
    expect(verifyWithPurpose('pack-coverage-v1', { ...I, formatVersion: 0 }, good())).toEqual({ ok: false, code: 'SIGNATURE_MALFORMED' });
  });
  it('each field malformed on its own is MALFORMED, including a string public key / fingerprint / value that is not hex of the right length', () => {
    const g = good();
    for (const patch of [{ publicKey: 'zz' }, { publicKey: 7 }, { fingerprint: 'zz' }, { fingerprint: 5 }, { value: 'zz' }, { value: 1 }, { generation: 0 }, { generation: 1.5 }, { keyId: 'x' }, { keyId: 3 }, { alg: 'rsa' }, { purpose: 'nope' }])
      expect(verifyWithPurpose('pack-coverage-v1', I, { ...g, ...patch }), JSON.stringify(patch)).toEqual({ ok: false, code: 'SIGNATURE_MALFORMED' });
    expect(verifyWithPurpose('pack-coverage-v1', I, null)).toEqual({ ok: false, code: 'SIGNATURE_MALFORMED' });
  });
  it('a well-formed but wrong fingerprint is rejected with FINGERPRINT_MISMATCH', () => { expect(verifyWithPurpose('pack-coverage-v1', I, { ...good(), fingerprint: 'ee'.repeat(32) })).toEqual({ ok: false, code: 'SIGNATURE_FINGERPRINT_MISMATCH' }); });
  it('key bytes that cannot verify (consistent key id and fingerprint, arbitrary value) are never ok', () => {
    const pk = 'ff'.repeat(32);
    const r = verifyWithPurpose('pack-coverage-v1', I, { alg: good().alg, purpose: 'pack-coverage-v1', keyId: keyIdOfPublicKey(pk), generation: 1, publicKey: pk, fingerprint: fingerprintOfPublicKey(pk), value: '00'.repeat(64) });
    expect(r).toEqual({ ok: false, code: 'SIGNATURE_INVALID' });
  });
  it('an empty trusted list means no trust pinning (unverified provenance), a non-matching list rejects, a matching list is VERIFIED', () => {
    const g = good();
    expect(verifyWithPurpose('pack-coverage-v1', I, g, { trustedFingerprints: [] })).toMatchObject({ ok: true, provenance: 'UNVERIFIED_KEY_PROVENANCE' });
    expect(verifyWithPurpose('pack-coverage-v1', I, g, { trustedFingerprints: ['ee'.repeat(32)] })).toEqual({ ok: false, code: 'KEY_FINGERPRINT_NOT_TRUSTED' });
    expect(verifyWithPurpose('pack-coverage-v1', I, g, { trustedFingerprints: [g.fingerprint] })).toMatchObject({ ok: true, provenance: 'VERIFIED' });
  });
});
