#!/usr/bin/env node
// FirstTry deletion-receipt OFFLINE verifier (receipt schema ft.deletion-receipt.v1). Node 18+, no dependencies, NO network, does not import this repository.
// Usage: node verify_deletion_receipt.mjs <receipt.json> [--trusted-fingerprint <hex>] [--revocations <file>] [--strict-revocation] [--require-signature] [--json]
//   Exit 0 = receipt verified (hash, schema and, when present, signature)   1 = verification failed   2 = usage / unreadable input.
// Checks: (1) schema shape, (2) contentHash = SHA-256 of the canonical JSON of the body (alteration check), (3) the Ed25519 signature over contentHash with the key EMBEDDED in the receipt, binding keyId,
// generation and public key, (4) with --trusted-fingerprint: the embedded key's fingerprint equals the value you obtained out-of-band (the app showed it before the deletion), (5) the revocation list
// (default: docs/enterprise/receipt_key_revocations.json next to this repository, if present): a receipt signed at/after the revocation instant of its key fails; --strict-revocation fails EVERY receipt of a
// listed key (use after a compromise: the signer controls issuedAtUtc, so back-dating is only excluded by strict mode).
// TRUST LIMITS: a valid signature proves the body is unchanged and was signed by the holder of the embedded key. It authenticates that key ONLY if its fingerprint matches a value you got independently. It does
// NOT prove that data was physically destroyed (platform backups, replicas and retention are outside the app), and the signer is the app running with the installation's identity. Without a signature block the
// receipt is hash-only: anyone can recompute a hash for a forged body.
import { readFileSync, existsSync } from 'node:fs';
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const canonicalJson = (v) => { const sort = (x) => Array.isArray(x) ? x.map(sort) : x && typeof x === 'object' ? Object.keys(x).sort().reduce((o, k) => { o[k] = sort(x[k]); return o; }, {}) : x; return JSON.stringify(sort(v)); };
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const HEX64 = /^[0-9a-f]{64}$/, HEX128 = /^[0-9a-f]{128}$/, KEY_ID = /^rk_[0-9a-f]{16}$/, LABEL = /^[A-Za-z0-9_:.\-#]{1,80}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const STATES = ['COMPLETE_VERIFIED_DELETION', 'IDENTIFIED_RECORD_DELETION', 'PARTIAL_DELETION', 'PENDING_VERIFICATION', 'VERIFICATION_FAILED', 'OPERATION_FAILED'];
const RESULTS = ['ALL_ENUMERATED_FAMILIES_EMPTY', 'SCOPE_VERIFIED', 'IDENTITY_ERASURE_VERIFIED', 'RECORDS_REMAIN_RERUN_REQUIRED', 'NOT_FULLY_ENUMERATED', 'ERASURE_INCOMPLETE'];
const OPERATIONS = ['COMPLETE_DELETION', 'SELECTIVE_DELETION', 'IDENTITY_ERASURE'];
const VERDICTS = ['EMPTY', 'REMAINING', 'NOT_ENUMERABLE', 'RETAINED_OUT_OF_SCOPE'];
const COVERAGE = ['ENUMERATED_COMPLETE', 'ENUMERATED_PAGE_LIMIT', 'NOT_ENUMERABLE', 'DIRECT_KEY_VERIFIED'];
const isCount = (v) => v === null || (Number.isInteger(v) && v >= 0);

export function shapeErrors(b) {
  const e = [];
  if (!b || typeof b !== 'object' || Array.isArray(b)) return ['NOT_AN_OBJECT'];
  if (b.schema !== 'ft.deletion-receipt.v1') e.push('SCHEMA');
  if (!OPERATIONS.includes(b.operation)) e.push('OPERATION'); if (!RESULTS.includes(b.result)) e.push('RESULT');
  if (typeof b.issuedAtUtc !== 'string' || !UTC.test(b.issuedAtUtc) || !Number.isFinite(Date.parse(b.issuedAtUtc))) e.push('ISSUED_AT');
  if (!b.scope || typeof b.scope !== 'object' || Array.isArray(b.scope)) e.push('SCOPE');
  if (!Array.isArray(b.families) || !b.families.every((f) => f && typeof f.family === 'string' && LABEL.test(f.family) && isCount(f.before) && isCount(f.after) && VERDICTS.includes(f.verdict) && (f.coverage === undefined || COVERAGE.includes(f.coverage)))) e.push('FAMILIES');
  if (!Array.isArray(b.limitations) || !b.limitations.every((l) => l && typeof l.code === 'string' && LABEL.test(l.code))) e.push('LIMITATIONS');
  if (!Array.isArray(b.scopeNotes) || !b.scopeNotes.every((x) => typeof x === 'string')) e.push('SCOPE_NOTES');
  if (!Array.isArray(b.statements) || b.statements.length === 0 || !b.statements.every((x) => typeof x === 'string')) e.push('STATEMENTS');
  if (b.deletionState !== undefined && !STATES.includes(b.deletionState)) e.push('DELETION_STATE');
  return e;
}

/** Pure verification of a parsed receipt. `o`: { trustedFingerprint, revocations (parsed list), strictRevocation, requireSignature }. */
export function verifyReceipt(r, o = {}) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, code: 'RECEIPT_MALFORMED' };
  const { contentHash, hashAlgorithm, signature, ...body } = r;
  if (body.schema !== 'ft.deletion-receipt.v1' || hashAlgorithm !== 'sha256-canonical-json' || typeof contentHash !== 'string' || !HEX64.test(contentHash)) return { ok: false, code: 'RECEIPT_MALFORMED' };
  let h; try { h = sha256(canonicalJson(body)); } catch { return { ok: false, code: 'RECEIPT_MALFORMED' }; }
  if (h !== contentHash) return { ok: false, code: 'RECEIPT_HASH_MISMATCH' };
  const shape = shapeErrors(body); if (shape.length) return { ok: false, code: 'RECEIPT_SCHEMA_INVALID', detail: shape };
  const base = { ok: true, integrity: 'HASH_VERIFIED', operation: body.operation, result: body.result, deletionState: body.deletionState ?? null, issuedAtUtc: body.issuedAtUtc };
  if (signature === undefined) return o.requireSignature || o.trustedFingerprint ? { ok: false, code: 'SIGNATURE_REQUIRED' } : { ...base, signature: 'ABSENT' };
  const s = signature;
  if (!s || typeof s !== 'object' || s.alg !== 'Ed25519' || !KEY_ID.test(s.keyId ?? '') || !Number.isInteger(s.generation) || s.generation < 1 || !HEX64.test(s.publicKey ?? '') || !HEX64.test(s.fingerprint ?? '') || !HEX128.test(s.value ?? '')) return { ok: false, code: 'SIGNATURE_MALFORMED' };
  const fp = createHash('sha256').update(Buffer.from(s.publicKey, 'hex')).digest('hex');
  if (`rk_${fp.slice(0, 16)}` !== s.keyId) return { ok: false, code: 'SIGNATURE_KEY_ID_MISMATCH' };
  if (fp !== s.fingerprint) return { ok: false, code: 'SIGNATURE_FINGERPRINT_MISMATCH' };
  let good = false;
  try {
    const msg = Buffer.from(canonicalJson({ purpose: 'ft.deletion-receipt.signature.v1', contentHash, keyId: s.keyId, generation: s.generation, publicKey: s.publicKey }), 'utf8');
    good = edVerify(null, msg, createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(s.publicKey, 'hex')]), format: 'der', type: 'spki' }), Buffer.from(s.value, 'hex'));
  } catch { good = false; }
  if (!good) return { ok: false, code: 'SIGNATURE_INVALID' };
  if (o.trustedFingerprint) { const t = String(o.trustedFingerprint).replace(/\s+/g, '').toLowerCase(); if (!(t.length >= 16 && /^[0-9a-f]+$/.test(t) && s.fingerprint.startsWith(t))) return { ok: false, code: 'KEY_FINGERPRINT_NOT_TRUSTED' }; }
  let revocation = 'NOT_CHECKED';
  if (o.revocations !== undefined) {
    const l = o.revocations;
    if (!l || l.schema !== 'ft.receipt-key-revocations.v1' || !Array.isArray(l.revoked) || !l.revoked.every((e) => e && KEY_ID.test(e.keyId ?? '') && Number.isFinite(Date.parse(e.revokedAtUtc)))) return { ok: false, code: 'REVOCATION_LIST_INVALID' };
    const hit = l.revoked.filter((e) => e.keyId === s.keyId);
    if (hit.length === 0) revocation = 'NOT_LISTED';
    else { const at = Math.min(...hit.map((e) => Date.parse(e.revokedAtUtc))); if (o.strictRevocation || Date.parse(body.issuedAtUtc) >= at) return { ok: false, code: 'KEY_REVOKED' }; revocation = 'SIGNED_BEFORE_REVOCATION'; }
  }
  return { ...base, signature: 'VALID', keyId: s.keyId, generation: s.generation, fingerprint: s.fingerprint, revocation };
}

