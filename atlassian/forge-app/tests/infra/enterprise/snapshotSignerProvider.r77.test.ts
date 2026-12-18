/**
 * SNAPSHOT SIGNER PROVIDER (R77, non-production): the runtime-compatible signer source over the EXISTING per-installation key store. SYNTHETIC seeds only (C9_*); nothing is provisioned, no real key, no production signing.
 * Default-deny: switch, policy, key, trust, environment, revocation and rotation are each a separate refusal; the composed backup signs only when every condition holds.
 */
import { describe, it, expect } from 'vitest';
import { createSnapshotSignerProvider } from '../../../src/infra/enterprise/snapshotSignerProvider';
import { createReceiptKeyStore, RECEIPT_SECRET_PREFIX } from '../../../src/infra/enterprise/receiptSigningKey';
import { composeOpsWiring } from '../../../variants/ops-composed/compose';
import { opsBackupModule } from '../../../src/resolvers/enterprise/modules/opsBackup';
import { memSecrets } from '../../support/attributionRig.mts';
import { memoryKv } from '../../support/r77/journeyWorld.mts';
import { SyntheticJira } from '../../support/r77/syntheticJira.mts';
import { AuditSink, actorOf } from '../../support/r77/writeFakes.mts';
import { sourcePortOf } from '../../support/r77/backupWorld.mts';
import { C9_POLICY, C9_SEED, C9_OTHER_SEED, C9_KEY, C9_OTHER_KEY, c9HistoryEntry } from '../../support/r77/governedFixtures.mts';

const hexBytes = (h: string) => ({ bytes: (n: number) => Uint8Array.from(Buffer.from(h, 'hex').subarray(0, n)) });
const ON = { FT_SNAPSHOT_SIGNING: 'ON' };
const seeded = (seed: string | null = C9_SEED) => { const s = memSecrets(); if (seed) s.m.set(`${RECEIPT_SECRET_PREFIX}1`, seed); return s; };
const provider = (secrets: ReturnType<typeof memSecrets>, env: Record<string, string> = ON, policy: any = C9_POLICY) => createSnapshotSignerProvider({ secrets, random: hexBytes(C9_SEED), env: () => env, policy: () => policy });

describe('createSnapshotSignerProvider: default-deny', () => {
  it('signs only when switch, policy, key, trust, environment and standing all hold', async () => {
    const d = await provider(seeded())(); expect(d.denied).toBeNull(); expect(d.signer).toEqual({ seedHex: C9_SEED, generation: 1 });
  });
  it.each([
    ['switch absent', {}, C9_POLICY, 'SWITCH_OFF'],
    ['switch not exactly ON', { FT_SNAPSHOT_SIGNING: 'true' }, C9_POLICY, 'SWITCH_OFF'],
    ['no policy', ON, null, 'NO_TRUST_POLICY'],
    ['empty trust list', ON, { ...C9_POLICY, trustedFingerprints: [] }, 'NO_TRUST_POLICY'],
    ['key not in the trusted list', ON, { ...C9_POLICY, trustedFingerprints: [C9_OTHER_KEY.fingerprint] }, 'KEY_NOT_TRUSTED'],
    ['key absent from the history', ON, { ...C9_POLICY, keyHistory: [] }, 'KEY_NOT_ACTIVE_FOR_ENVIRONMENT'],
    ['history entry for another environment', ON, { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_KEY, { environment: 'production' })] }, 'KEY_NOT_ACTIVE_FOR_ENVIRONMENT'],
    ['revoked key', ON, { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_KEY, { revokedAtUtc: '2026-06-01T00:00:00Z', revocationReason: 'test', revocationStrict: true })] }, 'KEY_REVOKED_OR_RETIRED'],
    ['retired key', ON, { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_KEY, { retiredAtUtc: '2026-06-01T00:00:00Z' })] }, 'KEY_REVOKED_OR_RETIRED'],
  ])('%s -> no signer (%s)', async (_n, env, policy, code) => { const d = await provider(seeded(), env as any, policy)(); expect(d.signer).toBeUndefined(); expect(d.denied).toBe(code); });
  it('no key in secret storage -> NO_KEY and NOTHING is created (the provider never provisions)', async () => { const s = seeded(null); const d = await provider(s)(); expect(d.denied).toBe('NO_KEY'); expect(s.m.size).toBe(0); });
  it('a malformed or unreadable key is no key, never regenerated and never echoed', async () => {
    const s = seeded('not-hex'); const d = await provider(s)(); expect(d.denied).toBe('KEY_UNREADABLE'); expect(JSON.stringify(d)).not.toContain('not-hex'); expect(s.m.get(`${RECEIPT_SECRET_PREFIX}1`)).toBe('not-hex');
    const t = memSecrets(); (t as any).get = async () => { throw new Error('storage down'); }; expect((await provider(t)()).denied).toBe('KEY_UNREADABLE');
  });
  it('rotation: the new generation is not trusted until the owner policy lists it; the old one is gone', async () => {
    const s = seeded(); const store = createReceiptKeyStore(s, hexBytes(C9_OTHER_SEED)); await store.rotate();
    expect((await provider(s)()).denied).toBe('KEY_NOT_TRUSTED');
    const rotated = { ...C9_POLICY, trustedFingerprints: [C9_OTHER_KEY.fingerprint, ...C9_POLICY.trustedFingerprints], keyHistory: [...C9_POLICY.keyHistory, c9HistoryEntry({ keyId: store && (await store.info())!.keyId, fingerprint: (await store.info())!.fingerprint, generation: 2 })] };
    const d = await provider(s, ON, rotated as any)(); expect(d.denied).toBeNull(); expect(d.signer!.generation).toBe(2);
  });
  it('installation isolation: another installation\'s secret storage holds another key, which the policy does not trust', async () => {
    expect((await provider(seeded(C9_OTHER_SEED))()).denied).toBe('KEY_NOT_TRUSTED');
  });
});

