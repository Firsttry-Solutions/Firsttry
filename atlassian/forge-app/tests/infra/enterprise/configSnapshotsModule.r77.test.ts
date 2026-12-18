/**
 * R77 config-snapshots resolver module (ft_collectConfigSnapshot_v1, ft_listConfigSnapshots_v1, ft_verifyConfigSnapshot_v1): hostile tests over a fake call, fake KV and fake Jira transport. SYNTHETIC keys only.
 * BRANCH_PROVEN: no Forge runtime, no hosted run. Flag ENTERPRISE_SNAPSHOT_COLLECTOR default OFF; administrator only; explicit environment binding; production injects NO trust source and NO signing key.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import type { HttpResponseLike } from '../../../src/domain/enterprise/collection/quotaGovernor';
import { MAX_STORED_SNAPSHOTS } from '../../../src/infra/enterprise/configSnapshotStore';
import { createConfigSnapshotsModule, configSnapshotsModule, RESTORE_DATASETS, type SnapshotTrust } from '../../../src/resolvers/enterprise/modules/configSnapshots';
import { ENTERPRISE_MODULES } from '../../../src/resolvers/enterprise/modules';
import type { EnterpriseCall } from '../../../src/resolvers/enterprise/registry';
import { assertForgeKey, assertForgeValue, assertForgePrefix } from '../../support/r77/forgeKvsContract.mts';
import { C9_KEY, C9_OTHER_KEY, C9_POLICY, C9_SEED, C9_OTHER_SEED, c9HistoryEntry } from '../../support/r77/governedFixtures.mts';

class Kv implements KvStore {
  m = new Map<string, unknown>(); touched = 0;
  async get(k: string) { assertForgeKey(k); this.touched++; await Promise.resolve(); return this.m.has(k) ? JSON.parse(JSON.stringify(this.m.get(k))) : undefined; }
  async set(k: string, v: unknown, o?: { failIfExists?: boolean }) { assertForgeKey(k); assertForgeValue(v); this.touched++; await Promise.resolve(); if (o?.failIfExists && this.m.has(k)) throw Object.assign(new Error('key already exists'), { code: 'KEY_EXISTS' }); this.m.set(k, JSON.parse(JSON.stringify(v))); }
  async delete(k: string) { assertForgeKey(k); this.m.delete(k); }
  async list(p: string) { assertForgePrefix(p); this.touched++; return { keys: [...this.m.keys()].filter((k) => k.startsWith(p)).sort(), nextCursor: null }; }
}
const res = (status: number, body: unknown): HttpResponseLike => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body });
const PS = '/rest/api/3/permissionscheme?expand=permissions';
const jira = (over: Record<string, HttpResponseLike> = {}) => {
  const calls: string[] = [];
  const s: Record<string, HttpResponseLike> = { [PS]: res(200, { permissionSchemes: [{ id: 10000, permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'team-a' } }, { permission: 'EDIT_ISSUES', holder: { type: 'user', parameter: 'SYN_person' } }] }] }),
    '/rest/api/3/project/search?startAt=0&maxResults=50': res(200, { values: [{ key: 'ALPHA' }], isLast: true }), '/rest/api/3/project/ALPHA/role': res(200, { Developers: 'https://x.invalid/rest/api/3/project/ALPHA/role/10002' }),
    '/rest/api/3/project/ALPHA/role/10002': res(200, { actors: [{ type: 'atlassian-group-role-actor', actorGroup: { name: 'devs', groupId: 'devs' } }, { type: 'atlassian-user-role-actor', actorUser: { accountId: 'SYN_person' } }] }), ...over };
  return { calls, port: { async get(p: string) { calls.push(p); return s[p] ?? res(404, {}); } } };
};
let NOW = Date.parse('2026-12-10T10:00:00Z');
const callFor = (kv: Kv, key: string, o: { env?: Record<string, string | undefined>; admin?: boolean; tenant?: string | null; now?: number } = {}): EnterpriseCall => ({
  key, capability: 'COLLECT' as never, verifier: null, attribution: null,
  deps: { kv, clock: { nowMs: () => o.now ?? NOW }, flagEnv: () => o.env ?? ON } as never,
  auth: o.tenant === null ? null : ({ tenantId: o.tenant ?? 'tenant-A' } as never), authz: o.admin === false ? undefined : ({ adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' } as never),
});
const ON = { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging' };
const trusted: SnapshotTrust = { policy: C9_POLICY, signer: { seedHex: C9_SEED, generation: 1 } };
const mod = (j = jira(), trust: SnapshotTrust = trusted) => ({ j, m: createConfigSnapshotsModule({ readPort: () => j.port, trust: () => trust }) });
const run = (m: ReturnType<typeof createConfigSnapshotsModule>, key: string, payload: unknown, kv: Kv, o: Parameters<typeof callFor>[2] = {}) => (m.resolvers[key] as (r: unknown, c: EnterpriseCall) => Promise<any>)({ payload }, callFor(kv, key, o));
const COLLECT = 'ft_collectConfigSnapshot_v1', LIST = 'ft_listConfigSnapshots_v1', VERIFY = 'ft_verifyConfigSnapshot_v1', PREVIEW = 'ft_previewConfigSnapshotRestore_v1';
const collectOk = async (m: ReturnType<typeof createConfigSnapshotsModule>, kv: Kv, id = 'req-00000001', o: Parameters<typeof callFor>[2] = {}) => { const r = await run(m, COLLECT, { clientRequestId: id, datasets: ['permissionSchemes', 'projectRoleActors'] }, kv, o); expect(r.ok, JSON.stringify(r)).toBe(true); return r.data; };

describe('registration', () => {
  it('four ADMIN keys are registered once, in the registry, with the right capabilities; the production module injects no trust source and no signer', () => {
    const m = ENTERPRISE_MODULES.find((x) => x.name === 'config-snapshots')!; expect(Object.keys(m.resolvers).sort()).toEqual([COLLECT, LIST, VERIFY, PREVIEW].sort()); expect(m.classification[PREVIEW]).toMatchObject({ class: 'ADMIN', capability: 'VIEW_EVIDENCE' });
    expect(m.classification[COLLECT]).toMatchObject({ class: 'ADMIN', capability: 'COLLECT', attribution: 'NONE' }); expect(m.classification[LIST]).toMatchObject({ class: 'ADMIN', capability: 'VIEW_EVIDENCE' }); expect(m.classification[VERIFY]).toMatchObject({ class: 'ADMIN', capability: 'VIEW_EVIDENCE' });
    expect(ENTERPRISE_MODULES.filter((x) => Object.keys(x.resolvers).some((k) => [COLLECT, LIST, VERIFY, PREVIEW].includes(k)))).toHaveLength(1); expect(RESTORE_DATASETS.slice().sort()).toEqual(['fields', 'permissionSchemes', 'projectRoleActors']);
  });
});

describe('default OFF and gates', () => {
  it('flag absent or not exactly "true": no storage touched, no Jira call, a DISABLED answer for all three keys', async () => {
    for (const env of [{}, { ENTERPRISE_SNAPSHOT_COLLECTOR: '1' }, { ENTERPRISE_SNAPSHOT_COLLECTOR: 'TRUE' }, { ENTERPRISE_SNAPSHOT_COLLECTOR: 'on', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging' }]) {
      const kv = new Kv(); const { m, j } = mod();
      for (const [k, p] of [[COLLECT, { clientRequestId: 'req-00000001' }], [LIST, {}], [VERIFY, { snapshotId: 'snap_0123456789abcdef' }], [PREVIEW, { snapshotId: 'snap_0123456789abcdef' }]] as const) expect((await run(m, k, p, kv, { env })).data, k).toMatchObject({ status: 'DISABLED', reason: 'FLAG_OFF' });
      expect(kv.touched).toBe(0); expect(j.calls).toEqual([]);
    }
  });
  it('production module with the flag OFF behaves the same and never loads the Forge adapter', async () => {
    const kv = new Kv(); for (const k of [COLLECT, LIST, VERIFY, PREVIEW]) expect(((await (configSnapshotsModule.resolvers[k] as any)({ payload: {} }, callFor(kv, k, { env: {} }))).data)).toMatchObject({ status: 'DISABLED' }); expect(kv.touched).toBe(0);
  });
  it('not a verified administrator, no tenant, unlabelled or invalid environment: refused before any read or write', async () => {
    const kv = new Kv(); const { m, j } = mod();
    for (const k of [COLLECT, LIST, VERIFY, PREVIEW]) expect(await run(m, k, k === COLLECT ? { clientRequestId: 'req-00000001' } : k === VERIFY || k === PREVIEW ? { snapshotId: 'snap_0123456789abcdef' } : {}, kv, { admin: false }), k).toMatchObject({ ok: false, code: 'ADMINISTRATOR_REQUIRED' });
    expect(await run(m, LIST, {}, kv, { tenant: null })).toMatchObject({ ok: false, code: 'TENANT_UNKNOWN' });
    for (const env of [{ ENTERPRISE_SNAPSHOT_COLLECTOR: 'true' }, { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'prod' }, { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'Staging' }]) {
      expect(await run(m, COLLECT, { clientRequestId: 'req-00000001' }, kv, { env })).toMatchObject({ ok: false, code: 'SIGNING_ENVIRONMENT_UNSET' }); expect(await run(m, VERIFY, { snapshotId: 'snap_0123456789abcdef' }, kv, { env })).toMatchObject({ ok: false, code: 'SIGNING_ENVIRONMENT_UNSET' }); expect(await run(m, PREVIEW, { snapshotId: 'snap_0123456789abcdef' }, kv, { env })).toMatchObject({ ok: false, code: 'SIGNING_ENVIRONMENT_UNSET' });
    }
    expect(kv.touched).toBe(0); expect(j.calls).toEqual([]);
  });
  it('request validation: unknown fields, a bad client request id, datasets that are not collectable (group membership and audit log are not datasets here), duplicates are refused before any read', async () => {
    const kv = new Kv(); const { m, j } = mod();
    for (const p of [{}, { clientRequestId: 'short' }, { clientRequestId: 'req-00000001', extra: 1 }, { clientRequestId: 'req 0000 0001' }, { clientRequestId: 'req-00000001', datasets: [] }, { clientRequestId: 'req-00000001', datasets: 'fields' }, { clientRequestId: 'req-00000001', datasets: ['groupMemberCounts'] }, { clientRequestId: 'req-00000001', datasets: ['auditLogSummary'] }, { clientRequestId: 'req-00000001', datasets: ['members'] }, { clientRequestId: 'req-00000001', datasets: [7] }])
      expect(await run(m, COLLECT, p, kv), JSON.stringify(p)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await run(m, LIST, { x: 1 }, kv)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); for (const p of [{}, { snapshotId: 'nope' }, { snapshotId: 'snap_0123456789abcdef', x: 1 }, { snapshotId: 'snap_../../x' }]) for (const k of [VERIFY, PREVIEW]) expect(await run(m, k, p, kv)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(kv.touched).toBe(0); expect(j.calls).toEqual([]);
  });
});

describe('collect -> list -> verify with an INJECTED synthetic trust source', () => {
  it('a signed snapshot is stored create-only, listed (claimed provenance only, verified:false) and verified (VERIFIED, key standing, environment, coverage); no person data in storage; restore stays BLOCKED_BY_PERMISSION_DECISION', async () => {
    const kv = new Kv(); const { m, j } = mod(); const d = await collectOk(m, kv);
    expect(d).toMatchObject({ status: 'DONE', provenance: 'SIGNED', environment: 'staging', coverage: { permissionSchemes: 'COMPLETE', projectRoleActors: 'COMPLETE' }, objectsStored: 2, payload: { chunkCount: 1 }, retention: { purgedExpiredSnapshots: 0, ceilingDays: 90 }, personEntriesExcluded: 2, restoreStatus: 'BLOCKED_BY_PERMISSION_DECISION', verified: false });
    expect(j.calls.every((c) => c.startsWith('/rest/api/3/'))).toBe(true); expect(JSON.stringify([...kv.m])).not.toMatch(/SYN_person/);
    const l = (await run(m, LIST, {}, kv)).data; expect(l.snapshots).toEqual([{ snapshotId: d.snapshotId, collectedAtUtc: '2026-12-10T10:00:00Z', digest: d.digest, provenance: 'SIGNED' }]); expect(l.verified).toBe(false);
    const v = (await run(m, VERIFY, { snapshotId: d.snapshotId }, kv, { now: NOW + 3_600_000 })).data;
    expect(v).toMatchObject({ status: 'VERIFIED', verified: true, payloadVerified: true, restoreState: 'ELIGIBLE', payload: { objectsVerified: 2, chunks: 1 }, restoreStatus: 'BLOCKED_BY_PERMISSION_DECISION', evidence: { environment: 'staging', application: 'firsttry-evidence-for-jira', objectsVerified: 2, signerKeyId: C9_KEY.keyId, coverage: { permissionSchemes: 'COMPLETE' } } });
    expect(JSON.stringify(v)).not.toMatch(/team-a|devs/);   // descriptors never leave through the API
  });
  it('replaying the same client request id is refused (create-only) and changes nothing; a different id makes another snapshot', async () => {
    const kv = new Kv(); const { m } = mod(); await collectOk(m, kv); const before = JSON.stringify([...kv.m]); NOW += 1;
    expect(await run(m, COLLECT, { clientRequestId: 'req-00000001', datasets: ['permissionSchemes', 'projectRoleActors'] }, kv)).toMatchObject({ ok: false, code: 'SNAPSHOT_ID_IN_USE' }); expect(JSON.stringify([...kv.m])).toBe(before);
    await collectOk(m, kv, 'req-00000002'); expect((await run(m, LIST, {}, kv)).data.snapshots).toHaveLength(2);
  });
  it('tenant isolation: another tenant lists nothing and cannot verify this tenant\'s snapshot', async () => {
    const kv = new Kv(); const { m } = mod(); const d = await collectOk(m, kv);
    expect((await run(m, LIST, {}, kv, { tenant: 'tenant-B' })).data.snapshots).toEqual([]); expect(await run(m, VERIFY, { snapshotId: d.snapshotId }, kv, { tenant: 'tenant-B' })).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
  });
  it('environment binding: a snapshot collected under staging is refused under a production label and the other way round; the label is part of the signed bytes', async () => {
    const kv = new Kv(); const { m } = mod(); const d = await collectOk(m, kv);
    const prod = (await run(m, VERIFY, { snapshotId: d.snapshotId }, kv, { env: { ...ON, ENTERPRISE_SIGNING_ENVIRONMENT: 'production' } })).data; expect(prod).toMatchObject({ status: 'REFUSED', verified: false }); expect(prod.code).toMatch(/ENVIRONMENT/);
    const hk = [...kv.m.keys()].find((k) => k.endsWith(':h'))!; kv.m.set(hk, { ...(kv.m.get(hk) as object), environment: 'production' });   // an edit of the stored label breaks the digest and the signature
    expect((await run(m, VERIFY, { snapshotId: d.snapshotId }, kv, { env: { ...ON, ENTERPRISE_SIGNING_ENVIRONMENT: 'production' } })).data).toMatchObject({ status: 'REFUSED' });
  });
  it('trust: an untrusted signer, an UNSIGNED snapshot, a later-revoked key, a too-old snapshot and a tampered header are all REFUSED with a code; no trust source configured is NOT_VERIFIED (never VERIFIED)', async () => {
    const kv = new Kv(); const d = await collectOk(mod().m, kv); const id = d.snapshotId; const v = async (trust: SnapshotTrust, o: Parameters<typeof callFor>[2] = {}) => (await run(mod(jira(), trust).m, VERIFY, { snapshotId: id }, kv, o)).data;
    expect(await v({ policy: { ...C9_POLICY, trustedFingerprints: [C9_OTHER_KEY.fingerprint], keyHistory: [c9HistoryEntry(C9_OTHER_KEY)] } })).toMatchObject({ status: 'REFUSED' });
    expect(await v({ policy: { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_KEY, { revokedAtUtc: '2026-12-10T10:30:00Z', revocationReason: 'COMPROMISE_SUSPECTED' })] } }, { now: NOW + 3_600_000 })).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_KEY_LATER_REVOKED' });
    expect(await v(trusted, { now: NOW + 25 * 3_600_000 })).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_TOO_OLD' });
    expect(await v({ policy: null })).toMatchObject({ status: 'NOT_VERIFIED', code: 'TRUST_SOURCE_NOT_CONFIGURED', verified: false });
    expect(await v({ policy: { ...C9_POLICY, trustedFingerprints: [] } })).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_POLICY_INVALID' });
    const kv2 = new Kv(); const u = await collectOk(mod(jira(), { policy: C9_POLICY }).m, kv2, 'req-00000009'); expect(u.provenance).toBe('UNSIGNED_COMPARISON_ONLY'); expect((await run(mod().m, VERIFY, { snapshotId: u.snapshotId }, kv2)).data).toMatchObject({ status: 'REFUSED' });
    const w = await collectOk(mod(jira(), { policy: C9_POLICY, signer: { seedHex: C9_OTHER_SEED, generation: 1 } }).m, kv2, 'req-00000010'); expect((await run(mod().m, VERIFY, { snapshotId: w.snapshotId }, kv2)).data).toMatchObject({ status: 'REFUSED' });   // signed by a key nobody trusts
    const hk = [...kv.m.keys()].find((k) => k.endsWith(':h'))!; const h = kv.m.get(hk) as any; kv.m.set(hk, { ...h, datasets: h.datasets.map((x: any) => (x.datasetId === 'permissionSchemes' ? { ...x, coverage: 'COMPLETE', objectCount: 0, objects: [] } : x)) });
    expect((await run(mod().m, VERIFY, { snapshotId: id }, kv)).data).toMatchObject({ status: 'REFUSED' });
  });
  it('a missing, truncated or altered stored chunk makes verification REFUSED with a typed code and PAYLOAD NOT verified; a header that is not a snapshot is REFUSED with SNAPSHOT_MALFORMED', async () => {
    const kv = new Kv(); const { m } = mod(); const d = await collectOk(m, kv); const ck = [...kv.m.keys()].find((k) => k.includes(':c:'))!; const keep = kv.m.get(ck) as string;
    kv.m.delete(ck); expect((await run(m, VERIFY, { snapshotId: d.snapshotId }, kv)).data).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_PAYLOAD_CHUNK_MISSING', payloadVerified: false, restoreState: 'PAYLOAD_NOT_VERIFIED', verified: false });
    kv.m.set(ck, keep.slice(0, keep.length - 5)); expect((await run(m, VERIFY, { snapshotId: d.snapshotId }, kv)).data).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_PAYLOAD_CHUNK_TRUNCATED', payloadVerified: false });
    kv.m.set(ck, keep.slice(0, 40) + (keep[40] === 'a' ? 'b' : 'a') + keep.slice(41)); expect((await run(m, VERIFY, { snapshotId: d.snapshotId }, kv)).data).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH', payloadVerified: false });
    kv.m.set(ck, keep); expect((await run(m, VERIFY, { snapshotId: d.snapshotId }, kv)).data).toMatchObject({ status: 'VERIFIED' });
    const hk = [...kv.m.keys()].find((k) => k.endsWith(':h'))!; kv.m.set(hk, { junk: true }); expect((await run(m, VERIFY, { snapshotId: d.snapshotId }, kv)).data).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_MALFORMED' });
  });
  it('retention and quota: a collection purges snapshots beyond the 90-day ceiling first, and a tenant at the stored-snapshot quota is refused (SNAPSHOT_STORE_QUOTA_REACHED) instead of growing without bound', async () => {
    const t0 = NOW; const kv = new Kv(); const { m } = mod(); const old = await collectOk(m, kv); NOW += 91 * 86_400_000;
    const d2 = await run(m, COLLECT, { clientRequestId: 'req-00000002', datasets: ['permissionSchemes', 'projectRoleActors'] }, kv); expect(d2.data).toMatchObject({ status: 'DONE', retention: { purgedExpiredSnapshots: 1 } });
    expect([...kv.m.keys()].some((k) => k.includes(old.snapshotId))).toBe(false); expect((await run(m, LIST, {}, kv)).data.snapshots).toHaveLength(1);
    const kv2 = new Kv(); const m2 = mod().m; for (let i = 0; i < MAX_STORED_SNAPSHOTS; i += 1) { NOW += 1000; await collectOk(m2, kv2, `req-${String(1000 + i)}`); }
    expect(await run(m2, COLLECT, { clientRequestId: 'req-99999999', datasets: ['permissionSchemes'] }, kv2)).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_QUOTA_REACHED' });
    NOW = t0;
  });
});

describe('listing entry failure', () => {
  it('a failed listing write is reported (listed:false) and never changes the stored snapshot: it stays verifiable by id, only unlisted', async () => {
    class FlakyIndexKv extends Kv { async set(k: string, v: unknown, o?: { failIfExists?: boolean }) { if (k.includes(':i:')) throw new Error('index down'); return super.set(k, v, o); } }
    const kv = new FlakyIndexKv(); const { m } = mod(); const d = await collectOk(m, kv);
    expect(d.listed).toBe(false); expect((await run(m, LIST, {}, kv)).data.snapshots).toEqual([]);
    expect((await run(m, VERIFY, { snapshotId: d.snapshotId }, kv, { now: NOW + 60_000 })).data).toMatchObject({ status: 'VERIFIED' });
  });
});

describe('honest coverage through the module', () => {
  it('Jira refuses the permission scheme and role reads (403): nothing readable, no snapshot is stored (never an empty COMPLETE one); a partial refusal stores PARTIAL/NOT_PERMITTED coverage', async () => {
    const kv = new Kv(); const { m } = mod(jira({ [PS]: res(403, {}), '/rest/api/3/project/search?startAt=0&maxResults=50': res(403, {}) }));
    expect(await run(m, COLLECT, { clientRequestId: 'req-00000001', datasets: ['permissionSchemes', 'projectRoleActors'] }, kv)).toMatchObject({ ok: false, code: 'NO_DATASET_READABLE' }); expect([...kv.m.keys()]).toEqual([]);
    const kv2 = new Kv(); const r = await run(mod(jira({ [PS]: res(403, {}) })).m, COLLECT, { clientRequestId: 'req-00000001', datasets: ['permissionSchemes', 'projectRoleActors'] }, kv2);
    expect(r.data).toMatchObject({ coverage: { permissionSchemes: 'NOT_PERMITTED', projectRoleActors: 'COMPLETE' }, objectsStored: 1 });
  });
  it('fields without any inventory is UNKNOWN coverage and the Jira transport is not used for it; the default dataset list is exactly the three restore datasets', async () => {
    const kv = new Kv(); const { m, j } = mod(); const r = await run(m, COLLECT, { clientRequestId: 'req-00000001' }, kv);
    expect(r.data.coverage).toEqual({ fields: 'UNKNOWN', permissionSchemes: 'COMPLETE', projectRoleActors: 'COMPLETE' }); expect(j.calls.some((c) => /field/.test(c))).toBe(false);
  });
});

describe('static guards (the module cannot be weakened or turned into a writer without a test failing)', () => {
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const read = (p: string) => strip(readFileSync(join(__dirname, '../../..', p), 'utf8'));
  it('verification goes only through the restore\'s own loadAndVerifySnapshot (refuses later-revoked keys); the historical-recovery checks and any unsigned acceptance are not reachable from the module', () => {
    const src = read('src/resolvers/enterprise/modules/configSnapshots.ts');
    expect(src).toMatch(/loadAndVerifySnapshot\(/); expect(src).not.toMatch(/historicalRecovery|makeKeyStandingCheck|buildSnapshotVerifier|HISTORICAL_CHECKS|allowLaterRevoked/); expect(src).not.toMatch(/restoreEngine|configRestoreEngine|executeRestore|proposeRestore/);
  });
  it('no Jira write is expressible from the adapter, the module or the read port allow-list: GET only, no body, no method other than GET, no Forge import in the adapter', () => {
    for (const p of ['src/infra/enterprise/snapshotJiraSource.ts', 'src/resolvers/enterprise/modules/configSnapshots.ts', 'src/domain/enterprise/writes/snapshotSourceNormalisers.ts']) { const s = read(p); expect(s, p).not.toMatch(/@forge|asUser|asApp|requestJira|method\s*:|POST|PUT|DELETE|fetch\(/); }
    expect(read('src/infra/enterprise/extendedForgePort.ts')).toMatch(/headers: \{ Accept: 'application\/json' \}/); expect(read('src/infra/enterprise/extendedForgePort.ts')).not.toMatch(/method\s*:/);
  });
  it('the production module configures no trust source and no signer, and no key material appears in the module', () => {
    const src = read('src/resolvers/enterprise/modules/configSnapshots.ts'); expect(src).toMatch(/trust: \(\) => \(\{ policy: null \}\)/); expect(src).not.toMatch(/seedHex:\s*['"`]|[0-9a-f]{64}/);
  });
  it('the manifest is unchanged (three scopes) and does not set the collector flag or the signing environment', () => {
    const m = readFileSync(join(__dirname, '../../../manifest.yml'), 'utf8'); expect(m).not.toMatch(/ENTERPRISE_SNAPSHOT_COLLECTOR|ENTERPRISE_SIGNING_ENVIRONMENT/);
    expect(m.slice(m.indexOf('scopes:')).split('\n').filter((l) => /^\s+- (read|write|storage|manage|delete)/.test(l)).map((l) => l.trim())).toEqual(['- read:jira-user', '- read:jira-work', '- storage:app']);
  });
});