const LIMITS = 'Trust limits: a valid signature proves the body is unchanged and was signed by the holder of the embedded key; it authenticates that key only if its fingerprint matches a value you obtained independently; it does not prove physical destruction of data (platform backups and retention are outside the app).';
function main(argv) {
  const args = argv.slice(2); const flag = (n) => args.includes(n); const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && ['--trusted-fingerprint', '--revocations'].includes(args[i - 1])));
  if (!file) { console.error('usage: node verify_deletion_receipt.mjs <receipt.json> [--trusted-fingerprint <hex>] [--revocations <file>] [--strict-revocation] [--require-signature] [--json]'); return 2; }
  let receipt; try { receipt = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { console.error(`cannot read receipt: ${e.message}`); return 2; }
  const here = dirname(fileURLToPath(import.meta.url)); const revFile = val('--revocations') ?? join(here, '..', 'docs', 'enterprise', 'receipt_key_revocations.json');
  let revocations; if (existsSync(revFile)) { try { revocations = JSON.parse(readFileSync(revFile, 'utf8')); } catch (e) { console.error(`cannot read revocation list: ${e.message}`); return 2; } } else if (val('--revocations')) { console.error('revocation list not found'); return 2; }
  const v = verifyReceipt(receipt, { trustedFingerprint: val('--trusted-fingerprint'), revocations, strictRevocation: flag('--strict-revocation'), requireSignature: flag('--require-signature') });
  if (flag('--json')) console.log(JSON.stringify(v)); else if (v.ok) console.log(`VERIFIED: hash ${v.integrity}; signature ${v.signature}${v.keyId ? ` (key ${v.keyId}, fingerprint ${v.fingerprint.slice(0, 32)})` : ''}; revocation ${v.revocation ?? 'NOT_CHECKED'}; operation ${v.operation}; result ${v.result}${v.deletionState ? `; state ${v.deletionState}` : ''}.\n${LIMITS}`); else console.error(`VERIFICATION FAILED: ${v.code}${v.detail ? ` (${v.detail.join(', ')})` : ''}`);
  return v.ok ? 0 : 1;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv));
