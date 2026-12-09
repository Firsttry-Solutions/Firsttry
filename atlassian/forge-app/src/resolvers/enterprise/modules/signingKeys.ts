/**
 * signingKeysModule (R76H): view of the signing key of THIS installation for an administrator, so the fingerprint can be compared with the one published on the FirstTry-controlled key page
 * (docs/trust/signing-keys) and with the fingerprint recorded in the customer's own change records.
 *
 *  ft_getSigningKeys_v1  {}  -> { state, flagEnabled, environment, activeKey { keyId, fingerprint, fingerprintDisplay, generation, algorithm, provisioning }, history[], historyReadable, statement }
 *
 * PUBLIC data only. It never creates, rotates, revokes or exports a key and returns no private material (the view is built from the key store `info()` and the public key-history record). Class ADMIN on VIEW_EVIDENCE;
 * licence lapse class FREE_FLOOR (the fingerprint of the key that signed delivered evidence must stay checkable in every licence state). It is a routine read: not audited.
 */
import type { EnterpriseCall, EnterpriseResolverModule } from '../registry';
import type { SigningKeyAdminRefusal } from '../../../infra/enterprise/packCoverageWiring';

type Json = Record<string, unknown>;
const payloadOf = (request: unknown): Json => { const p = request && typeof request === 'object' ? (request as { payload?: unknown }).payload : undefined; return p && typeof p === 'object' && !Array.isArray(p) ? (p as Json) : {}; };
export const SIGNING_KEYS_STATEMENT = 'A signature proves that the delivered files are unchanged and were issued by the holder of this key. It does not prove that every source record was collected. Compare the fingerprint with the value published by FirstTry and recorded in your own change records; a key embedded in a pack proves nothing about the issuer.';

export const SIGNING_KEY_ADMIN_MESSAGES: Readonly<Record<SigningKeyAdminRefusal | 'INVALID_INPUT' | 'ADMIN_UNAVAILABLE' | 'CONFIRMATION_REQUIRED', string>> = Object.freeze({
  INVALID_INPUT: 'Unsupported request.', ADMIN_UNAVAILABLE: 'Key management is not available in this deployment. Nothing was changed.',
  CONFIRMATION_REQUIRED: 'Type the first 16 or more characters of the key fingerprint shown above to confirm. Nothing was changed.',
  SIGNING_OFF: 'Signed exports are switched off for this installation. Nothing was changed.', ENVIRONMENT_NOT_STAGING: 'Only a staging key can be managed here. A production key is changed by the app owner. Nothing was changed.',
  HISTORY_UNAVAILABLE: 'The key history is not available. Nothing was changed.', KEY_STORE_UNAVAILABLE: 'The signing key could not be read. Nothing was changed.',
  UNKNOWN_KEY: 'That key is not in the key history. Nothing was changed.', KEY_NOT_STAGING: 'Only a staging key can be revoked here. Nothing was changed.',
  ACTIVE_KEY_ROTATE_FIRST: 'This key still signs new exports. Rotate first, then revoke the retired key. Nothing was changed.',
  OWNER_PROVISIONED_KEY_NOT_ROTATABLE: 'This key was provided by the app owner. The owner rotates it by providing a new key. Nothing was changed.',
  NO_ACTIVE_KEY: 'There is no signing key to rotate yet. Nothing was changed.', FINGERPRINT_MISMATCH: 'The fingerprint you typed does not match the key. Nothing was changed.',
  ROTATION_EXHAUSTED: 'The maximum number of key generations is reached. Contact support. Nothing was changed.', CONTENTION: 'Another change was in progress. Reload and try again. Nothing was changed.', FAILED: 'The change could not be completed. Reload to see the current state.',
});
export const SIGNING_KEY_REVOCATION_REASON_MAX = 200;

export function createSigningKeysModule(): EnterpriseResolverModule {
  async function handler(request: unknown, call: EnterpriseCall) {
    const now = new Date(call.deps.clock.nowMs()).toISOString();
    if (Object.keys(payloadOf(request)).length > 0) return { ok: false as const, code: 'INVALID_INPUT', message: 'Unsupported request.', generatedAtUtc: now };
    if (!call.deps.signingKeys) return { ok: false as const, code: 'SIGNING_VIEW_UNAVAILABLE', message: 'The signing key information is not available in this deployment.', generatedAtUtc: now };
    let view; try { view = await call.deps.signingKeys(); } catch { return { ok: false as const, code: 'SIGNING_VIEW_UNAVAILABLE', message: 'The signing key information could not be read. Try again shortly.', retryable: true, generatedAtUtc: now }; }
    return { ok: true as const, data: { ...view, statement: SIGNING_KEYS_STATEMENT }, generatedAtUtc: now };
  }
  /** R77 B17 ft_manageSigningKey_v1: {action:'REVOKE', keyId, reason, strict?, confirmFingerprint} | {action:'ROTATE', confirmFingerprint}. STAGING keys only; typed fingerprint confirmation; MANDATORY audit (registry hook). */
  async function manage(request: unknown, call: EnterpriseCall) {
    const now = new Date(call.deps.clock.nowMs()).toISOString(); const p = payloadOf(request); const action = p.action;
    const refuse = (code: keyof typeof SIGNING_KEY_ADMIN_MESSAGES) => ({ ok: false as const, code, message: SIGNING_KEY_ADMIN_MESSAGES[code], generatedAtUtc: now });
    const allowed = action === 'REVOKE' ? ['action', 'keyId', 'reason', 'strict', 'confirmFingerprint'] : action === 'ROTATE' ? ['action', 'confirmFingerprint'] : null;
    if (!allowed || Object.keys(p).some((k) => !allowed.includes(k))) return refuse('INVALID_INPUT');
    if (typeof p.confirmFingerprint !== 'string' || p.confirmFingerprint.length > 80) return refuse('CONFIRMATION_REQUIRED');
    const admin = call.deps.signingKeyAdmin; if (!admin) return refuse('ADMIN_UNAVAILABLE');
    if (action === 'ROTATE') { const r = await admin.rotate({ confirmFingerprint: p.confirmFingerprint }); if (r.ok === false) return refuse(r.code); return { ok: true as const, data: { status: 'ROTATED', ...r.value }, generatedAtUtc: now }; }
    if (typeof p.keyId !== 'string' || !/^rk_[0-9a-f]{16}$/.test(p.keyId) || typeof p.reason !== 'string' || p.reason.trim().length === 0 || p.reason.length > SIGNING_KEY_REVOCATION_REASON_MAX || (p.strict !== undefined && typeof p.strict !== 'boolean')) return refuse('INVALID_INPUT');
    const r = await admin.revoke({ keyId: p.keyId, confirmFingerprint: p.confirmFingerprint, reason: p.reason.trim(), strict: p.strict === true });
    if (r.ok === false) return refuse(r.code);
    return { ok: true as const, data: r.value, generatedAtUtc: now };
  }
  return { name: 'signing-keys', resolvers: { ft_getSigningKeys_v1: handler, ft_manageSigningKey_v1: manage }, classification: { ft_getSigningKeys_v1: { class: 'ADMIN' as const, capability: 'VIEW_EVIDENCE' as const }, ft_manageSigningKey_v1: { class: 'ADMIN' as const, capability: 'EXPORT_EVIDENCE' as const, attribution: 'NONE' as const } } };
}
export const signingKeysModule: EnterpriseResolverModule = createSigningKeysModule();
