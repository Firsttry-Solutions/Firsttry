/**
 * signingKeysModule (R76H): read-only view of the signing key of THIS installation for an administrator, so the fingerprint can be compared with the one published on the FirstTry-controlled key page
 * (docs/trust/signing-keys) and with the fingerprint recorded in the customer's own change records.
 *
 *  ft_getSigningKeys_v1  {}  -> { state, flagEnabled, environment, activeKey { keyId, fingerprint, fingerprintDisplay, generation, algorithm, provisioning }, history[], historyReadable, statement }
 *
 * PUBLIC data only. It never creates, rotates, revokes or exports a key and returns no private material (the view is built from the key store `info()` and the public key-history record). Class ADMIN on VIEW_EVIDENCE;
 * licence lapse class FREE_FLOOR (the fingerprint of the key that signed delivered evidence must stay checkable in every licence state). It is a routine read: not audited.
 */
import type { EnterpriseCall, EnterpriseResolverModule } from '../registry';

type Json = Record<string, unknown>;
const payloadOf = (request: unknown): Json => { const p = request && typeof request === 'object' ? (request as { payload?: unknown }).payload : undefined; return p && typeof p === 'object' && !Array.isArray(p) ? (p as Json) : {}; };
export const SIGNING_KEYS_STATEMENT = 'A signature proves that the delivered files are unchanged and were issued by the holder of this key. It does not prove that every source record was collected. Compare the fingerprint with the value published by FirstTry and recorded in your own change records; a key embedded in a pack proves nothing about the issuer.';

export function createSigningKeysModule(): EnterpriseResolverModule {
  async function handler(request: unknown, call: EnterpriseCall) {
    const now = new Date(call.deps.clock.nowMs()).toISOString();
    if (Object.keys(payloadOf(request)).length > 0) return { ok: false as const, code: 'INVALID_INPUT', message: 'Unsupported request.', generatedAtUtc: now };
    if (!call.deps.signingKeys) return { ok: false as const, code: 'SIGNING_VIEW_UNAVAILABLE', message: 'The signing key information is not available in this deployment.', generatedAtUtc: now };
    let view; try { view = await call.deps.signingKeys(); } catch { return { ok: false as const, code: 'SIGNING_VIEW_UNAVAILABLE', message: 'The signing key information could not be read. Try again shortly.', retryable: true, generatedAtUtc: now }; }
    return { ok: true as const, data: { ...view, statement: SIGNING_KEYS_STATEMENT }, generatedAtUtc: now };
  }
  return { name: 'signing-keys', resolvers: { ft_getSigningKeys_v1: handler }, classification: { ft_getSigningKeys_v1: { class: 'ADMIN' as const, capability: 'VIEW_EVIDENCE' as const } } };
}
export const signingKeysModule: EnterpriseResolverModule = createSigningKeysModule();
