#!/usr/bin/env node
// FirstTry scoped-extract verifier (R76H). OFFLINE: reads one ZIP, no network, no installation access, no secret.
// Verifies a delegated auditor extract (firsttry-scoped-extract/1): file integrity over EVERY file (signed files digest), manifest consistency, the signature (purpose scoped-extract-v1), key provenance
// against a trusted key list, rotation / revocation / historical standing, and the signing environment (staging keys never authenticate production extracts).
// Needs verify_evidence_pack.mjs in the SAME directory (shared hardened ZIP reader and key-list rules). Obtain both files independently of the extract they verify.
// Reports separately: FILE_INTEGRITY, AUTHENTICITY, DECLARED_COVERAGE (manifest consistency), SOURCE_COMPLETENESS (never established by a signature), ATTRIBUTION (never established), FRESHNESS.
import { readFileSync } from 'node:fs';
import { createPublicKey, verify as edVerify } from 'node:crypto';
import { readZip, parseTrustedKeyList, optionsFromKeyList, keyListChecks, canonicalJson, chash, sha256 } from './verify_evidence_pack.mjs';

const HEX64 = /^[0-9a-f]{64}$/, HEX128 = /^[0-9a-f]{128}$/;
const SIG_PATH = 'coverage-signature.json', SIG_SCHEMA = 'ft.scoped-extract-signature/1';
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const normFp = (x) => String(x).replace(/\s+/g, '').toLowerCase();
const parse = (entries, name) => { try { const v = JSON.parse(entries.get(name).toString('utf8')); return isObj(v) ? v : null; } catch { return null; } };
const filesDigestOf = (installationDigest, entries, environment) => chash({ kind: 'ft.scoped-extract-files/1', installationDigest, ...(environment ? { environment } : {}), files: [...entries.keys()].filter((p) => p !== SIG_PATH).sort().map((path) => ({ path, bytes: entries.get(path).length, sha256: sha256(entries.get(path)) })) });

