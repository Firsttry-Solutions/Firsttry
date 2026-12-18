/**
 * Authenticated deletion receipts (R76 continuation A): Ed25519 signatures with Node `crypto` (an established, audited implementation; nothing is implemented here beyond key encoding).
 *
 * WHY Ed25519 and not HMAC-SHA-256: an HMAC can only be checked by a holder of the secret, which would force the app to share the key that authenticates it. An asymmetric signature lets a customer
 * or auditor verify a receipt OFFLINE with the public key embedded in it (tools/verify_deletion_receipt.mjs) without ever holding a secret. Forge cannot publish a public key anywhere without egress,
 * so the public key travels INSIDE each receipt together with a key id and a SHA-256 fingerprint; the customer compares the fingerprint out-of-band with the one the app showed (and records it).
 *
 * TRUST LIMITS (stated in every receipt and in docs/enterprise/DELETION_RECEIPT_VERIFICATION.md):
 *  - A valid signature proves: the receipt body is unchanged since it was signed, and it was signed by the holder of the private key whose fingerprint is embedded.
 *  - It does NOT prove who holds that key unless the fingerprint is compared with an independently obtained value (a key embedded in the same file as the signature authenticates nothing by itself).
 *  - It does NOT prove physical destruction of data: platform backups, replicas and retention are outside the app; the signer attests only what the app's own verification observed.
 *  - The private key lives in Forge secret storage of the installation: whoever can run the app code with that installation's identity can sign. The app vendor's code is part of the trust base.
 *  - Per-install keys are deleted by a COMPLETE deletion (after being loaded into memory); a later receipt of the same installation is signed by a different key (new fingerprint).
 *
 * Signed message: canonical JSON of { purpose, contentHash, keyId, generation, publicKey } (domain-separated: a signature of this scheme can never be a signature over anything else; the key
 * metadata is covered, so keyId/generation/publicKey cannot be swapped). `contentHash` already covers the whole receipt body.
 */
import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';
import { canonicalJson } from './canonical';

export const SIGNATURE_ALG = 'Ed25519' as const;
export const SIGNATURE_PURPOSE = 'ft.deletion-receipt.signature.v1' as const;
export const REVOCATION_SCHEMA = 'ft.receipt-key-revocations.v1' as const;
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const HEX64 = /^[0-9a-f]{64}$/; const HEX128 = /^[0-9a-f]{128}$/; const KEY_ID = /^rk_[0-9a-f]{16}$/;

export interface ReceiptSignature { alg: typeof SIGNATURE_ALG; keyId: string; generation: number; publicKey: string; fingerprint: string; value: string }
export interface SigningKeyInfo { keyId: string; generation: number; publicKey: string; fingerprint: string }

export const privateKeyFromSeedHex = (seedHex: string): KeyObject => {
  if (typeof seedHex !== 'string' || !HEX64.test(seedHex)) throw new Error('SIGNING_KEY_INVALID');
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(seedHex, 'hex')]), format: 'der', type: 'pkcs8' });
};
export const publicKeyHexOf = (priv: KeyObject): string => (createPublicKey(priv).export({ format: 'der', type: 'spki' }) as Buffer).subarray(SPKI_ED25519_PREFIX.length).toString('hex');
const publicKeyObject = (hex: string): KeyObject => createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' });
export const fingerprintOfPublicKey = (publicKeyHex: string): string => createHash('sha256').update(Buffer.from(publicKeyHex, 'hex')).digest('hex');
export const keyIdOfPublicKey = (publicKeyHex: string): string => `rk_${fingerprintOfPublicKey(publicKeyHex).slice(0, 16)}`;
/** Human-comparable form of a fingerprint: 8 groups of 8 hex characters of the first 32. */
export const displayFingerprint = (fp: string): string => (fp.slice(0, 32).match(/.{8}/g) ?? []).join(' ');
export const signingKeyInfo = (seedHex: string, generation: number): SigningKeyInfo => { const pub = publicKeyHexOf(privateKeyFromSeedHex(seedHex)); return { keyId: keyIdOfPublicKey(pub), generation, publicKey: pub, fingerprint: fingerprintOfPublicKey(pub) }; };

const message = (contentHash: string, m: { keyId: string; generation: number; publicKey: string }): Buffer => Buffer.from(canonicalJson({ purpose: SIGNATURE_PURPOSE, contentHash, keyId: m.keyId, generation: m.generation, publicKey: m.publicKey }), 'utf8');

