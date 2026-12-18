/**
 * Purpose-separated signing (R76 C2.3 / C6.4). One key provider (receiptSigningKey, Ed25519), several purposes; a signature made for one purpose can NEVER verify for another.
 *
 * Signed bytes: 'ft.sign.v1\n' || canonicalJson({ purpose, formatVersion, scopeDigest, contentDigest, keyId })
 *   purpose        'receipt-v1' | 'pack-coverage-v1' | 'redaction-v1' (closed set; the label is inside the signed bytes)
 *   formatVersion  integer version of the signed document format
 *   scopeDigest    64-hex digest of the installation scope (and export scope) the content belongs to: a signature cannot be moved to another installation or scope
 *   contentDigest  64-hex digest of the signed document (pack coverage manifest, redaction record, receipt body hash)
 *   keyId          covered, so a signature cannot be re-labelled as made by another key id
 * The legacy deletion-receipt scheme (receiptSignature.ts, message purpose 'ft.deletion-receipt.signature.v1') keeps its own bytes; the 'ft.sign.v1\n' prefix makes the two message spaces disjoint
 * (tests prove neither verifies as the other).
 *
 * NOT PROVEN: an embedded public key never establishes issuer authenticity. `provenance` is VERIFIED only when the key fingerprint is in a trusted set obtained independently of the signed
 * document; otherwise UNVERIFIED_KEY_PROVENANCE. No private key material is ever returned or logged by this module.
 */
import { createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';
import { canonicalJson } from './canonical';
import { SIGNATURE_ALG, privateKeyFromSeedHex, signingKeyInfo, fingerprintOfPublicKey, keyIdOfPublicKey } from './receiptSignature';

export const SIGNING_PURPOSES = ['receipt-v1', 'pack-coverage-v1', 'redaction-v1', 'scoped-extract-v1', 'config-snapshot-v1'] as const;
export type SigningPurpose = typeof SIGNING_PURPOSES[number];
export const SIGN_DOMAIN_PREFIX = 'ft.sign.v1\n' as const;
const HEX64 = /^[0-9a-f]{64}$/; const HEX128 = /^[0-9a-f]{128}$/; const KEY_ID = /^rk_[0-9a-f]{16}$/;
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** `generation` is OPTIONAL and is the signature-format switch: when present it is inside the signed bytes (the key generation is then authenticated); when absent the bytes are exactly those of every earlier signature (generation NOT authenticated). */
export interface PurposeSignedInput { formatVersion: number; scopeDigest: string; contentDigest: string; generation?: number }
export interface PurposeSignature { alg: typeof SIGNATURE_ALG; purpose: SigningPurpose; keyId: string; generation: number; publicKey: string; fingerprint: string; value: string }
export type KeyProvenance = 'VERIFIED' | 'UNVERIFIED_KEY_PROVENANCE';
export type PurposeVerdict =
  | { ok: true; purpose: SigningPurpose; keyId: string; fingerprint: string; provenance: KeyProvenance }
  | { ok: false; code: 'SIGNATURE_MALFORMED' | 'SIGNATURE_PURPOSE_MISMATCH' | 'SIGNATURE_KEY_ID_MISMATCH' | 'SIGNATURE_FINGERPRINT_MISMATCH' | 'SIGNATURE_INVALID' | 'KEY_FINGERPRINT_NOT_TRUSTED' };

const isPurpose = (p: unknown): p is SigningPurpose => typeof p === 'string' && (SIGNING_PURPOSES as readonly string[]).includes(p);
const inputOk = (i: PurposeSignedInput): boolean => !!i && Number.isInteger(i.formatVersion) && i.formatVersion >= 1 && HEX64.test(String(i.scopeDigest)) && HEX64.test(String(i.contentDigest)) && (i.generation === undefined || (Number.isInteger(i.generation) && i.generation >= 1));
export const purposeMessage = (purpose: SigningPurpose, i: PurposeSignedInput, keyId: string): Buffer =>
  Buffer.from(SIGN_DOMAIN_PREFIX + canonicalJson({ purpose, formatVersion: i.formatVersion, scopeDigest: i.scopeDigest, contentDigest: i.contentDigest, keyId, ...(i.generation === undefined ? {} : { generation: i.generation }) }), 'utf8');

export function signWithPurpose(purpose: SigningPurpose, input: PurposeSignedInput, seedHex: string, generation: number): PurposeSignature {
  if (!isPurpose(purpose) || !inputOk(input) || !Number.isInteger(generation) || generation < 1) throw new Error('SIGN_INPUT_INVALID');
  const info = signingKeyInfo(seedHex, generation);
  return { alg: SIGNATURE_ALG, purpose, keyId: info.keyId, generation, publicKey: info.publicKey, fingerprint: info.fingerprint, value: edSign(null, purposeMessage(purpose, input, info.keyId), privateKeyFromSeedHex(seedHex)).toString('hex') };
}

const normFp = (s: string): string => s.replace(/\s+/g, '').toLowerCase();
/** A trusted fingerprint matches by full value or by a prefix of at least 32 hex characters (the displayed form). */
export const fingerprintTrusted = (fp: string, trusted: readonly string[]): boolean => trusted.some((t) => { const n = normFp(String(t)); return /^[0-9a-f]+$/.test(n) && n.length >= 32 && fp.startsWith(n); });

export function verifyWithPurpose(expected: SigningPurpose, input: PurposeSignedInput, sig: unknown, opts: { trustedFingerprints?: readonly string[] } = {}): PurposeVerdict {
  const x = sig as Partial<PurposeSignature> | null;
  if (!isPurpose(expected) || !inputOk(input) || !x || typeof x !== 'object' || x.alg !== SIGNATURE_ALG || !isPurpose(x.purpose) || typeof x.keyId !== 'string' || !KEY_ID.test(x.keyId) || !Number.isInteger(x.generation) || (x.generation as number) < 1
    || typeof x.publicKey !== 'string' || !HEX64.test(x.publicKey) || typeof x.fingerprint !== 'string' || !HEX64.test(x.fingerprint) || typeof x.value !== 'string' || !HEX128.test(x.value)) return { ok: false, code: 'SIGNATURE_MALFORMED' };
  if (x.purpose !== expected) return { ok: false, code: 'SIGNATURE_PURPOSE_MISMATCH' };
  if (keyIdOfPublicKey(x.publicKey) !== x.keyId) return { ok: false, code: 'SIGNATURE_KEY_ID_MISMATCH' };
  if (fingerprintOfPublicKey(x.publicKey) !== x.fingerprint) return { ok: false, code: 'SIGNATURE_FINGERPRINT_MISMATCH' };
  let good = false;
  try { good = edVerify(null, purposeMessage(expected, input, x.keyId), createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(x.publicKey, 'hex')]), format: 'der', type: 'spki' }), Buffer.from(x.value, 'hex')); } catch { good = false; }
  if (!good) return { ok: false, code: 'SIGNATURE_INVALID' };
  const trusted = opts.trustedFingerprints;
  if (trusted !== undefined && trusted.length > 0) return fingerprintTrusted(x.fingerprint, trusted) ? { ok: true, purpose: expected, keyId: x.keyId, fingerprint: x.fingerprint, provenance: 'VERIFIED' } : { ok: false, code: 'KEY_FINGERPRINT_NOT_TRUSTED' };
  return { ok: true, purpose: expected, keyId: x.keyId, fingerprint: x.fingerprint, provenance: 'UNVERIFIED_KEY_PROVENANCE' };
}

