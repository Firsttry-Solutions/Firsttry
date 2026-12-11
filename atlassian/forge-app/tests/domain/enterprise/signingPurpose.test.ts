import { describe, it, expect } from 'vitest';
import { SIGNING_PURPOSES, signWithPurpose, verifyWithPurpose, signPackCoverage, verifyPackCoverage, signRedaction, verifyRedaction, purposeMessage } from '../../../src/domain/enterprise/signingPurpose';
import { signReceiptHash, verifyReceiptSignature, signingKeyInfo } from '../../../src/domain/enterprise/receiptSignature';

const SEED = 'ab'.repeat(32); const SEED2 = 'cd'.repeat(32);
const D = (c: string) => c.repeat(64);
const inp = { formatVersion: 6, scopeDigest: D('1'), contentDigest: D('2') };

describe('purpose-separated signing', () => {
  it('round-trips for every purpose and carries key id, alg and purpose', () => {
    for (const p of SIGNING_PURPOSES) {
      const s = signWithPurpose(p, inp, SEED, 1);
      expect(s).toMatchObject({ alg: 'Ed25519', purpose: p, keyId: signingKeyInfo(SEED, 1).keyId });
      expect(verifyWithPurpose(p, inp, s)).toMatchObject({ ok: true, provenance: 'UNVERIFIED_KEY_PROVENANCE' });
    }
  });
  it('cross-purpose reuse fails for all 6 ordered pairs, also when the label field is rewritten', () => {
    for (const a of SIGNING_PURPOSES) for (const b of SIGNING_PURPOSES) {
      if (a === b) continue;
      const s = signWithPurpose(a, inp, SEED, 1);
      expect(verifyWithPurpose(b, inp, s)).toEqual({ ok: false, code: 'SIGNATURE_PURPOSE_MISMATCH' });
      expect(verifyWithPurpose(b, inp, { ...s, purpose: b })).toEqual({ ok: false, code: 'SIGNATURE_INVALID' });
    }
  });
  it('binds scope, content, format version and key id', () => {
    const s = signPackCoverage(D('2'), D('1'), SEED, 1);
    expect(verifyPackCoverage(D('2'), D('1'), s).ok).toBe(true);
    expect(verifyPackCoverage(D('3'), D('1'), s)).toMatchObject({ ok: false, code: 'SIGNATURE_INVALID' });
    expect(verifyPackCoverage(D('2'), D('9'), s)).toMatchObject({ ok: false, code: 'SIGNATURE_INVALID' });   // another installation scope
    expect(verifyPackCoverage(D('2'), D('1'), s, { formatVersion: 7 })).toMatchObject({ ok: false, code: 'SIGNATURE_INVALID' });
    const other = signingKeyInfo(SEED2, 1);
    expect(verifyPackCoverage(D('2'), D('1'), { ...s, keyId: other.keyId })).toMatchObject({ ok: false });
    expect(verifyPackCoverage(D('2'), D('1'), { ...s, publicKey: other.publicKey, fingerprint: other.fingerprint, keyId: other.keyId })).toEqual({ ok: false, code: 'SIGNATURE_INVALID' });   // substituted key
  });
  it('legacy receipt signatures and purpose signatures are disjoint message spaces', () => {
    const r = signReceiptHash(D('2'), SEED, 1);
    for (const p of SIGNING_PURPOSES) expect(verifyWithPurpose(p, inp, { ...r, purpose: p }).ok).toBe(false);
    const s = signPackCoverage(D('2'), D('1'), SEED, 1);
    expect(verifyReceiptSignature(D('2'), s).ok).toBe(false);
    expect(purposeMessage('pack-coverage-v1', inp, 'rk_0000000000000000').toString().startsWith('ft.sign.v1\n')).toBe(true);
  });
  it('trusted fingerprint set: pinned => VERIFIED, unpinned key refused, short prefix refused', () => {
    const s = signRedaction(D('2'), D('1'), SEED, 1); const fp = signingKeyInfo(SEED, 1).fingerprint;
    expect(verifyRedaction(D('2'), D('1'), s, { trustedFingerprints: [signingKeyInfo(SEED2, 1).fingerprint, fp] })).toMatchObject({ ok: true, provenance: 'VERIFIED' });
    expect(verifyRedaction(D('2'), D('1'), s, { trustedFingerprints: [signingKeyInfo(SEED2, 1).fingerprint] })).toEqual({ ok: false, code: 'KEY_FINGERPRINT_NOT_TRUSTED' });
    expect(verifyRedaction(D('2'), D('1'), s, { trustedFingerprints: [fp.slice(0, 16)] })).toEqual({ ok: false, code: 'KEY_FINGERPRINT_NOT_TRUSTED' });
    expect(verifyRedaction(D('2'), D('1'), s, { trustedFingerprints: [fp.slice(0, 32).replace(/(.{8})/g, '$1 ').toUpperCase()] }).ok).toBe(true);
  });
  it('malformed input and no key material in output', () => {
    expect(() => signWithPurpose('other' as never, inp, SEED, 1)).toThrow('SIGN_INPUT_INVALID');
    expect(() => signWithPurpose('pack-coverage-v1', { ...inp, scopeDigest: 'x' }, SEED, 1)).toThrow('SIGN_INPUT_INVALID');
    expect(verifyWithPurpose('pack-coverage-v1', inp, null)).toEqual({ ok: false, code: 'SIGNATURE_MALFORMED' });
    expect(JSON.stringify(signPackCoverage(D('2'), D('1'), SEED, 1)).includes(SEED)).toBe(false);
  });
});
