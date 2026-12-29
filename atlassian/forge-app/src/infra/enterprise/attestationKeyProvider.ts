/**
 * S1b D2 (NON-PRODUCTION, NOT CONSTRUCTED BY ANY PRODUCTION ENTRY): the attestation key provider, built on the existing installation-isolated KeyedRefProvider (same secret storage,
 * create-only writes, rotation and erasure semantics; no external egress, no new permission). Two PURPOSE-SEPARATED subkeys (HKDF purpose + installation salt), distinct from every other
 * keyed reference: `attestation-seal` MACs the seal text, `attestation-binding` yields the installation binding (a keyed digest, never the raw installation id).
 * keyId = `g<generation>.<12 hex of a keyed check>`, so a verifier can tell WHICH generation sealed a manifest and a different or replaced key never verifies it silently.
 * Verification NEVER creates a key (use `loadExisting`); a missing key means nothing is established.
 */
import type { AttestationKeyProvider } from '../../domain/enterprise/collection/attestationV2';
import type { KeyedRefProvider } from './keyedRefProvider';

export interface PreparedAttestationProvider extends AttestationKeyProvider { readonly generation: number }
/** Creating path (the writer): loads or creates the current key. Throws REF_KEY_UNAVAILABLE. */
export async function prepareAttestationProvider(ref: KeyedRefProvider): Promise<PreparedAttestationProvider> { await ref.prepare(); return build(ref); }
/** Verifying path: loads the EXISTING key only. null = there is no key (never creates one). */
export async function loadExistingAttestationProvider(ref: KeyedRefProvider): Promise<PreparedAttestationProvider | null> { return (await ref.prepareExisting()) ? build(ref) : null; }

function build(ref: KeyedRefProvider): PreparedAttestationProvider {
  const gen = ref.generation(); if (gen === null) throw new Error('REF_KEY_UNAVAILABLE');
  const seal = ref.keyed('attestation-seal'); const bind = ref.keyed('attestation-binding');
  return {
    generation: gen,
    keyId: `g${gen}.${bind.hmacSha256Hex('ft-attest-kid:v1').slice(0, 12)}`,
    mac: (text) => seal.hmacSha256Hex(text),
    installationBinding: () => bind.hmacSha256Hex('ft-attest-installation:v1'),
  };
}
