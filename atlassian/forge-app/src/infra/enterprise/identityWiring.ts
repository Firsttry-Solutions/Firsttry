/**
 * R76F IDENT2: composition of the identity-erasure extras (lineage transformation + binding-key destruction) from the injected secret storage and KvStore. No Forge import.
 * The installation scope digest is derived from the SAME tenant id the campaign writes use, so a link written by the campaign service verifies here and nowhere else.
 */
import { errorFields } from '../../shared/safeLog';
import { installationScopeDigest } from '../../domain/enterprise/attributionBinding';
import { signRedaction } from '../../domain/enterprise/signingPurpose';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { createAttributionWriter, createBindingKeyStore, createSlotLinkStore, type BindingKeyStore } from './attributionStore';
import { createCampaignKv } from './campaignKv';
import { createReceiptKeyStore } from './receiptSigningKey';
import type { TransformPorts } from './identityTransformationService';
import type { SecretPort } from './installSecret';
import type { RandomPort } from './sealer';

export interface IdentityExtras { readonly transform?: TransformPorts; readonly bindingKeys?: BindingKeyStore; /** installation scope digest of the bound links (R76 PRIV3: the attribution migration binds to it) */ readonly scopeDigest?: string }
function scopeDigestOutcome(installationId: string): { digest: string } | { code: string } {
  try { return { digest: installationScopeDigest(installationId) }; } catch (e) { return { code: errorFields(e).errorCode || 'SCOPE_DIGEST_FAILED' }; }
}
export type IdentityExtrasOutcome = { status: 'READY'; extras: IdentityExtras } | { status: 'NOT_CONFIGURED' } | { status: 'FAILED'; code: string };
export function identityErasureExtrasOutcome(a: { secrets: SecretPort | undefined; random: RandomPort; kv: KvStore; installationId: string | null; nowMs: () => number }): IdentityExtrasOutcome {
  if (!a.secrets || a.installationId === null) return { status: 'NOT_CONFIGURED' };
  const sc = scopeDigestOutcome(a.installationId); if ('code' in sc) return { status: 'FAILED', code: sc.code };
  return { status: 'READY', extras: identityErasureExtras(a) };
}
export type ReceiptSignerOutcome = { status: 'READY'; sign: (d: string) => ReturnType<typeof signRedaction> } | { status: 'NO_KEY' } | { status: 'FAILED'; code: string };
/** Structured form of the receipt signer: NO_KEY (nothing provisioned) is distinct from FAILED (the key store could not be read or provisioned). */
export async function receiptSignerOutcome(receiptKeys: { prepare(): Promise<unknown>; load(): Promise<{ seedHex: string; generation: number } | null | undefined> }, scope: string): Promise<ReceiptSignerOutcome> {
  try { await receiptKeys.prepare(); const m = await receiptKeys.load(); return m ? { status: 'READY', sign: (d: string) => signRedaction(d, scope, m.seedHex, m.generation) } : { status: 'NO_KEY' }; } catch (signerError) { return { status: 'FAILED', code: errorFields(signerError).errorCode || 'SIGNING_KEY_READ_FAILED' }; }
}
export function identityErasureExtras(a: { secrets: SecretPort | undefined; random: RandomPort; kv: KvStore; installationId: string | null; nowMs: () => number }): IdentityExtras {
  if (!a.secrets || a.installationId === null) return {};
  const sc = scopeDigestOutcome(a.installationId); if ('code' in sc) return {};   // identityErasureExtrasOutcome names the code
  const scope = sc.digest;
  const keys = createBindingKeyStore(a.secrets, a.random);
  const writer = createAttributionWriter(scope, createSlotLinkStore(a.kv), keys);
  const receiptKeys = createReceiptKeyStore(a.secrets, a.random);
  const signer = async () => { const o = await signerOutcome(); return o.status === 'READY' ? o.sign : null; };
  const signerOutcome = () => receiptSignerOutcome(receiptKeys, scope);
  return { bindingKeys: keys, scopeDigest: scope, transform: { kv: a.kv, ckv: createCampaignKv(a.kv), nowMs: a.nowMs, writer, signer } };
}
