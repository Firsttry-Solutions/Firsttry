/** Test rig: in-memory KvStore (create-only, TTL ignored) and SecretPort for the attribution store; synthetic only. */
import type { KvStore } from '../../src/domain/enterprise/kvPort';
import type { SecretPort } from '../../src/infra/enterprise/installSecret';
import { createAttributionWriter, createBindingKeyStore, createSlotLinkStore } from '../../src/infra/enterprise/attributionStore';
import { installationScopeDigest } from '../../src/domain/enterprise/attributionBinding';

export function memKv(): KvStore & { m: Map<string, unknown> } {
  const m = new Map<string, unknown>();
  return {
    m,
    async get(k) { return m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : undefined; },
    async set(k, v, o) { if (o?.failIfExists && m.has(k)) throw new Error('KEY_EXISTS'); m.set(k, JSON.parse(JSON.stringify(v))); },
    async delete(k) { m.delete(k); },
    async list(prefix, cursor, limit) { const all = [...m.keys()].filter((k) => k.startsWith(prefix) && (cursor === null || k > cursor)).sort(); const keys = all.slice(0, limit); return { keys, nextCursor: all.length > limit ? keys[keys.length - 1] : null }; },
  };
}
export function memSecrets(): SecretPort & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return { m, async get(k) { return m.get(k); }, async createOnly(k, v) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k) { m.delete(k); } };
}
/** Deterministic per rig (a fresh rig starts the sequence again), so two worlds built the same way produce the same keys, nonces and commitments. */
export const seqRandomFactory = () => { let ctr = 1; return { bytes: (n: number) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (ctr * 31 + i * 7 + 1) & 255; ctr++; return b; } }; };
export function attributionRig(installationId = 'inst-test-one', kv: KvStore & { m: Map<string, unknown> } = memKv(), secrets: SecretPort & { m: Map<string, string> } = memSecrets()) {
  const links = createSlotLinkStore(kv); const keys = createBindingKeyStore(secrets, seqRandomFactory());
  const scopeDigest = installationScopeDigest(installationId);
  return { kv, secrets, links, keys, scopeDigest, writer: createAttributionWriter(scopeDigest, links, keys) };
}
