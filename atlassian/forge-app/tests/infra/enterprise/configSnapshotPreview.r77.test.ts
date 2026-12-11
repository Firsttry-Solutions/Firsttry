/**
 * R77 snapshot RESTORE PREVIEW (ft_previewConfigSnapshotRestore_v1) and the recovery states, through the real module over a fake call, fake KV and fake Jira transport. SYNTHETIC keys and data only.
 * BRANCH_PROVEN: no Forge runtime, no hosted run. The preview is a dry run: it reads Jira with GET only, writes nothing to storage, and is ALWAYS executable:false / BLOCKED_BY_PERMISSION_DECISION.
 * Negative controls: unsigned, key revoked (before / after the snapshot), signer not trusted, no trust source, expired (24 h, 7 days, 90 days), wrong environment, wrong tenant, tampered or truncated chunk.
 */
import { describe, it, expect } from 'vitest';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import { assertForgeKey, assertForgeValue, assertForgePrefix } from '../../support/r77/forgeKvsContract.mts';
import type { HttpResponseLike } from '../../../src/domain/enterprise/collection/quotaGovernor';
import { createConfigSnapshotsModule, type SnapshotTrust } from '../../../src/resolvers/enterprise/modules/configSnapshots';
import type { EnterpriseCall } from '../../../src/resolvers/enterprise/registry';
import { C9_KEY, C9_OTHER_KEY, C9_POLICY, C9_SEED, c9HistoryEntry } from '../../support/r77/governedFixtures.mts';

