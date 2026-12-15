/**
 * Snapshot SIGNER PROVIDER (non-production wiring). Resolves the in-memory signing material for the 'config-snapshot-v1' purpose from the EXISTING per-installation key store
 * (receiptSigningKey over SecretPort; purpose separation is in the signature domain, signingPurpose.ts). Nothing is created here: provisioning/rotation stay in the key-management key
 * (ft_getSigningKeys_v1 / the key store's prepare/rotate). DEFAULT-DENY: no signer (snapshots stay UNSIGNED_COMPARISON_ONLY) unless ALL hold:
 *   1. the explicit switch FT_SNAPSHOT_SIGNING is exactly 'ON' (absent = off);
 *   2. an owner-supplied trust policy exists and its environment label is the label this signer is asked to sign for (installation/environment isolation: a staging policy never signs production);
 *   3. a key exists and is readable (an unreadable key is no key; never regenerated);
 *   4. the key's fingerprint is in the policy's trusted fingerprints, and the key id is in the history, activated for this environment, not retired and not revoked.
 * A revoked, retired, unknown or other-environment key therefore yields NO signer; the snapshot is then honestly unsigned. The seed leaves this module only as the in-memory value the collector signs with.
 */
import { signingKeyInfo } from '../../domain/enterprise/receiptSignature';
import type { SnapshotPolicy } from '../../domain/enterprise/writes/snapshotProvenance';
import type { SecretPort } from './installSecret';
import type { RandomPort } from './sealer';
import { createReceiptKeyStore, type SigningMaterial } from './receiptSigningKey';

export interface SnapshotSignerInput { readonly secrets: SecretPort; readonly random: RandomPort; readonly env: () => Readonly<Record<string, string | undefined>>; readonly policy: () => SnapshotPolicy | null }
export type SignerDenial = 'SWITCH_OFF' | 'NO_TRUST_POLICY' | 'NO_KEY' | 'KEY_UNREADABLE' | 'KEY_NOT_TRUSTED' | 'KEY_NOT_ACTIVE_FOR_ENVIRONMENT' | 'KEY_REVOKED_OR_RETIRED';
export interface SignerDecision { readonly signer: SigningMaterial | undefined; readonly denied: SignerDenial | null }

export function createSnapshotSignerProvider(i: SnapshotSignerInput): () => Promise<SignerDecision> {
  const deny = (d: SignerDenial): SignerDecision => ({ signer: undefined, denied: d });
  return async () => {
    if (i.env().FT_SNAPSHOT_SIGNING !== 'ON') return deny('SWITCH_OFF');
    const policy = i.policy();
    if (!policy || policy.trustedFingerprints.length === 0) return deny('NO_TRUST_POLICY');
    const store = createReceiptKeyStore(i.secrets, i.random);
    const m = await store.load();
    if (!m) return deny(store.readError() ? 'KEY_UNREADABLE' : 'NO_KEY');
    let info; try { info = signingKeyInfo(m.seedHex, m.generation); } catch { return deny('KEY_UNREADABLE'); }
    if (!policy.trustedFingerprints.includes(info.fingerprint)) return deny('KEY_NOT_TRUSTED');
    const h = policy.keyHistory.find((e) => e.keyId === info.keyId && e.fingerprint === info.fingerprint);
    if (!h || h.environment !== policy.environment) return deny('KEY_NOT_ACTIVE_FOR_ENVIRONMENT');
    if (h.revokedAtUtc || h.retiredAtUtc) return deny('KEY_REVOKED_OR_RETIRED');
    return { signer: m, denied: null };
  };
}