// ---- named entry points for the other lanes (C2.6) ---------------------------------------------------------------------------------------------------------
/** PACKINTEG: signs the coverage manifest digest of the FINAL filtered/redacted pack content. `scopeDigest` binds installation + export scope. */
export const signPackCoverage = (manifestDigest: string, scopeDigest: string, seedHex: string, generation: number, formatVersion = 6): PurposeSignature =>
  signWithPurpose('pack-coverage-v1', { formatVersion, scopeDigest, contentDigest: manifestDigest }, seedHex, generation);
export const verifyPackCoverage = (manifestDigest: string, scopeDigest: string, sig: unknown, opts: { trustedFingerprints?: readonly string[]; formatVersion?: number } = {}): PurposeVerdict =>
  verifyWithPurpose('pack-coverage-v1', { formatVersion: opts.formatVersion ?? 6, scopeDigest, contentDigest: manifestDigest }, sig, opts);
/** IDENT2: system signature of a transformed (erased) record. */
export const signRedaction = (recordDigest: string, scopeDigest: string, seedHex: string, generation: number, formatVersion = 1): PurposeSignature =>
  signWithPurpose('redaction-v1', { formatVersion, scopeDigest, contentDigest: recordDigest }, seedHex, generation);
export const verifyRedaction = (recordDigest: string, scopeDigest: string, sig: unknown, opts: { trustedFingerprints?: readonly string[]; formatVersion?: number } = {}): PurposeVerdict =>
  verifyWithPurpose('redaction-v1', { formatVersion: opts.formatVersion ?? 1, scopeDigest, contentDigest: recordDigest }, sig, opts);

/** R76G: signs the FINAL filtered content of a delegated scoped extract (domain-separated from the owner pack: a scoped-extract signature never verifies as a pack-coverage signature and vice versa). */
export const signScopedExtract = (filesDigest: string, scopeDigest: string, seedHex: string, generation: number, formatVersion = 1): PurposeSignature =>
  signWithPurpose('scoped-extract-v1', { formatVersion, scopeDigest, contentDigest: filesDigest }, seedHex, generation);
export const verifyScopedExtractSignature = (filesDigest: string, scopeDigest: string, sig: unknown, opts: { trustedFingerprints?: readonly string[]; formatVersion?: number } = {}): PurposeVerdict =>
  verifyWithPurpose('scoped-extract-v1', { formatVersion: opts.formatVersion ?? 1, scopeDigest, contentDigest: filesDigest }, sig, opts);
