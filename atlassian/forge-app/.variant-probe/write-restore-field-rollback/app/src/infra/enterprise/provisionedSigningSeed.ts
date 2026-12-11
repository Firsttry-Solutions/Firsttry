/**
 * Owner-provisioned signing seed (R76H staging/production key provisioning). OPTIONAL: when the deployment carries an ENCRYPTED Forge variable with the Ed25519 private-key SEED, that key signs packs and
 * extracts instead of an app-generated key. This lets the owner generate the key OFFLINE (tools/gen_signing_key.mjs), publish its fingerprint BEFORE the first signed export (docs/trust/signing-keys/keys.json),
 * and keep staging and production keys strictly separate.
 *
 *   ENTERPRISE_SIGNING_SEED_HEX      64 hex characters (the seed). Set ONLY with `forge variables set --encrypt` (never plain, never in the repository, never in a log).
 *   ENTERPRISE_SIGNING_SEED_GENERATION  optional integer 1..16 (default 1). Rotation = a new seed with a higher generation; the previous public key stays in the key history / published key list.
 *
 * Wrapper over the SecretPort of the receipt key store (receiptSigningKey.ts): the provisioned generation is returned by `get`, `createOnly` for it answers false (never overwritten), `delete` of it is a no-op
 * (an environment variable cannot be deleted from inside the app); every other key is passed through to the base store. A malformed seed or generation makes `get` return a malformed value, which the key store
 * reports as RECEIPT_KEY_UNAVAILABLE: the export is then the explicit UNSIGNED format 6, never a silent fallback to a generated key. The seed is never returned by any API of this module except through `get`
 * to the receipt key store, never logged, and never part of an error.
 */
import { SECRET_KEY_PREFIXES, SECRET_GENERATIONS } from '../../domain/enterprise/deletionCoverage';
import type { SecretPort } from './installSecret';
import { signingKeyInfo } from '../../domain/enterprise/receiptSignature';

export const SIGNING_SEED_VAR = 'ENTERPRISE_SIGNING_SEED_HEX' as const;
export const SIGNING_SEED_GENERATION_VAR = 'ENTERPRISE_SIGNING_SEED_GENERATION' as const;
export const provisionedSeedPresent = (env: Readonly<Record<string, string | undefined>> | undefined): boolean => !!env && typeof env === 'object' && typeof env[SIGNING_SEED_VAR] === 'string' && (env[SIGNING_SEED_VAR] as string).length > 0;

export function withProvisionedSigningSeed(base: SecretPort, env: Readonly<Record<string, string | undefined>> | undefined): SecretPort {
  if (!provisionedSeedPresent(env)) return base;
  const seed = (env as Record<string, string>)[SIGNING_SEED_VAR];
  const genRaw = (env as Record<string, string | undefined>)[SIGNING_SEED_GENERATION_VAR];
  const gen = genRaw === undefined || genRaw === '' ? 1 : /^\d{1,2}$/.test(genRaw) ? Number(genRaw) : 0;
  const provisionedKey = gen >= 1 && gen <= SECRET_GENERATIONS.RECEIPT_SIGNING ? `${SECRET_KEY_PREFIXES.RECEIPT_SIGNING}${gen}` : null;
  // an invalid generation pins the seed to generation 1 as a MALFORMED value: the key store refuses it (RECEIPT_KEY_UNAVAILABLE) instead of guessing
  const key = provisionedKey ?? `${SECRET_KEY_PREFIXES.RECEIPT_SIGNING}1`;
  const value = provisionedKey === null ? 'invalid-generation' : seed;
  return {
    async get(k) { return k === key ? value : base.get(k); },
    async createOnly(k, v) { return k === key ? false : base.createOnly(k, v); },
    async delete(k) { if (k !== key) await base.delete(k); },
  };
}

/** Public fingerprint of the provisioned seed (null when none, malformed or the generation is invalid). Derives only the PUBLIC fingerprint; the seed is never returned. */
export function provisionedFingerprint(env: Readonly<Record<string, string | undefined>> | undefined): string | null {
  if (!provisionedSeedPresent(env)) return null;
  const e = env as Record<string, string | undefined>; const seed = e[SIGNING_SEED_VAR] as string; const g = e[SIGNING_SEED_GENERATION_VAR];
  const gen = g === undefined || g === '' ? 1 : /^\d{1,2}$/.test(g) ? Number(g) : 0;
  if (!/^[0-9a-f]{64}$/.test(seed) || gen < 1 || gen > SECRET_GENERATIONS.RECEIPT_SIGNING) return null;
  try { return signingKeyInfo(seed, gen).fingerprint; } catch {
    // AUDIT-ALLOW: a seed whose key cannot be derived has no usable fingerprint; the receipt key store then reports RECEIPT_KEY_UNAVAILABLE and the export is the explicit UNSIGNED format 6
    return null;
  }
}
