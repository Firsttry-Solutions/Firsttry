/** R77 production-key PREPARATION guard. No production key exists; the TEST seed below is a throw-away constant of this test file, never a real key. Proves no code path signs, creates or activates a production key without
 * the enabling flag AND the approved-fingerprint check AND an owner-provisioned key that is not a published staging key; hostile spoof variants; the manage resolver refuses in production; key history export works across rotation. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveSigningEnvironment, KNOWN_STAGING_FINGERPRINTS } from '../../src/domain/enterprise/signingEnvironment';
import { provisionedFingerprint } from '../../src/infra/enterprise/provisionedSigningSeed';
import { signingKeyInfo } from '../../src/domain/enterprise/receiptSignature';
import { seedExportWorld, exportBytes } from '../support/runtime/signedExportRig.mts';
import { createInMemoryKeyHistoryStore } from '../../src/infra/enterprise/keyHistoryStore';
import type { SecretPort } from '../../src/infra/enterprise/installSecret';

process.env.FT_VERIFY_NO_MAIN = '1';
const TEST_SEED = '7e'.repeat(32); const TEST_FP = signingKeyInfo(TEST_SEED, 1).fingerprint;
const STAGING_FP = KNOWN_STAGING_FINGERPRINTS[0];
const memPort = (): { m: Map<string, unknown>; port: SecretPort } => { const m = new Map<string, unknown>(); return { m, port: { async get(k) { return m.get(k); }, async createOnly(k, v) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k) { m.delete(k); } } }; };
const ADMIN = { accountId: 'SYN_admin_0001' };
const ON = { ENTERPRISE_SIGNING_ENVIRONMENT: 'production', ENTERPRISE_PRODUCTION_SIGNING: 'ON', ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT: TEST_FP };

describe('resolveSigningEnvironment (pure)', () => {
  it('honours production only with flag ON + owner-provisioned key + matching approved fingerprint + not a staging key', () => {
    expect(resolveSigningEnvironment(ON, TEST_FP)).toEqual({ environment: 'production', refusal: null });
    expect(resolveSigningEnvironment({ ENTERPRISE_SIGNING_ENVIRONMENT: 'staging' }, null)).toEqual({ environment: 'staging', refusal: null });
    expect(resolveSigningEnvironment({}, null).environment).toBeNull();
  });
  it('hostile: flag absent or spoofed, label spoofed, no provisioned key, approval absent / wrong / uppercase, staging key reused', () => {
    const base = { ENTERPRISE_SIGNING_ENVIRONMENT: 'production' };
    for (const flag of [undefined, '', 'on', 'On', 'true', '1', 'ON ', ' ON', 'OFF']) expect(resolveSigningEnvironment({ ...ON, ENTERPRISE_PRODUCTION_SIGNING: flag }, TEST_FP), String(flag)).toEqual({ environment: null, refusal: 'PRODUCTION_SIGNING_NOT_ENABLED' });
    for (const label of ['Production', 'PRODUCTION', 'production ', ' production', 'prod', 'production\n', 'staging,production']) { const r = resolveSigningEnvironment({ ...ON, ENTERPRISE_SIGNING_ENVIRONMENT: label }, TEST_FP); expect(r.environment, label).not.toBe('production'); }
    expect(resolveSigningEnvironment(ON, null)).toEqual({ environment: null, refusal: 'PRODUCTION_KEY_NOT_OWNER_PROVISIONED' });
    for (const fp of [undefined, '', TEST_FP.toUpperCase(), TEST_FP.slice(0, 63), TEST_FP + '0', 'zz'.repeat(32)]) expect(resolveSigningEnvironment({ ...base, ENTERPRISE_PRODUCTION_SIGNING: 'ON', ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT: fp }, TEST_FP).refusal, String(fp)).toBe('PRODUCTION_FINGERPRINT_NOT_APPROVED');
    expect(resolveSigningEnvironment({ ...ON, ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT: 'a'.repeat(64) }, TEST_FP).refusal).toBe('PRODUCTION_FINGERPRINT_MISMATCH');
    expect(resolveSigningEnvironment({ ...ON, ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT: STAGING_FP }, STAGING_FP).refusal).toBe('STAGING_KEY_REUSED_AS_PRODUCTION');
    expect(resolveSigningEnvironment({ ...ON, ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT: TEST_FP }, STAGING_FP).refusal).toBe('STAGING_KEY_REUSED_AS_PRODUCTION');
  });
  it('provisionedFingerprint derives only the public fingerprint; malformed seed or generation yields null', () => {
    expect(provisionedFingerprint({ ENTERPRISE_SIGNING_SEED_HEX: TEST_SEED })).toBe(TEST_FP); expect(provisionedFingerprint({ ENTERPRISE_SIGNING_SEED_HEX: TEST_SEED, ENTERPRISE_SIGNING_SEED_GENERATION: '2' })).toBe(signingKeyInfo(TEST_SEED, 2).fingerprint);
    for (const e of [{}, { ENTERPRISE_SIGNING_SEED_HEX: 'xyz' }, { ENTERPRISE_SIGNING_SEED_HEX: TEST_SEED, ENTERPRISE_SIGNING_SEED_GENERATION: '99' }, { ENTERPRISE_SIGNING_SEED_HEX: TEST_SEED, ENTERPRISE_SIGNING_SEED_GENERATION: 'x' }]) expect(provisionedFingerprint(e)).toBeNull();
  });
  it('the blocklist equals every STAGING fingerprint published in docs/trust/signing-keys/keys.json, and no production fingerprint is published yet', () => {
    const j = JSON.parse(readFileSync(join(process.cwd(), 'docs/trust/signing-keys/keys.json'), 'utf8'));
    expect([...KNOWN_STAGING_FINGERPRINTS].sort()).toEqual(j.keys.filter((k: any) => k.environment === 'staging').map((k: any) => k.fingerprint).sort());
    expect(j.keys.filter((k: any) => k.environment === 'production').every((k: any) => k.fingerprint == null && k.status === 'not_yet_published')).toBe(true);
  });
});

describe('runtime: no production key is created, loaded or used by any path without the guard', () => {
  const unsigned = async (w: Awaited<ReturnType<typeof seedExportWorld>>) => { const { zip } = await exportBytes(w); const { readZip } = await import('../../tools/verify_evidence_pack.mjs') as any; return JSON.parse(readZip(zip!).entries.get('coverage-signature.json').toString()); };
  it('production label + flag ON but no enabling flag / no provisioned key / staging key / wrong approval: UNSIGNED, the secret store stays EMPTY, the key history stays EMPTY, view says why', async () => {
    const cases: Array<[string, Record<string, string>, string]> = [
      ['no enable flag, no key', { }, 'PRODUCTION_SIGNING_NOT_ENABLED'],
      ['enable flag but no provisioned key (app-generated production key must never be created)', { ENTERPRISE_PRODUCTION_SIGNING: 'ON', ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT: TEST_FP }, 'PRODUCTION_KEY_NOT_OWNER_PROVISIONED'],
      ['provisioned key, enable flag, approval missing', { ENTERPRISE_SIGNING_SEED_HEX: TEST_SEED, ENTERPRISE_PRODUCTION_SIGNING: 'ON' }, 'PRODUCTION_FINGERPRINT_NOT_APPROVED'],
      ['provisioned key, approval of another key', { ENTERPRISE_SIGNING_SEED_HEX: TEST_SEED, ENTERPRISE_PRODUCTION_SIGNING: 'ON', ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT: 'b'.repeat(64) }, 'PRODUCTION_FINGERPRINT_MISMATCH'],
      ['provisioned key without the enable flag (approval alone is not enough)', { ENTERPRISE_SIGNING_SEED_HEX: TEST_SEED, ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT: TEST_FP }, 'PRODUCTION_SIGNING_NOT_ENABLED'],
    ];
    let i = 0;
    for (const [name, extraEnv, refusal] of cases) {
      const b = memPort(); const h = createInMemoryKeyHistoryStore();
      const w = await seedExportWorld('pk' + i++, 'installation-pk-' + i, { signedExport: 'ON', signing: { secrets: b.port, keyHistory: h }, extra: { signingEnvironment: 'production', extraEnv } as any });
      expect(await unsigned(w), name).toMatchObject({ status: 'UNSIGNED', reason: 'SIGNING_ENVIRONMENT_UNSET' }); expect(b.m.size, name).toBe(0); expect((await h.read()).keys.length, name).toBe(0);
      const v = (await w.a.call('ft_getSigningKeys_v1', {}, ADMIN)).data; expect(v, name).toMatchObject({ state: 'ENVIRONMENT_UNSET', environment: null, environmentRefusal: refusal }); expect(b.m.size).toBe(0);
      for (const m of [{ action: 'ROTATE', confirmFingerprint: TEST_FP }, { action: 'REVOKE', keyId: 'rk_' + TEST_FP.slice(0, 16), reason: 'x', confirmFingerprint: TEST_FP }]) expect((await w.a.call('ft_manageSigningKey_v1', m, ADMIN)).ok, name).toBe(false);
      expect(b.m.size, name).toBe(0);
    }
  }, 900_000);
  it('the published staging key reused as a production key is refused even with every switch ON', async () => {
    const stagingSeedGuess = '00'.repeat(32); void stagingSeedGuess;   // the staging seed is private and never in the repository: the blocklist is checked on the derived fingerprint (pure test above) and on the approval value (here)
    const b = memPort(); const w = await seedExportWorld('pks', 'installation-pk-stg', { signedExport: 'ON', signing: { secrets: b.port, keyHistory: createInMemoryKeyHistoryStore() }, extra: { signingEnvironment: 'production', extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: TEST_SEED, ENTERPRISE_PRODUCTION_SIGNING: 'ON', ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT: STAGING_FP } } as any });
    expect((await w.a.call('ft_getSigningKeys_v1', {}, ADMIN)).data).toMatchObject({ environment: null, environmentRefusal: 'STAGING_KEY_REUSED_AS_PRODUCTION' }); expect(b.m.size).toBe(0);
  }, 600_000);
  it('with every guard satisfied (TEST seed): signs as production; the manage resolver STILL refuses (rotate ENVIRONMENT_NOT_STAGING, revoke KEY_NOT_STAGING) and the key history export carries the key for offline --key-history', async () => {
    const b = memPort(); const h = createInMemoryKeyHistoryStore();
    const w = await seedExportWorld('pkp', 'installation-pk-ok', { signedExport: 'ON', signing: { secrets: b.port, keyHistory: h }, extra: { signingEnvironment: 'production', extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: TEST_SEED, ENTERPRISE_PRODUCTION_SIGNING: 'ON', ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT: TEST_FP } } as any });
    const sig = await unsigned(w); expect(sig.status).toBe('SIGNED'); expect(sig.signature.fingerprint).toBe(TEST_FP);
    expect(await w.a.call('ft_manageSigningKey_v1', { action: 'ROTATE', confirmFingerprint: TEST_FP }, ADMIN)).toMatchObject({ ok: false, code: 'ENVIRONMENT_NOT_STAGING' });
    expect(await w.a.call('ft_manageSigningKey_v1', { action: 'REVOKE', keyId: sig.signature.keyId, reason: 'x', confirmFingerprint: TEST_FP }, ADMIN)).toMatchObject({ ok: false, code: 'KEY_NOT_STAGING' });
    const v = (await w.a.call('ft_getSigningKeys_v1', {}, ADMIN)).data; expect(v).toMatchObject({ state: 'READY', environment: 'production', environmentRefusal: null });
    expect(v.historyExport).toMatchObject({ schema: 'ft.signing-key-history/1', fingerprints: [TEST_FP] }); expect(JSON.stringify(v)).not.toContain(TEST_SEED);
  }, 600_000);
  it('key history export verifies packs across a staging rotation offline: old pack with the exported history and both fingerprints pinned', async () => {
    const b = memPort(); const h = createInMemoryKeyHistoryStore(); const w = await seedExportWorld('pkr', 'installation-pk-rot', { signedExport: 'ON', signing: { secrets: b.port, keyHistory: h } });
    const first = (await exportBytes(w)).zip!; const { readZip, verifyPack } = await import('../../tools/verify_evidence_pack.mjs') as any; const f1 = JSON.parse(readZip(first).entries.get('coverage-signature.json').toString()).signature.fingerprint;
    const rot = await w.a.call('ft_manageSigningKey_v1', { action: 'ROTATE', confirmFingerprint: f1 }, ADMIN); expect(rot.ok).toBe(true); const second = (await exportBytes(w)).zip!;
    const ex = (await w.a.call('ft_getSigningKeys_v1', {}, ADMIN)).data.historyExport; expect(ex.keys.length).toBe(2); expect(ex.fingerprints).toEqual([f1, rot.data.fingerprint]);
    for (const [zip, fp] of [[first, f1], [second, rot.data.fingerprint]] as const) expect(verifyPack(zip, { trustedFingerprints: ex.fingerprints, keyHistory: ex.keys, expectEnvironment: 'staging' }).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
    // after a strict revocation of the old key, the exported history makes the old pack fail offline
    expect((await w.a.call('ft_manageSigningKey_v1', { action: 'REVOKE', keyId: 'rk_' + f1.slice(0, 16), reason: 'exposed', strict: true, confirmFingerprint: f1 }, ADMIN)).ok).toBe(true);
    const ex2 = (await w.a.call('ft_getSigningKeys_v1', {}, ADMIN)).data.historyExport; expect(ex2.fingerprints).toEqual([rot.data.fingerprint]);
    expect(verifyPack(first, { trustedFingerprints: [f1, rot.data.fingerprint], keyHistory: ex2.keys }).dimensions.AUTHENTICITY.status).toBe('KEY_REVOKED');
    expect(verifyPack(second, { trustedFingerprints: [f1, rot.data.fingerprint], keyHistory: ex2.keys }).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
  }, 900_000);
});
