/** R76H: ft_getSigningKeys_v1 through the REAL registry (central authorisation, licence classes): read only, public data only, creates nothing, FREE_FLOOR, and the fingerprint it shows equals the fingerprint of the delivered signed archive. */
import { describe, it, expect } from 'vitest';
import { seedExportWorld, exportBytes } from '../support/runtime/signedExportRig.mts';
import { createInMemoryKeyHistoryStore } from '../../src/infra/enterprise/keyHistoryStore';
import { createReceiptKeyStore } from '../../src/infra/enterprise/receiptSigningKey';
import { LICENSE } from '../support/enterprise/runtime.mts';
import { randomBytes } from 'node:crypto';
import { signingKeyInfo } from '../../src/domain/enterprise/receiptSignature';
import type { SecretPort } from '../../src/infra/enterprise/installSecret';

process.env.FT_VERIFY_NO_MAIN = '1';
const memPort = (): { m: Map<string, unknown>; port: SecretPort } => { const m = new Map<string, unknown>(); return { m, port: { async get(k) { return m.get(k); }, async createOnly(k, v) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k) { m.delete(k); } } }; };
const rnd = { bytes: (n: number) => Uint8Array.from(randomBytes(n)) };
const SEED = '5a'.repeat(32);

describe('ft_getSigningKeys_v1', () => {
  it('flag OFF (default): SIGNING_OFF, no key, creates nothing; an administrator only; an unexpected payload field is refused', async () => {
    const w = await seedExportWorld('sk0', 'installation-sk-off'); const r = await w.a.call('ft_getSigningKeys_v1', {}, { accountId: 'SYN_admin_0001' });
    expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true, data: { state: 'SIGNING_OFF', flagEnabled: false, activeKey: null } });
    expect(await w.a.call('ft_getSigningKeys_v1', { x: 1 }, { accountId: 'SYN_admin_0001' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    w.a.transport.script = 'NOT_ADMIN'; const d = await w.a.call('ft_getSigningKeys_v1', {}, { accountId: 'SYN_viewer' }); expect(d.ok).toBe(false);
  });
  it('flag ON, before any export: NO_KEY_YET and NOTHING is created by viewing; after the first signed export the key id and fingerprint equal the delivered archive; history holds the key; no secret is returned', async () => {
    const b = memPort(); const h = createInMemoryKeyHistoryStore();
    const w = await seedExportWorld('sk1', 'installation-sk-app', { signedExport: 'ON', signing: { secrets: b.port, keyHistory: h } });
    const before = await w.a.call('ft_getSigningKeys_v1', {}, { accountId: 'SYN_admin_0001' }); expect(before.data).toMatchObject({ state: 'NO_KEY_YET', environment: 'staging', activeKey: null }); expect(b.m.size).toBe(0);
    const { zip } = await exportBytes(w); const { readZip } = await import('../../tools/verify_evidence_pack.mjs') as any; const sig = JSON.parse(readZip(zip).entries.get('coverage-signature.json').toString()).signature;
    const after = await w.a.call('ft_getSigningKeys_v1', {}, { accountId: 'SYN_admin_0001' });
    expect(after.data).toMatchObject({ state: 'READY', environment: 'staging', activeKey: { keyId: sig.keyId, fingerprint: sig.fingerprint, generation: 1, algorithm: 'Ed25519', provisioning: 'APP_GENERATED' }, historyReadable: true });
    expect(after.data.activeKey.fingerprintDisplay).toBe(sig.fingerprint.slice(0, 32).match(/.{8}/g)!.join(' '));
    expect(after.data.history).toEqual([expect.objectContaining({ keyId: sig.keyId, fingerprint: sig.fingerprint, environment: 'staging', retiredAtUtc: null, revokedAtUtc: null })]);
    const seed = [...b.m.values()][0] as string; expect(JSON.stringify(after).includes(seed)).toBe(false); expect(JSON.stringify(after)).not.toMatch(/seed|publicKey/i);
    // rotation is visible: new active key, old key retired in the public history
    const rotated = await createReceiptKeyStore(b.port, rnd).rotate(); await exportBytes(w);
    const r2 = await w.a.call('ft_getSigningKeys_v1', {}, { accountId: 'SYN_admin_0001' });
    expect(r2.data.activeKey).toMatchObject({ keyId: rotated.keyId, generation: 2 }); expect(r2.data.history.map((k: any) => [k.keyId, k.retiredAtUtc === null])).toEqual([[sig.keyId, false], [rotated.keyId, true]]);
  }, 600_000);
  it('owner-provisioned staging key: shown as OWNER_PROVISIONED with the offline fingerprint; readable in EVERY licence state (expired, inactive, never licensed) because the class is FREE_FLOOR', async () => {
    const w = await seedExportWorld('sk2', 'installation-sk-prov', { signedExport: 'ON', signing: { secrets: memPort().port, keyHistory: createInMemoryKeyHistoryStore() }, extra: { extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: SEED } } as any });
    const want = signingKeyInfo(SEED, 1);
    for (const lic of [LICENSE.active, LICENSE.expired, LICENSE.inactive, LICENSE.undefined, LICENSE.malformed]) {
      const r = await w.a.call('ft_getSigningKeys_v1', {}, { accountId: 'SYN_admin_0001', license: lic as any });
      expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true, data: { state: 'READY', activeKey: { fingerprint: want.fingerprint, keyId: want.keyId, provisioning: 'OWNER_PROVISIONED' } } });
      expect(JSON.stringify(r).includes(SEED)).toBe(false);
    }
  }, 600_000);
  it('environment label missing: ENVIRONMENT_UNSET; unreadable key storage: KEY_UNREADABLE, never an error text from storage', async () => {
    const w = await seedExportWorld('sk3', 'installation-sk-noenv', { signedExport: 'ON', signing: { secrets: memPort().port, keyHistory: createInMemoryKeyHistoryStore() }, extra: { signingEnvironment: null } as any });
    expect((await w.a.call('ft_getSigningKeys_v1', {}, { accountId: 'SYN_admin_0001' })).data).toMatchObject({ state: 'ENVIRONMENT_UNSET', environment: null });
    const down: SecretPort = { async get() { throw new Error('storage down: secret-detail'); }, async createOnly() { throw new Error('x'); }, async delete() { /* none */ } };
    const w2 = await seedExportWorld('sk4', 'installation-sk-down', { signedExport: 'ON', signing: { secrets: down, keyHistory: createInMemoryKeyHistoryStore() } });
    const r = await w2.a.call('ft_getSigningKeys_v1', {}, { accountId: 'SYN_admin_0001' }); expect(r.data).toMatchObject({ state: 'KEY_UNREADABLE', activeKey: null }); expect(JSON.stringify(r)).not.toMatch(/secret-detail|storage down/);
  }, 600_000);
});