export function verifyScopedExtract(buf, opts = {}) {
  const { entries, failures } = readZip(buf);
  const fail = (c, d) => failures.push(d ? `${c}: ${d}` : c);
  const sf = entries.has(SIG_PATH) ? parse(entries, SIG_PATH) : null, cm = entries.has('coverage-manifest.json') ? parse(entries, 'coverage-manifest.json') : null, main = entries.has('scoped-extract.json') ? parse(entries, 'scoped-extract.json') : null;
  let auth = { status: 'FAILED' };
  if (!sf || sf.schema !== SIG_SCHEMA) { fail('SIGNATURE_FILE_MISSING_OR_INVALID', 'coverage-signature.json is missing or not a scoped-extract signature'); return finish(); }
  if (!cm || !main || main.schema !== 'firsttry-scoped-extract/1') fail('EXTRACT_FILES_MISSING', 'scoped-extract.json or coverage-manifest.json is missing or malformed');
  const env = sf.environment === 'staging' || sf.environment === 'production' ? sf.environment : undefined;
  if (sf.environment !== undefined && env === undefined) fail('SIGNATURE_FILE_INVALID', 'environment label is not staging or production');
  if (!HEX64.test(String(sf.installationDigest)) || !HEX64.test(String(sf.scopeDigest)) || !HEX64.test(String(sf.filesDigest))) fail('SIGNATURE_FILE_INVALID', 'digests are malformed');
  else {
    if (filesDigestOf(sf.installationDigest, entries, env) !== sf.filesDigest) fail('FILES_DIFFER_FROM_SIGNED_SET', 'a file of the extract differs from the set the signer declared (edited, added, removed or relabelled)');
    if (cm && cm.scopeDigest !== sf.scopeDigest) fail('SCOPE_DIGEST_MISMATCH', 'manifest scope digest differs from the signed scope digest');
    if (cm && main && (main.manifestDigest !== cm.manifestDigest || main.scopeDigest !== cm.scopeDigest)) fail('MANIFEST_MISMATCH', 'scoped-extract.json and coverage-manifest.json disagree');
    if (opts.expectInstallation && sf.installationDigest !== opts.expectInstallation) fail('WRONG_INSTALLATION', 'the extract was issued for a different installation than expected');
  }
  const trusted = opts.trustedFingerprints || [];
  if (sf.status === 'UNSIGNED') { auth = { status: 'NOT_SIGNED', reason: String(sf.reason) }; if (opts.requireSigned) fail('AUTH_REQUIRED_BUT_UNSIGNED', 'a signature or trusted key was demanded but the extract is unsigned (' + sf.reason + ')'); }
  else if (sf.status === 'SIGNED' && isObj(sf.signature)) auth = authenticate();
  else fail('SIGNATURE_FILE_INVALID', 'status is neither SIGNED nor UNSIGNED');
  if (opts.requireSigned && trusted.length > 0 && auth.status === 'NOT_SIGNED') fail('AUTH_REQUIRED_BUT_UNSIGNED', 'trusted keys were given but the extract is unsigned');
  return finish();

  function authenticate() {
    const sig = sf.signature, bad = (st, d) => { fail('AUTH_' + st, d); return { status: st }; };
    if (sf.purpose !== 'scoped-extract-v1' || sig.purpose !== 'scoped-extract-v1' || sig.alg !== 'Ed25519' || sf.formatVersion !== 1 || !HEX64.test(String(sig.publicKey)) || !HEX128.test(String(sig.value)) || !/^rk_[0-9a-f]{16}$/.test(String(sig.keyId)) || !HEX64.test(String(sig.fingerprint))) return bad('SIGNATURE_INVALID', 'signature record is malformed or made for another purpose');
    const fp = sha256(Buffer.from(sig.publicKey, 'hex'));
    if (fp !== sig.fingerprint || sig.keyId !== 'rk_' + fp.slice(0, 16)) return bad('SIGNATURE_INVALID', 'key id or fingerprint does not derive from the embedded public key');
    let good = false;
    try { good = edVerify(null, Buffer.from('ft.sign.v1\n' + canonicalJson({ purpose: 'scoped-extract-v1', formatVersion: 1, scopeDigest: sf.scopeDigest, contentDigest: sf.filesDigest, keyId: sig.keyId }), 'utf8'), createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(sig.publicKey, 'hex')]), format: 'der', type: 'spki' }), Buffer.from(sig.value, 'hex')); } catch { good = false; }
    if (!good) return bad('SIGNATURE_INVALID', 'signature does not verify (wrong purpose, substituted key or modified content)');
    const signedAt = main && typeof main.generatedAtUtc === 'string' ? main.generatedAtUtc : null;
    const base = { keyId: sig.keyId, fingerprint: fp, signedAtUtc: signedAt, ...(env ? { environment: env } : {}) };
    if (trusted.length > 0 && !trusted.some((t) => { const n = normFp(t); return /^[0-9a-f]+$/.test(n) && n.length >= 32 && fp.startsWith(n); })) { fail('AUTH_KEY_NOT_TRUSTED', 'the signing key is not in the trusted fingerprint set'); return { status: 'KEY_NOT_TRUSTED', ...base }; }
    const entry = Array.isArray(opts.keyList) ? opts.keyList.find((e) => e.fingerprint === fp) || null : null;
    const checks = keyListChecks(entry, signedAt || '', env, opts.expectEnvironment);
    for (const [c, d] of checks) fail(c, d);
    if (checks.length > 0) return { status: checks[0][0].replace(/^AUTH_/, ''), ...base };
    let standing = 'KEY_NOT_REVOKED', revokedAtUtc = null;
    const hist = Array.isArray(opts.keyHistory) ? opts.keyHistory : null;
    if (hist) {
      const e = hist.find((h) => h && h.keyId === sig.keyId);
      if (!e) standing = 'KEY_UNKNOWN_IN_HISTORY';
      else if (e.revokedAtUtc) { const at = Date.parse(e.revokedAtUtc), t = Date.parse(signedAt); revokedAtUtc = e.revokedAtUtc; standing = e.revocationStrict || !Number.isFinite(t) || t >= at ? 'KEY_REVOKED' : 'VERIFIED_BUT_KEY_LATER_REVOKED'; }
    }
    if (standing === 'KEY_REVOKED') { fail('AUTH_KEY_REVOKED', 'the signing key was revoked at ' + revokedAtUtc + ' and the extract was generated at or after that instant (or the revocation is strict)'); return { status: 'KEY_REVOKED', ...base, revokedAtUtc }; }
    if (trusted.length === 0) return { status: 'UNVERIFIED_KEY_PROVENANCE', ...base, note: 'signature is valid for the embedded key, but that key proves nothing about the issuer until its fingerprint is compared with an independently published value' };
    return { status: standing === 'VERIFIED_BUT_KEY_LATER_REVOKED' ? 'VERIFIED_BUT_KEY_LATER_REVOKED' : 'VERIFIED', ...base, keyStanding: standing, revokedAtUtc };
  }
  function finish() {
    const authFailed = failures.some((f) => /^AUTH_/.test(f));
    const fileFailed = failures.some((f) => !/^AUTH_/.test(f) && !/^(SCOPE_DIGEST_MISMATCH|MANIFEST_MISMATCH)/.test(f));
    const covFailed = failures.some((f) => /^(SCOPE_DIGEST_MISMATCH|MANIFEST_MISMATCH|EXTRACT_FILES_MISSING)/.test(f));
    const dimensions = {
      FILE_INTEGRITY: { status: fileFailed ? 'FAILED' : 'VERIFIED' },
      AUTHENTICITY: { ...auth, ...(authFailed && !/^(KEY_|SIGNATURE_|ENVIRONMENT_)/.test(String(auth.status)) ? { status: 'FAILED' } : {}) },
      DECLARED_COVERAGE: { status: covFailed ? 'FAILED' : cm ? 'VERIFIED' : 'NOT_DECLARED', scopeDigest: cm ? cm.scopeDigest : null },
      CHAIN_INTEGRITY: { status: 'NOT_IN_SCOPED_EXTRACT', reason: 'a scoped extract carries no hash chain; use the owner evidence pack for chain verification' },
      SOURCE_COMPLETENESS: { status: 'NOT_ESTABLISHED_BY_SIGNATURE', note: 'The extract contains only the in-scope records; neither a hash nor a signature shows that every source record exists in it.' },
      ATTRIBUTION: { status: 'NOT_ESTABLISHED', note: 'Actors are never included in a scoped extract.' },
      FRESHNESS: { status: 'AGE_REPORTED', generatedAtUtc: main && main.generatedAtUtc ? main.generatedAtUtc : null },
    };
    return { ok: failures.length === 0, failures, authenticity: auth.status, fingerprint: auth.fingerprint ?? null, dimensions };
  }
}

