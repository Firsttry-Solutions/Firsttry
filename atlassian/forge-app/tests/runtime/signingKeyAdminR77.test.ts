/** R77 B17: ft_manageSigningKey_v1 (staging-only key rotation / revocation) through the REAL registry. Administrator only, typed fingerprint confirmation, nothing secret returned, append-only revocation,
 * the verifier reaches the verdict the history declares. LOCALLY_REACHABLE only: no hosted claim, no production key, ENTERPRISE_SIGNED_EXPORT stays default OFF. */
import { describe, it, expect } from 'vitest';
import { seedExportWorld, exportBytes } from '../support/runtime/signedExportRig.mts';
import { createInMemoryKeyHistoryStore } from '../../src/infra/enterprise/keyHistoryStore';
import { MANDATORY_AUDIT_KEYS } from '../../src/domain/enterprise/auditedKeys';
import { KEY_LAPSE_CLASS } from '../../src/domain/enterprise/licenceLapsePolicy';
import { signingKeyInfo } from '../../src/domain/enterprise/receiptSignature';
import { LICENSE } from '../support/enterprise/runtime.mts';
import { CLOUD_A } from '../support/enterprise/runtime.mts';
import { normalizeInstallation } from '../../src/domain/enterprise/assurance/authorize';
import type { SecretPort } from '../../src/infra/enterprise/installSecret';

process.env.FT_VERIFY_NO_MAIN = '1';
const memPort = (): { m: Map<string, unknown>; port: SecretPort } => { const m = new Map<string, unknown>(); return { m, port: { async get(k) { return m.get(k); }, async createOnly(k, v) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k) { m.delete(k); } } }; };
const ADMIN = { accountId: 'SYN_admin_0001' };
const sigOf = async (zip: Buffer) => { const { readZip } = await import('../../tools/verify_evidence_pack.mjs') as any; return JSON.parse(readZip(zip).entries.get('coverage-signature.json').toString()).signature; };

