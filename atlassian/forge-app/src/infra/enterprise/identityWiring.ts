/**
 * R76F IDENT2: composition of the identity-erasure extras (lineage transformation + binding-key destruction) from the injected secret storage and KvStore. No Forge import.
 * The installation scope digest is derived from the SAME tenant id the campaign writes use, so a link written by the campaign service verifies here and nowhere else.
 */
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
export function identityErasureExtras(a: { secrets: SecretPort | undefined; random: RandomPort; kv: KvStore; installationId: string | null; nowMs: () => number }): IdentityExtras {
  if (!a.secrets || a.installationId === null) return {};
  let scope: string; try { scope = installationScopeDigest(a.installationId); } catch { return {}; }
  const keys = createBindingKeyStore(a.secrets, a.random);
  const writer = createAttributionWriter(scope, createSlotLinkStore(a.kv), keys);
  const receiptKeys = createReceiptKeyStore(a.secrets, a.random);
  const signer = async () => { try { await receiptKeys.prepare(); const m = await receiptKeys.load(); return m ? (d: string) => signRedaction(d, scope, m.seedHex, m.generation) : null; } catch { return null; } };
  return { bindingKeys: keys, scopeDigest: scope, transform: { kv: a.kv, ckv: createCampaignKv(a.kv), nowMs: a.nowMs, writer, signer } };
}