function world(o: { secrets: ReturnType<typeof memSecrets>; env?: Record<string, string>; policy?: object | null; fixedSigner?: boolean }) {
  const jira = new SyntheticJira().addField('customfield_10001', 'ACTIVE'); const kv = memoryKv(); const audit = new AuditSink(); const clock = { t: Date.parse('2026-12-14T10:00:00Z') }; const script = { fn: null as any }; const log: string[] = [];
  const env: Record<string, string | undefined> = { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging', ...(o.env ?? ON) };
  if (o.policy !== null) env.FT_SNAPSHOT_POLICY_JSON = JSON.stringify(o.policy ?? { trustedFingerprints: C9_POLICY.trustedFingerprints, keyHistory: C9_POLICY.keyHistory });
  const wired = composeOpsWiring({ kv, env: () => env, transport: jira as never, removalTransport: jira as never, nowMs: () => clock.t, snapshotReadPort: () => sourcePortOf(jira, script, log), snapshotSigning: { secrets: o.secrets, random: hexBytes(C9_SEED) } });
  const call = { key: 'k', capability: 'COLLECT', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(1) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null, deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) }, ...wired } } as any;
  return { run: (id: string) => opsBackupModule.resolvers.ft_opsBackupRun_v1({ payload: { clientRequestId: id } }, call) as Promise<any>, cov: () => opsBackupModule.resolvers.ft_opsBackupCoverage_v1({ payload: {} }, call) as Promise<any> };
}
describe('composed runtime: the overlay-style wiring (no fixed signer) signs through the provider', () => {
  it('all conditions hold -> SIGNED snapshot whose coverage is RESTORABLE', async () => {
    const w = world({ secrets: seeded() }); const r = await w.run('req-00000001'); expect(r.ok, JSON.stringify(r)).toBe(true); expect(r.data.provenance).not.toBe('UNSIGNED_COMPARISON_ONLY');
    expect((await w.cov()).data.rows.some((x: any) => x.effective === 'RESTORABLE')).toBe(true);
  });
  it.each([
    ['switch off', { secrets: seeded(), env: {} }],
    ['no key', { secrets: seeded(null) }],
    ['key not trusted', { secrets: seeded(C9_OTHER_SEED) }],
  ])('%s -> honest UNSIGNED_COMPARISON_ONLY, nothing restorable', async (_n, o) => {
    const w = world(o as any); const r = await w.run('req-00000002'); expect(r.ok, JSON.stringify(r)).toBe(true); expect(r.data.provenance).toBe('UNSIGNED_COMPARISON_ONLY');
    expect((await w.cov()).data.rows.some((x: any) => x.effective === 'RESTORABLE')).toBe(false);
  });
  it('no owner policy -> unsigned even with a key and the switch on (default-deny)', async () => {
    const w = world({ secrets: seeded(), policy: null }); const r = await w.run('req-00000003'); expect(r.data.provenance).toBe('UNSIGNED_COMPARISON_ONLY');
  });
});