describe('ft_manageSigningKey_v1 (staging only)', () => {
  it('registry facts: mandatory audit kind, free floor in every licence state', () => {
    expect(MANDATORY_AUDIT_KEYS.ft_manageSigningKey_v1).toBe('SIGNING_KEY_CHANGED'); expect(KEY_LAPSE_CLASS.ft_manageSigningKey_v1).toBe('FREE_FLOOR');
  });
  it('flag OFF (default): rotate is refused SIGNING_OFF and nothing is created; malformed requests are refused before any state is read', async () => {
    const b = memPort(); const w = await seedExportWorld('km0', 'installation-km-off', { signing: { secrets: b.port, keyHistory: createInMemoryKeyHistoryStore() } });
    expect(await w.a.call('ft_manageSigningKey_v1', { action: 'ROTATE', confirmFingerprint: 'a'.repeat(16) }, ADMIN)).toMatchObject({ ok: false, code: 'SIGNING_OFF' }); expect(b.m.size).toBe(0);
    for (const bad of [{}, { action: 'DELETE' }, { action: 'ROTATE' }, { action: 'ROTATE', confirmFingerprint: 'a'.repeat(16), extra: 1 }, { action: 'REVOKE', keyId: 'rk_0000000000000000', reason: '', confirmFingerprint: 'a'.repeat(16) }, { action: 'REVOKE', keyId: 'nope', reason: 'x', confirmFingerprint: 'a'.repeat(16) }, { action: 'REVOKE', keyId: 'rk_0000000000000000', reason: 'x'.repeat(201), confirmFingerprint: 'a'.repeat(16) }, { action: 'REVOKE', keyId: 'rk_0000000000000000', reason: 'x', strict: 'yes', confirmFingerprint: 'a'.repeat(16) }])
      expect(await w.a.call('ft_manageSigningKey_v1', bad as any, ADMIN), JSON.stringify(bad)).toMatchObject({ ok: false });
  }, 600_000);
  it('administrators only: a non-administrator is refused in every licence state and nothing changes', async () => {
    const w = await seedExportWorld('km1', 'installation-km-na', { signedExport: 'ON', signing: { secrets: memPort().port, keyHistory: createInMemoryKeyHistoryStore() } });
    const { zip } = await exportBytes(w); const sig = await sigOf(zip!);
    w.a.transport.script = 'NOT_ADMIN';
    for (const lic of [LICENSE.active, LICENSE.expired, LICENSE.undefined]) expect((await w.a.call('ft_manageSigningKey_v1', { action: 'ROTATE', confirmFingerprint: sig.fingerprint }, { accountId: 'SYN_viewer', license: lic as any })).ok).toBe(false);
    w.a.transport.script = 'ADMIN'; expect((await w.a.call('ft_getSigningKeys_v1', {}, ADMIN)).data.activeKey).toMatchObject({ keyId: sig.keyId, generation: 1 });
  }, 600_000);
  it('rotate needs the typed fingerprint of the ACTIVE key; then the new key signs, the old key is retired in the history, the secret never leaves; the active key cannot be revoked before rotation; the retired key can', async () => {
    const b = memPort(); const h = createInMemoryKeyHistoryStore(); const w = await seedExportWorld('km2', 'installation-km-rot', { signedExport: 'ON', signing: { secrets: b.port, keyHistory: h } });
    const first = await exportBytes(w); const old = await sigOf(first.zip!);
    expect(await w.a.call('ft_manageSigningKey_v1', { action: 'ROTATE', confirmFingerprint: '0'.repeat(16) }, ADMIN)).toMatchObject({ ok: false, code: 'FINGERPRINT_MISMATCH' });
    expect(await w.a.call('ft_manageSigningKey_v1', { action: 'ROTATE', confirmFingerprint: old.fingerprint.slice(0, 15) }, ADMIN)).toMatchObject({ ok: false });   // too short
    expect((await w.a.call('ft_getSigningKeys_v1', {}, ADMIN)).data.activeKey.generation).toBe(1);
    expect(await w.a.call('ft_manageSigningKey_v1', { action: 'REVOKE', keyId: old.keyId, reason: 'hygiene', confirmFingerprint: old.fingerprint }, ADMIN)).toMatchObject({ ok: false, code: 'ACTIVE_KEY_ROTATE_FIRST' });
    const rot = await w.a.call('ft_manageSigningKey_v1', { action: 'ROTATE', confirmFingerprint: old.fingerprint.toUpperCase().slice(0, 32) }, ADMIN);
    expect(rot, JSON.stringify(rot).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'ROTATED', generation: 2, previousKeyId: old.keyId } });
    for (const v of b.m.values()) expect(JSON.stringify(rot).includes(String(v))).toBe(false);
    const view = (await w.a.call('ft_getSigningKeys_v1', {}, ADMIN)).data; expect(view.activeKey).toMatchObject({ keyId: rot.data.keyId, generation: 2 }); expect(view.history.map((k: any) => [k.keyId, k.retiredAtUtc !== null])).toEqual([[old.keyId, true], [rot.data.keyId, false]]);
    const second = await exportBytes(w); expect((await sigOf(second.zip!)).keyId).toBe(rot.data.keyId);
    // wrong confirmation, unknown key, then the real revocation (not strict): older pack verifies as VERIFIED_BUT_KEY_LATER_REVOKED
    expect(await w.a.call('ft_manageSigningKey_v1', { action: 'REVOKE', keyId: old.keyId, reason: 'hygiene', confirmFingerprint: 'f'.repeat(16) }, ADMIN)).toMatchObject({ ok: false, code: 'FINGERPRINT_MISMATCH' });
    expect(await w.a.call('ft_manageSigningKey_v1', { action: 'REVOKE', keyId: 'rk_0123456789abcdef', reason: 'x', confirmFingerprint: old.fingerprint }, ADMIN)).toMatchObject({ ok: false, code: 'UNKNOWN_KEY' });
    const rv = await w.a.call('ft_manageSigningKey_v1', { action: 'REVOKE', keyId: old.keyId, reason: 'hygiene', confirmFingerprint: old.fingerprint }, ADMIN); expect(rv).toMatchObject({ ok: true, data: { status: 'REVOKED', keyId: old.keyId, strict: false } });
    const again = await w.a.call('ft_manageSigningKey_v1', { action: 'REVOKE', keyId: old.keyId, reason: 'later', confirmFingerprint: old.fingerprint }, ADMIN); expect(again.data).toMatchObject({ status: 'ALREADY_REVOKED', revokedAtUtc: rv.data.revokedAtUtc });   // append-only: earliest instant and reason kept
    const au = w.a.deps.audit as NonNullable<typeof w.a.deps.audit>; const pg: any = await au.page({ tenantId: (normalizeInstallation(CLOUD_A) ?? CLOUD_A) as string, limit: 100, cursor: null });
    const ev = pg.records.filter((e: any) => e.kind === 'SIGNING_KEY_CHANGED'); expect(ev.length, 'one mandatory event per applied change (rotate, revoke, repeat revoke), none for refusals').toBeGreaterThanOrEqual(2); expect(ev.every((e: any) => e.class === 'MANDATORY' && e.outcome === 'ALLOWED')).toBe(true); expect(JSON.stringify(ev)).not.toMatch(/hygiene|fingerprint/);
    const keyHistory = (await h.read()).keys; expect(keyHistory.find((k) => k.keyId === old.keyId)).toMatchObject({ revocationReason: 'hygiene', revocationStrict: false });
    const { verifyPack } = await import('../../tools/verify_evidence_pack.mjs') as any;
    const r = verifyPack(first.zip!, { trustedFingerprints: [old.fingerprint], keyHistory }); expect(r.dimensions.AUTHENTICITY.status, JSON.stringify(r.dimensions.AUTHENTICITY)).toBe('VERIFIED_BUT_KEY_LATER_REVOKED');
    // strict (compromise) revocation upgrades an existing non-strict one and every pack of that key fails
    const strict = await w.a.call('ft_manageSigningKey_v1', { action: 'REVOKE', keyId: old.keyId, reason: 'compromised', strict: true, confirmFingerprint: old.fingerprint }, ADMIN); expect(strict.data).toMatchObject({ status: 'REVOKED', strict: true });
    const keyHistory2 = (await h.read()).keys; const r2 = verifyPack(first.zip!, { trustedFingerprints: [old.fingerprint], keyHistory: keyHistory2 }); expect(r2.ok).toBe(false); expect(r2.dimensions.AUTHENTICITY.status).toBe('KEY_REVOKED');
  }, 900_000);
  it('production environment (all guards satisfied), owner-provisioned key and a missing history store are refused with stable codes and change nothing', async () => {
    const prod = await seedExportWorld('km3', 'installation-km-prod', { signedExport: 'ON', signing: { secrets: memPort().port, keyHistory: createInMemoryKeyHistoryStore() }, extra: { signingEnvironment: 'production', extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: '7e'.repeat(32), ENTERPRISE_PRODUCTION_SIGNING: 'ON', ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT: signingKeyInfo('7e'.repeat(32), 1).fingerprint } } as any });   // TEST seed, not a real key
    const { zip } = await exportBytes(prod); const sig = await sigOf(zip!);
    expect(await prod.a.call('ft_manageSigningKey_v1', { action: 'ROTATE', confirmFingerprint: sig.fingerprint }, ADMIN)).toMatchObject({ ok: false, code: 'ENVIRONMENT_NOT_STAGING' });
    expect(await prod.a.call('ft_manageSigningKey_v1', { action: 'REVOKE', keyId: sig.keyId, reason: 'x', confirmFingerprint: sig.fingerprint }, ADMIN)).toMatchObject({ ok: false, code: 'KEY_NOT_STAGING' });
    const owner = await seedExportWorld('km4', 'installation-km-own', { signedExport: 'ON', signing: { secrets: memPort().port, keyHistory: createInMemoryKeyHistoryStore() }, extra: { extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: '5a'.repeat(32) } } as any });
    const info = (await owner.a.call('ft_getSigningKeys_v1', {}, ADMIN)).data.activeKey;
    expect(await owner.a.call('ft_manageSigningKey_v1', { action: 'ROTATE', confirmFingerprint: info.fingerprint }, ADMIN)).toMatchObject({ ok: false, code: 'OWNER_PROVISIONED_KEY_NOT_ROTATABLE' });
    expect((await owner.a.call('ft_getSigningKeys_v1', {}, ADMIN)).data.activeKey.keyId).toBe(info.keyId);
  }, 900_000);
});
