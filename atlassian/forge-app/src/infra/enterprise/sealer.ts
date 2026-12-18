/**
 * Per-invocation keyed-hash AuthSealer (R66 runtime builder F). The sealing secret is an INJECTED provider; nothing is persisted.
 *
 * DEFAULT: an EPHEMERAL key, 32 random bytes generated at invocation start through the injected RandomPort and held only in the sealer's closure. Why this is
 * sufficient: an AuthContext is request-scoped server-side authority. It is minted by the central layer after the live administrator check, handed to handlers
 * of the SAME invocation, and verified in the same invocation. A context copied into storage, a response, a log or another invocation cannot verify (different
 * key, and the invocation id is sealed too), so it cannot be replayed or forged across invocations, and no secret has to be stored, rotated or protected.
 * LIMITS (stated, not hidden): (1) the seal proves provenance only within the invocation; it is not a bearer token and must never be persisted or sent to the
 * client; (2) code that runs inside the invocation and holds the sealer can mint a context, so the seal defends against forged OBJECTS and cross-invocation
 * reuse, not against compromised code of the app itself; (3) a context cannot be verified by a different invocation (for example a queue consumer): such
 * code must run its own authorisation (scheduled/queue invocations have no administrator authority at all).
 *
 * Forge-secret provider: a THIN adapter over an injected secret source (for example an encrypted Forge environment value). It is NOT enabled without the
 * identity approval: `selectSealingKeyProvider` returns it only when `identityPersistenceApproved` is true AND a provider exists; otherwise it is never called.
 * Errors carry fixed codes; no key, secret or secret fragment is ever placed in a message.
 */
import { createHmac } from 'crypto';
import type { AuthSealer } from '../../domain/enterprise/sharedContracts';

export const SEALING_KEY_BYTES = 32;

/** Source of random bytes (injected: the Forge shell passes `crypto.randomBytes`; tests pass a deterministic counter). */
export interface RandomPort { bytes(length: number): Uint8Array }
export interface SealingKeyProvider { readonly kind: 'EPHEMERAL_PER_INVOCATION' | 'FORGE_SECRET'; keyForInvocation(): Uint8Array }

const validKey = (k: unknown): k is Uint8Array => k instanceof Uint8Array && k.length === SEALING_KEY_BYTES && k.some((b) => b !== 0);

export function createEphemeralSealingKeyProvider(random: RandomPort): SealingKeyProvider {
  if (!random || typeof random.bytes !== 'function') throw new Error('SEALING_RANDOM_MISSING');
  return Object.freeze({
    kind: 'EPHEMERAL_PER_INVOCATION' as const,
    keyForInvocation: () => {
      const k = random.bytes(SEALING_KEY_BYTES);   // a throwing port propagates (fail closed)
      if (!validKey(k)) throw new Error('SEALING_KEY_INVALID');
      return Uint8Array.from(k);
    },
  });
}

/** Injected secret source: returns the 64-hex secret, or undefined when it is not configured. */
export interface ForgeSecretSource { read(): string | undefined }
const HEX64 = /^[0-9a-f]{64}$/;

export function createForgeSecretSealingKeyProvider(source: ForgeSecretSource): SealingKeyProvider {
  if (!source || typeof source.read !== 'function') throw new Error('SEALING_SECRET_SOURCE_MISSING');
  return Object.freeze({
    kind: 'FORGE_SECRET' as const,
    keyForInvocation: () => {
      const v = source.read();
      if (typeof v !== 'string' || !HEX64.test(v)) throw new Error('SEALING_SECRET_UNAVAILABLE');   // never echo the value
      const k = Uint8Array.from(Buffer.from(v, 'hex'));
      if (!validKey(k)) throw new Error('SEALING_SECRET_UNAVAILABLE');
      return k;
    },
  });
}

export function selectSealingKeyProvider(input: { identityPersistenceApproved: boolean; ephemeral: SealingKeyProvider; secret: SealingKeyProvider | null }): SealingKeyProvider {
  return input.identityPersistenceApproved === true && input.secret !== null ? input.secret : input.ephemeral;
}

/** The keyed hash. One key per sealer; the key is generated HERE, at invocation start, and is reachable only through the closure. */
export function createInvocationSealer(provider: SealingKeyProvider): AuthSealer {
  if (!provider || typeof provider.keyForInvocation !== 'function') throw new Error('SEALING_PROVIDER_MISSING');
  const key = provider.keyForInvocation();
  if (!validKey(key)) throw new Error('SEALING_KEY_INVALID');
  return Object.freeze({ seal: (message: string): string => createHmac('sha256', key).update(String(message), 'utf8').digest('hex') });
}