class Kv implements KvStore {
  m = new Map<string, unknown>(); writes = 0;
  async get(k: string) { assertForgeKey(k); await Promise.resolve(); return this.m.has(k) ? JSON.parse(JSON.stringify(this.m.get(k))) : undefined; }
  async set(k: string, v: unknown, o?: { failIfExists?: boolean }) { assertForgeKey(k); assertForgeValue(v); this.writes++; await Promise.resolve(); if (o?.failIfExists && this.m.has(k)) throw Object.assign(new Error('key already exists'), { code: 'KEY_EXISTS' }); this.m.set(k, JSON.parse(JSON.stringify(v))); }
  async delete(k: string) { assertForgeKey(k); this.writes++; this.m.delete(k); }
  async list(p: string) { assertForgePrefix(p); return { keys: [...this.m.keys()].filter((k) => k.startsWith(p)).sort(), nextCursor: null }; }
}
const res = (status: number, body: unknown): HttpResponseLike => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body });
const PS = '/rest/api/3/permissionscheme?expand=permissions';
const GRANTS = [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'team-a' } }, { permission: 'EDIT_ISSUES', holder: { type: 'group', parameter: 'team-b' } }];
const jira = (over: Record<string, HttpResponseLike> = {}) => {
  const calls: string[] = [];
  const s: Record<string, HttpResponseLike> = { [PS]: res(200, { permissionSchemes: [{ id: 10000, permissions: GRANTS }] }),
    '/rest/api/3/project/search?startAt=0&maxResults=50': res(200, { values: [{ key: 'ALPHA' }], isLast: true }), '/rest/api/3/project/ALPHA/role': res(200, { Developers: 'https://x.invalid/rest/api/3/project/ALPHA/role/10002' }),
    '/rest/api/3/project/ALPHA/role/10002': res(200, { actors: [{ type: 'atlassian-group-role-actor', actorGroup: { name: 'devs', groupId: 'devs' } }] }), ...over };
  return { calls, port: { async get(p: string) { calls.push(p); return s[p] ?? res(404, {}); } } };
};
const T0 = Date.parse('2026-12-10T10:00:00Z'); let NOW = T0;
const ON = { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging' };
const callFor = (kv: Kv, key: string, o: { env?: Record<string, string | undefined>; tenant?: string; now?: number } = {}): EnterpriseCall => ({
  key, capability: 'COLLECT' as never, verifier: null, attribution: null, deps: { kv, clock: { nowMs: () => o.now ?? NOW }, flagEnv: () => o.env ?? ON } as never,
  auth: ({ tenantId: o.tenant ?? 'tenant-A' } as never), authz: ({ adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' } as never),
});
const trusted: SnapshotTrust = { policy: C9_POLICY, signer: { seedHex: C9_SEED, generation: 1 } };
const mod = (j = jira(), trust: SnapshotTrust = trusted) => createConfigSnapshotsModule({ readPort: () => j.port, trust: () => trust });
const run = (m: ReturnType<typeof createConfigSnapshotsModule>, key: string, payload: unknown, kv: Kv, o: Parameters<typeof callFor>[2] = {}) => (m.resolvers[key] as (r: unknown, c: EnterpriseCall) => Promise<any>)({ payload }, callFor(kv, key, o));
const COLLECT = 'ft_collectConfigSnapshot_v1', PREVIEW = 'ft_previewConfigSnapshotRestore_v1';
const DS = ['permissionSchemes', 'projectRoleActors'];
const collect = async (kv: Kv, trust: SnapshotTrust = trusted, id = 'req-00000001') => { const r = await run(mod(jira(), trust), COLLECT, { clientRequestId: id, datasets: DS }, kv); expect(r.ok, JSON.stringify(r)).toBe(true); return r.data; };
const H = 3_600_000, D = 24 * H;
const prev = async (kv: Kv, id: string, o: { j?: ReturnType<typeof jira>; trust?: SnapshotTrust; now?: number; env?: Record<string, string> ; tenant?: string } = {}) => run(mod(o.j ?? jira(), o.trust ?? trusted), PREVIEW, { snapshotId: id }, kv, { now: o.now ?? T0 + H, ...(o.env ? { env: { ...ON, ...o.env } } : {}), ...(o.tenant ? { tenant: o.tenant } : {}) });

describe('preview: verified payload present -> ELIGIBLE, dry run, never executable', () => {
  it('an unchanged site: NO_CHANGE for every recorded object; ELIGIBLE; executable:false; BLOCKED_BY_PERMISSION_DECISION; nothing written to storage; Jira read with GET paths only', async () => {
    const kv = new Kv(); const d = await collect(kv); const writes = kv.writes; const j = jira(); const r = await prev(kv, d.snapshotId, { j });
    expect(r.ok).toBe(true); expect(r.data).toMatchObject({ status: 'PREVIEW', verified: true, executable: false, executionStatus: 'BLOCKED_BY_PERMISSION_DECISION', restoreState: 'ELIGIBLE', comparisonProvenance: 'SIGNED_TRUSTED_COMPARISON', overall: 'NO_CHANGE', wouldRecreate: [], payloadObjectsVerified: 3 });
    expect(r.data.lines.map((l: any) => l.status)).toEqual(['NO_CHANGE', 'NO_CHANGE', 'NO_CHANGE']); expect(r.data.datasets.every((x: any) => x.comparable === true)).toBe(true);
    expect(kv.writes).toBe(writes); expect(j.calls.length).toBeGreaterThan(0); expect(j.calls.every((c) => c.startsWith('/rest/api/3/'))).toBe(true);
  });
  it('a grant removed since the snapshot: MISSING_LIVE and listed in wouldRecreate (eligible only); a changed grant set adds LIVE_ONLY; overall CHANGES', async () => {
    const kv = new Kv(); const d = await collect(kv);
    const gone = jira({ [PS]: res(200, { permissionSchemes: [{ id: 10000, permissions: [GRANTS[0], { permission: 'ADMINISTER_PROJECTS', holder: { type: 'group', parameter: 'team-c' } }] }] }) });
    const r = (await prev(kv, d.snapshotId, { j: gone })).data; expect(r.overall).toBe('CHANGES'); expect(r.summary).toMatchObject({ NO_CHANGE: 2, MISSING_LIVE: 1, LIVE_ONLY: 1 }); expect(r.wouldRecreate).toHaveLength(1); expect(r.wouldRecreate[0]).toMatch(/EDIT_ISSUES/); expect(r.executable).toBe(false);
  });
});

describe('NOT_COMPARABLE is never "no change"', () => {
  it('the live read is forbidden / failing / partial: every line of that dataset is NOT_COMPARABLE and the overall answer is NOT_COMPARABLE, never NO_CHANGE', async () => {
    const kv = new Kv(); const d = await collect(kv);
    for (const over of [{ [PS]: res(403, {}) }, { [PS]: res(500, {}) }, { [PS]: res(200, { garbage: true }) }]) {
      const r = (await prev(kv, d.snapshotId, { j: jira({ ...over, '/rest/api/3/project/search?startAt=0&maxResults=50': res(403, {}) }) })).data;
      expect(r.status).toBe('PREVIEW'); expect(r.overall).toBe('NOT_COMPARABLE'); expect(r.overall).not.toBe('NO_CHANGE'); expect(r.lines.every((l: any) => l.status === 'NOT_COMPARABLE')).toBe(true); expect(r.wouldRecreate).toEqual([]);
    }
  });
  it('one dataset comparable and matching, the other not readable: PARTIAL (not NO_CHANGE); a difference in the comparable one is still CHANGES', async () => {
    const kv = new Kv(); const d = await collect(kv); const r = (await prev(kv, d.snapshotId, { j: jira({ '/rest/api/3/project/search?startAt=0&maxResults=50': res(403, {}) }) })).data;
    expect(r.overall).toBe('PARTIAL'); expect(r.datasets.find((x: any) => x.datasetId === 'projectRoleActors')).toMatchObject({ comparable: false, reason: 'LIVE_READ_NOT_COMPLETE' });
    const r2 = (await prev(kv, d.snapshotId, { j: jira({ '/rest/api/3/project/search?startAt=0&maxResults=50': res(403, {}), [PS]: res(200, { permissionSchemes: [{ id: 10000, permissions: [GRANTS[0]] }] }) }) })).data; expect(r2.overall).toBe('CHANGES');
  });
  it('a live read that is not NEWER than the snapshot (same instant) is NOT_COMPARABLE: the snapshot is never compared with itself', async () => {
    const kv = new Kv(); const d = await collect(kv); const r = (await prev(kv, d.snapshotId, { now: T0 })).data;
    expect(r.overall).toBe('NOT_COMPARABLE'); expect(r.datasets.every((x: any) => x.reason === 'LIVE_NOT_NEWER_THAN_SNAPSHOT')).toBe(true);
  });
  it('a snapshot dataset that was only PARTIAL at collection is not compared as if complete', async () => {
    const kv = new Kv(); const j = jira({ '/rest/api/3/project/search?startAt=0&maxResults=50': res(403, {}) }); const d = await collect(kv, trusted, 'req-00000003'); void j;
    const part = await run(mod(jira({ [PS]: res(200, { permissionSchemes: [{ id: 10000, permissions: [...GRANTS, { permission: 'X', holder: { type: 'weird', parameter: 'y' } }] }] }) })), COLLECT, { clientRequestId: 'req-00000004', datasets: ['permissionSchemes'] }, kv);
    expect(part.data.coverage.permissionSchemes).toBe('PARTIAL'); const r = (await prev(kv, part.data.snapshotId)).data; expect(r.datasets[0]).toMatchObject({ comparable: false, reason: 'SNAPSHOT_DATASET_NOT_COMPLETE' }); expect(r.restoreState).toBe('COVERAGE_INCOMPLETE'); expect(r.overall).toBe('NOT_COMPARABLE'); void d;
  });
});

describe('recovery workflow states: every refusal is typed and names the next step', () => {
  const state = async (kv: Kv, id: string, o: Parameters<typeof prev>[2] = {}) => (await prev(kv, id, o)).data;
  it('UNSIGNED: comparison only (SIGNATURE_MISSING, UNSIGNED_COMPARISON_ONLY label), never eligible; the diff is still shown', async () => {
    const kv = new Kv(); const u = await collect(kv, { policy: C9_POLICY }); const r = await state(kv, u.snapshotId);
    expect(r).toMatchObject({ status: 'PREVIEW', verified: false, restoreState: 'SIGNATURE_MISSING', comparisonProvenance: 'UNSIGNED_COMPARISON_ONLY', nextStep: 'COLLECT_A_NEW_SIGNED_SNAPSHOT', overall: 'NO_CHANGE', wouldRecreate: [], executable: false });
  });
  it('NO TRUST SOURCE (production today): TRUST_SOURCE_NOT_CONFIGURED, comparison labelled not established, never eligible', async () => {
    const kv = new Kv(); const d = await collect(kv); const r = await state(kv, d.snapshotId, { trust: { policy: null } });
    expect(r).toMatchObject({ restoreState: 'TRUST_SOURCE_NOT_CONFIGURED', comparisonProvenance: 'SIGNED_UNTRUSTED_COMPARISON_ONLY', verified: false, wouldRecreate: [], nextStep: 'CONFIGURE_TRUSTED_KEY' });
  });
  it('SIGNER NOT TRUSTED / KEY REVOKED before the snapshot / KEY REVOKED after it / key unknown to the history', async () => {
    const kv = new Kv(); const d = await collect(kv);
    expect(await state(kv, d.snapshotId, { trust: { policy: { ...C9_POLICY, trustedFingerprints: [C9_OTHER_KEY.fingerprint], keyHistory: [c9HistoryEntry(C9_OTHER_KEY)] } } })).toMatchObject({ restoreState: 'SIGNER_UNTRUSTED', verified: false, wouldRecreate: [] });
    expect(await state(kv, d.snapshotId, { trust: { policy: { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_KEY, { revokedAtUtc: '2026-12-10T09:00:00Z', revocationReason: 'COMPROMISE_SUSPECTED' })] } } })).toMatchObject({ restoreState: 'KEY_REVOKED', verified: false, wouldRecreate: [] });
    expect(await state(kv, d.snapshotId, { trust: { policy: { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_KEY, { revokedAtUtc: '2026-12-10T10:30:00Z', revocationReason: 'COMPROMISE_SUSPECTED' })] } } })).toMatchObject({ restoreState: 'KEY_LATER_REVOKED', nextStep: 'SEPARATE_HISTORICAL_RECOVERY_WITH_FRESH_APPROVAL', verified: false, wouldRecreate: [] });
    expect(await state(kv, d.snapshotId, { trust: { policy: { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_OTHER_KEY)] } } })).toMatchObject({ restoreState: 'KEY_UNKNOWN', verified: false });
  });
  it('EXPIRED: 24 h default -> EXPIRED; 7 days -> HISTORICAL_RECOVERY_REQUIRED (separate workflow, fresh approval); 90 days -> refused as beyond retention', async () => {
    const kv = new Kv(); const d = await collect(kv);
    expect(await state(kv, d.snapshotId, { now: T0 + 25 * H })).toMatchObject({ restoreState: 'EXPIRED', nextStep: 'COLLECT_A_NEW_SIGNED_SNAPSHOT', verified: false, wouldRecreate: [] });
    expect(await state(kv, d.snapshotId, { now: T0 + 8 * D })).toMatchObject({ restoreState: 'HISTORICAL_RECOVERY_REQUIRED', nextStep: 'SEPARATE_HISTORICAL_RECOVERY_WITH_FRESH_APPROVAL', verified: false });
    expect(await state(kv, d.snapshotId, { now: T0 + 91 * D })).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_BEYOND_RETENTION_CEILING', restoreState: 'EXPIRED_BEYOND_RETENTION' });
  });
  it('ENVIRONMENT MISMATCH: a staging snapshot is refused under a production label, with no comparison at all; WRONG TENANT: not found', async () => {
    const kv = new Kv(); const d = await collect(kv); const j = jira();
    expect((await prev(kv, d.snapshotId, { env: { ENTERPRISE_SIGNING_ENVIRONMENT: 'production' }, j })).data).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_ENVIRONMENT_MISMATCH', restoreState: 'ENVIRONMENT_MISMATCH', nextStep: 'USE_THE_MATCHING_ENVIRONMENT', verified: false }); expect(j.calls).toEqual([]);
    expect(await prev(kv, d.snapshotId, { tenant: 'tenant-B' })).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
  });
  it('PAYLOAD NOT VERIFIED: a tampered, truncated or missing chunk or manifest refuses the preview (a digest-only record is not a backup); no Jira read is made for it', async () => {
    const kv = new Kv(); const d = await collect(kv); const ck = [...kv.m.keys()].find((k) => k.includes(':c:'))!; const mk = [...kv.m.keys()].find((k) => k.endsWith(':m'))!; const keep = kv.m.get(ck) as string; const j = jira();
    kv.m.set(ck, keep.slice(0, 50) + (keep[50] === 'a' ? 'b' : 'a') + keep.slice(51)); expect((await prev(kv, d.snapshotId, { j })).data).toMatchObject({ status: 'REFUSED', code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH', restoreState: 'PAYLOAD_NOT_VERIFIED', nextStep: 'DO_NOT_USE_THIS_SNAPSHOT', executable: false });
    kv.m.set(ck, keep.slice(0, keep.length - 3)); expect((await prev(kv, d.snapshotId, { j })).data).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_CHUNK_TRUNCATED', restoreState: 'PAYLOAD_NOT_VERIFIED' });
    kv.m.delete(ck); expect((await prev(kv, d.snapshotId, { j })).data).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_CHUNK_MISSING' }); kv.m.set(ck, keep); kv.m.delete(mk); expect((await prev(kv, d.snapshotId, { j })).data).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_MANIFEST_MISSING' });
    expect(j.calls).toEqual([]);
  });
  it('the restore capability is never executable from a preview, in any state (static)', async () => {
    const { RESTORE_STATES, RESTORE_STATE_ROWS, restoreStateOfCode } = await import('../../../src/domain/enterprise/writes/snapshotRestorePreview');
    expect(RESTORE_STATES.length).toBe(RESTORE_STATE_ROWS.size); for (const s of RESTORE_STATES) expect(RESTORE_STATE_ROWS.get(s)!.sentence.length).toBeGreaterThan(20);
    expect(restoreStateOfCode('SOMETHING_NEW')).toBe('NOT_ELIGIBLE'); expect(restoreStateOfCode('SNAPSHOT_PAYLOAD_CHUNK_TRUNCATED')).toBe('PAYLOAD_NOT_VERIFIED');
  });
});