export function signReceiptHash(contentHash: string, seedHex: string, generation: number): ReceiptSignature {
  if (!HEX64.test(contentHash) || !Number.isInteger(generation) || generation < 1) throw new Error('SIGN_INPUT_INVALID');
  const priv = privateKeyFromSeedHex(seedHex); const info = signingKeyInfo(seedHex, generation);
  return { alg: SIGNATURE_ALG, keyId: info.keyId, generation, publicKey: info.publicKey, fingerprint: info.fingerprint, value: edSign(null, message(contentHash, info), priv).toString('hex') };
}

export type SignatureVerdict = { ok: true; keyId: string; fingerprint: string } | { ok: false; code: 'SIGNATURE_MALFORMED' | 'SIGNATURE_KEY_ID_MISMATCH' | 'SIGNATURE_FINGERPRINT_MISMATCH' | 'SIGNATURE_INVALID' | 'KEY_FINGERPRINT_NOT_TRUSTED' };
/** `trustedFingerprint`: the fingerprint the verifier obtained out-of-band (hex, any case, spaces allowed). When given, a different embedded key is refused. */
export function verifyReceiptSignature(contentHash: string, s: unknown, opts: { trustedFingerprint?: string } = {}): SignatureVerdict {
  const x = s as Partial<ReceiptSignature> | null;
  if (!x || typeof x !== 'object' || x.alg !== SIGNATURE_ALG || typeof x.keyId !== 'string' || !KEY_ID.test(x.keyId) || !Number.isInteger(x.generation) || (x.generation as number) < 1
    || typeof x.publicKey !== 'string' || !HEX64.test(x.publicKey) || typeof x.fingerprint !== 'string' || !HEX64.test(x.fingerprint) || typeof x.value !== 'string' || !HEX128.test(x.value) || !HEX64.test(contentHash)) return { ok: false, code: 'SIGNATURE_MALFORMED' };
  if (keyIdOfPublicKey(x.publicKey) !== x.keyId) return { ok: false, code: 'SIGNATURE_KEY_ID_MISMATCH' };
  if (fingerprintOfPublicKey(x.publicKey) !== x.fingerprint) return { ok: false, code: 'SIGNATURE_FINGERPRINT_MISMATCH' };
  let good = false;
  try { good = edVerify(null, message(contentHash, x as { keyId: string; generation: number; publicKey: string }), publicKeyObject(x.publicKey), Buffer.from(x.value, 'hex')); } catch { good = false; }
  if (!good) return { ok: false, code: 'SIGNATURE_INVALID' };
  if (opts.trustedFingerprint !== undefined) { const t = opts.trustedFingerprint.replace(/\s+/g, '').toLowerCase(); if (!(t.length >= 16 && x.fingerprint.startsWith(t))) return { ok: false, code: 'KEY_FINGERPRINT_NOT_TRUSTED' }; }
  return { ok: true, keyId: x.keyId, fingerprint: x.fingerprint };
}

// ---- revocation ------------------------------------------------------------------------------------------------------------------------------------
export interface RevocationEntry { keyId: string; revokedAtUtc: string; reason: string }
export interface RevocationList { schema: typeof REVOCATION_SCHEMA; revoked: RevocationEntry[] }
export type RevocationVerdict = { ok: true; revoked: false } | { ok: true; revoked: true; note: 'SIGNED_BEFORE_REVOCATION' } | { ok: false; code: 'KEY_REVOKED' | 'REVOCATION_LIST_INVALID' };
/**
 * Simple rule: a receipt whose signing key is on the list FAILS when its (signer-asserted) issuedAtUtc is at or after the revocation instant. A receipt issued before the revocation passes with a
 * note, unless `strict` (every receipt of a revoked key fails; use when the key was compromised, because a holder of a stolen key can back-date `issuedAtUtc`). The signer controls issuedAtUtc:
 * back-dating is only excluded by `strict`, which is why a COMPROMISE is recorded as a strict revocation in docs/enterprise/receipt_key_revocations.json.
 */
export function checkRevocation(keyId: string, issuedAtUtc: string, list: unknown, strict = false): RevocationVerdict {
  const l = list as RevocationList | null;
  if (!l || typeof l !== 'object' || l.schema !== REVOCATION_SCHEMA || !Array.isArray(l.revoked) || !l.revoked.every((e) => e && KEY_ID.test(e.keyId) && Number.isFinite(Date.parse(e.revokedAtUtc)))) return { ok: false, code: 'REVOCATION_LIST_INVALID' };
  const hit = l.revoked.filter((e) => e.keyId === keyId); if (hit.length === 0) return { ok: true, revoked: false };
  const at = Math.min(...hit.map((e) => Date.parse(e.revokedAtUtc))); const issued = Date.parse(issuedAtUtc);
  if (strict || !Number.isFinite(issued) || issued >= at) return { ok: false, code: 'KEY_REVOKED' };
  return { ok: true, revoked: true, note: 'SIGNED_BEFORE_REVOCATION' };
}
