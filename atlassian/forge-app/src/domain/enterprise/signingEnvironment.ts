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
