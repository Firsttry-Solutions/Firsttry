/**
 * R76G: integrity and authenticity of a DELEGATED scoped extract (same standard as the owner pack, over the FINAL filtered content). Pure: no I/O, no clock.
 * The signature file `coverage-signature.json` (schema ft.scoped-extract-signature/1) binds: the installation digest, the scope digest (the declared scope of the grant) and the digest of EVERY other file of the
 * extract (path, bytes, sha256). Removing, adding, editing or reordering-with-edits any file, swapping the manifest, or re-signing with another key is detected. Signature statuses: SIGNED, or UNSIGNED with a reason
 * (never silent). Source completeness is never claimed: the extract contains only the in-scope records and says so.
 */
import { createHash } from 'node:crypto';
import { contentHashOf } from '../canonical';
import { signScopedExtract, verifyScopedExtractSignature } from '../signingPurpose';
import type { SigningEnvironment } from '../signingEnvironment';

export const SCOPED_SIGNATURE_PATH = 'coverage-signature.json';
export const SCOPED_SIGNATURE_SCHEMA = 'ft.scoped-extract-signature/1' as const;
const HEX64 = /^[0-9a-f]{64}$/;
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
/** `environment` (R76H) is part of the signed digest when present: relabelling a staging extract as production (or the reverse) breaks the signature. */
export const scopedFilesDigestOf = (installationDigest: string, files: Readonly<Record<string, Buffer>>, environment?: SigningEnvironment): string =>
  contentHashOf({ kind: 'ft.scoped-extract-files/1', installationDigest, ...(environment ? { environment } : {}), files: Object.keys(files).filter((p) => p !== SCOPED_SIGNATURE_PATH).sort().map((path) => ({ path, bytes: files[path].length, sha256: sha(files[path]) })) });

export interface ScopedSigner { readonly installationDigest: string; readonly material: { seedHex: string; generation: number } | null; readonly unsignedReason: string; readonly environment?: SigningEnvironment }
/** Returns the files plus the signature file. The signature is deterministic (Ed25519), so the same content always yields the same bytes (the paged export compares a plan hash). */
export function signScopedFiles(files: Readonly<Record<string, Buffer>>, scopeDigest: string, s: ScopedSigner): Readonly<Record<string, Buffer>> {
  const filesDigest = scopedFilesDigestOf(s.installationDigest, files, s.environment);
  const body = s.material
    ? { schema: SCOPED_SIGNATURE_SCHEMA, status: 'SIGNED' as const, purpose: 'scoped-extract-v1' as const, formatVersion: 1, installationDigest: s.installationDigest, ...(s.environment ? { environment: s.environment } : {}), scopeDigest, filesDigest, signature: signScopedExtract(filesDigest, scopeDigest, s.material.seedHex, s.material.generation) }
    : { schema: SCOPED_SIGNATURE_SCHEMA, status: 'UNSIGNED' as const, reason: s.unsignedReason, formatVersion: 1, installationDigest: s.installationDigest, ...(s.environment ? { environment: s.environment } : {}), scopeDigest, filesDigest };
  return Object.freeze({ ...files, [SCOPED_SIGNATURE_PATH]: Buffer.from(JSON.stringify(body, null, 2) + '\n', 'utf8') });
}

export interface ScopedVerifyOptions { trustedFingerprints?: readonly string[]; requireSigned?: boolean; expectInstallation?: string }
export interface ScopedVerifyResult { ok: boolean; failures: string[]; authenticity: 'VERIFIED' | 'UNVERIFIED_KEY_PROVENANCE' | 'NOT_SIGNED' | 'FAILED'; fingerprint: string | null }
export function verifyScopedExtract(files: Readonly<Record<string, Buffer>>, o: ScopedVerifyOptions = {}): ScopedVerifyResult {
  const failures: string[] = []; let authenticity: ScopedVerifyResult['authenticity'] = 'FAILED'; let fingerprint: string | null = null;
  const parse = (p: string): any => { try { return JSON.parse(files[p].toString('utf8')); } catch { return null; } };
  const sf = files[SCOPED_SIGNATURE_PATH] ? parse(SCOPED_SIGNATURE_PATH) : null; const cm = files['coverage-manifest.json'] ? parse('coverage-manifest.json') : null; const main = files['scoped-extract.json'] ? parse('scoped-extract.json') : null;
  if (!sf || sf.schema !== SCOPED_SIGNATURE_SCHEMA) return { ok: false, failures: ['SIGNATURE_FILE_MISSING_OR_INVALID'], authenticity, fingerprint };
  if (!cm || !main) failures.push('EXTRACT_FILES_MISSING');
  if (typeof sf.installationDigest !== 'string' || !HEX64.test(sf.installationDigest) || typeof sf.scopeDigest !== 'string' || !HEX64.test(sf.scopeDigest)) failures.push('SIGNATURE_FILE_INVALID');
  else {
    if (scopedFilesDigestOf(sf.installationDigest, files, sf.environment === 'staging' || sf.environment === 'production' ? sf.environment : undefined) !== sf.filesDigest) failures.push('FILES_DIFFER_FROM_SIGNED_SET');
    if (cm && cm.scopeDigest !== sf.scopeDigest) failures.push('SCOPE_DIGEST_MISMATCH');
    if (cm && main && (main.manifestDigest !== cm.manifestDigest || main.scopeDigest !== cm.scopeDigest)) failures.push('MANIFEST_MISMATCH');
    if (o.expectInstallation && sf.installationDigest !== o.expectInstallation) failures.push('WRONG_INSTALLATION');
  }
  if (sf.status === 'UNSIGNED') { authenticity = 'NOT_SIGNED'; if (o.requireSigned) failures.push('SIGNED_REQUIRED_BUT_UNSIGNED'); }
  else if (sf.status === 'SIGNED' && HEX64.test(String(sf.filesDigest))) {
    const v = verifyScopedExtractSignature(sf.filesDigest, sf.scopeDigest, sf.signature, { ...(o.trustedFingerprints && o.trustedFingerprints.length > 0 ? { trustedFingerprints: o.trustedFingerprints } : {}) });
    if (v.ok) { authenticity = v.provenance; fingerprint = v.fingerprint; } else { authenticity = 'FAILED'; failures.push(`AUTH_${(v as { code: string }).code}`); }
  } else failures.push('SIGNATURE_FILE_INVALID');
  return { ok: failures.length === 0, failures, authenticity, fingerprint };
}
