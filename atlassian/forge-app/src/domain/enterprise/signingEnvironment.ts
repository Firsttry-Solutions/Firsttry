/**
 * Signing environment label (R76H staging/production key separation). Pure.
 *
 * Every signed pack and every signed delegated extract DECLARES the environment of the key that signed it inside the signed bytes:
 *  - owner pack (format 6): `scope.declaration.signingEnvironment` of coverage-manifest.json (covered by scopeDigest, the manifest digest and the signature);
 *  - delegated extract: `environment` of coverage-signature.json, which is part of the signed files digest (scopedExtractSigning.ts).
 * A published trusted-key list (docs/trust/signing-keys/keys.json) labels each key with its environment. The offline verifiers refuse a pack whose declared environment is not the environment of the
 * key that verified it, and refuse a pack whose environment is not the one the verifier was told to expect (--environment). A staging key therefore never authenticates a production pack and vice versa.
 *
 * The label is chosen by the deployment (`ENTERPRISE_SIGNING_ENVIRONMENT` = staging | production). With the signing flag ON and no valid label the export is the explicit UNSIGNED format 6
 * (reason SIGNING_ENVIRONMENT_UNSET): the key is neither loaded nor created, so an unlabelled deployment can never produce a signature of unknown environment.
 */
export const SIGNING_ENVIRONMENTS = ['staging', 'production'] as const;
export type SigningEnvironment = typeof SIGNING_ENVIRONMENTS[number];
export const SIGNING_ENVIRONMENT_VAR = 'ENTERPRISE_SIGNING_ENVIRONMENT' as const;
export const parseSigningEnvironment = (v: unknown): SigningEnvironment | null => (v === 'staging' || v === 'production' ? v : null);

/**
 * R77 production-key guard (PREPARATION; no production key exists or is activated by this code). The label `production` is honoured ONLY when ALL of these hold, otherwise the effective label is null
 * (the export is the explicit UNSIGNED format 6, SIGNING_ENVIRONMENT_UNSET; no key is loaded or created):
 *   1. ENTERPRISE_PRODUCTION_SIGNING is exactly `ON` (a second, separate owner switch; default absent = OFF);
 *   2. the key is OWNER-PROVISIONED (an offline-generated seed in an encrypted variable): an app-generated key is never created for production;
 *   3. ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT (64 hex, set by a second person, dual control) equals the fingerprint derived from the provisioned seed: a swapped or mistyped seed is refused;
 *   4. that fingerprint is not a published STAGING fingerprint (a staging key can never be reused as production).
 * `staging` needs only the label. Anything else is null. Pure: the caller supplies the fingerprint derived from the provisioned seed (null when none / unreadable).
 */
export const PRODUCTION_SIGNING_ENABLE_VAR = 'ENTERPRISE_PRODUCTION_SIGNING' as const;
export const PRODUCTION_SIGNING_FINGERPRINT_VAR = 'ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT' as const;
/** Public fingerprints of every key ever published as STAGING (docs/trust/signing-keys/keys.json; a test keeps this list equal to the published staging entries). */
export const KNOWN_STAGING_FINGERPRINTS: readonly string[] = Object.freeze(['c49a184ac62101087ceb5ba9dea5aaea4032e99bca81094590637d5a2cc43da5']);
export type EnvironmentRefusal = 'PRODUCTION_SIGNING_NOT_ENABLED' | 'PRODUCTION_KEY_NOT_OWNER_PROVISIONED' | 'PRODUCTION_FINGERPRINT_NOT_APPROVED' | 'PRODUCTION_FINGERPRINT_MISMATCH' | 'STAGING_KEY_REUSED_AS_PRODUCTION';
export function resolveSigningEnvironment(env: Readonly<Record<string, string | undefined>> | undefined, provisionedFingerprint: string | null): { environment: SigningEnvironment | null; refusal: EnvironmentRefusal | null } {
  const label = parseSigningEnvironment(env?.[SIGNING_ENVIRONMENT_VAR]);
  if (label !== 'production') return { environment: label, refusal: null };
  if (env?.[PRODUCTION_SIGNING_ENABLE_VAR] !== 'ON') return { environment: null, refusal: 'PRODUCTION_SIGNING_NOT_ENABLED' };
  if (provisionedFingerprint === null) return { environment: null, refusal: 'PRODUCTION_KEY_NOT_OWNER_PROVISIONED' };
  const approved = env?.[PRODUCTION_SIGNING_FINGERPRINT_VAR];
  if (typeof approved !== 'string' || !/^[0-9a-f]{64}$/.test(approved)) return { environment: null, refusal: 'PRODUCTION_FINGERPRINT_NOT_APPROVED' };
  if (KNOWN_STAGING_FINGERPRINTS.includes(provisionedFingerprint) || KNOWN_STAGING_FINGERPRINTS.includes(approved)) return { environment: null, refusal: 'STAGING_KEY_REUSED_AS_PRODUCTION' };
  if (approved !== provisionedFingerprint) return { environment: null, refusal: 'PRODUCTION_FINGERPRINT_MISMATCH' };
  return { environment: 'production', refusal: null };
}