const isMain = process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href;
if (isMain && process.env.FT_VERIFY_NO_MAIN !== '1') {
  const args = process.argv.slice(2), json = args.includes('--json');
  const VALUE = ['--trusted-key-fingerprint', '--trusted-keys', '--key-history', '--expect-installation', '--environment'], opts = { trustedFingerprints: [] };
  let path = null, usage = false, requireAuthentic = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (VALUE.includes(a)) {
      const v = args[++i]; if (v === undefined) { usage = true; break; }
      try {
        if (a === '--trusted-key-fingerprint') opts.trustedFingerprints.push(v);
        else if (a === '--trusted-keys') { const j = JSON.parse(readFileSync(v, 'utf8')); if (isObj(j) && j.schema === 'ft.signing-key-list/1') { const pk = parseTrustedKeyList(j); if (!pk.ok) throw new Error('trusted key list invalid: ' + pk.errors.join(',')); const o = optionsFromKeyList(pk); opts.trustedFingerprints.push(...o.trustedFingerprints); opts.keyList = o.keyList; opts.keyHistory = o.keyHistory; } else { const l = Array.isArray(j) ? j : j && j.fingerprints; if (!Array.isArray(l)) throw new Error('trusted keys file must be a key list, a JSON array of fingerprints or {"fingerprints":[...]}'); for (const f of l) opts.trustedFingerprints.push(typeof f === 'string' ? f : f && f.fingerprint); } }
        else if (a === '--key-history') { const j = JSON.parse(readFileSync(v, 'utf8')); opts.keyHistory = Array.isArray(j) ? j : j && j.keys; if (!Array.isArray(opts.keyHistory)) throw new Error('key history must be a JSON array or {"keys":[...]}'); }
        else if (a === '--environment') { if (v !== 'staging' && v !== 'production') throw new Error('--environment must be staging or production'); opts.expectEnvironment = v; }
        else if (a === '--expect-installation') opts.expectInstallation = v;
      } catch (e) { console.error('CANNOT_READ_OPTION: ' + a + ': ' + e.message); process.exit(2); }
    } else if (a === '--json') { /* handled above */ } else if (a === '--require-signed') opts.requireSigned = true;
    else if (a === '--require-authentic') { requireAuthentic = true; opts.requireSigned = true; }
    else if (a.startsWith('--')) { usage = true; break; }
    else if (path === null) path = a; else usage = true;
  }
  if (!path || usage) { console.error('Usage: node verify_scoped_extract.mjs [--json] [--trusted-key-fingerprint <hex>]... [--trusted-keys <key-list.json|fingerprints.json>] [--key-history <file>] [--environment staging|production] [--expect-installation <digest>] [--require-signed] [--require-authentic] <scoped-extract.zip>'); process.exit(2); }
  let buf; try { buf = readFileSync(path); } catch (e) { console.error('CANNOT_READ: ' + e.message); process.exit(2); }
  const r = verifyScopedExtract(buf, opts);
  if (requireAuthentic && r.ok && !/^VERIFIED/.test(String(r.dimensions.AUTHENTICITY.status))) { r.ok = false; r.failures.push('AUTH_NOT_VERIFIED: --require-authentic was given and AUTHENTICITY is ' + r.dimensions.AUTHENTICITY.status); }
  if (json) { console.log(JSON.stringify({ result: r.ok ? 'INTEGRITY_VERIFIED' : 'VERIFICATION_FAILED', ...r }, null, 2)); process.exit(r.ok ? 0 : 1); }
  console.log(r.ok ? 'INTEGRITY_VERIFIED' : 'VERIFICATION_FAILED');
  for (const f of r.failures) console.log(' - ' + f);
  for (const [k, v] of Object.entries(r.dimensions)) console.log(' * ' + k + ': ' + v.status + (v.reason ? ' (' + v.reason + ')' : '') + (v.environment ? ' [' + v.environment + ']' : '') + (v.fingerprint ? ' fingerprint ' + v.fingerprint : ''));
  console.log('');
  console.log(/^VERIFIED/.test(String(r.dimensions.AUTHENTICITY.status)) ? 'Authenticity: the files are unchanged since signing AND the signing key matches a fingerprint you supplied (pin it from a channel independent of the extract).' : 'Internal consistency only: the files agree with each other' + (r.dimensions.AUTHENTICITY.status === 'UNVERIFIED_KEY_PROVENANCE' ? ' and with a signature made by the key embedded in the extract, but that key was not pinned to a fingerprint you obtained independently, so who issued the extract is NOT established.' : ', but the extract is not authenticated (' + r.dimensions.AUTHENTICITY.status + ').'));
  console.log('Note: a scoped extract contains only the records inside the grant scope. This verifies integrity and, with a trusted key, authenticity; it does not prove the source was complete or any compliance status.');
  process.exit(r.ok ? 0 : 1);
}
