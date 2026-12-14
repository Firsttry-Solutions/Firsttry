/**
 * OPS-LICENCE in the COMPOSED non-production product (R77): the licence review is wired by the REAL composeOpsWiring behind its own default-OFF flag and answers from REAL committed collection runs
 * (published through the real publication service into the one KV; the earlier journey test replaced `utilisationReview`, this one does not). Account status is not activity, activity is not a billable seat and
 * identification is not a saving: the report says MEASURED counts only. SYNTHETIC data; LOCAL_PROVEN only, no hosted claim.
 */
import { describe, it, expect } from 'vitest';
import { composeOpsWiring } from '../../../variants/ops-composed/compose';
import { opsLicenceModule, UNSUPPORTED } from '../../../src/resolvers/enterprise/modules/opsLicence';
import { publishDatasets } from '../../../src/domain/enterprise/publication';
import { buildChunks, buildManifest, deriveDatasetId, startJob } from '../../../src/domain/enterprise/shardedEvidence';
import { NO_ACTOR } from '../../../src/domain/enterprise/actorRef';
import { memoryKv } from '../../support/r77/journeyWorld.mts';
import { SyntheticJira } from '../../support/r77/syntheticJira.mts';
import { AuditSink, actorOf } from '../../support/r77/writeFakes.mts';
import { extendedDatasetKey } from '../../../src/domain/enterprise/storageKeys';
import { kvChainPort } from '../../__mocks__/publication-harness';

const FLAG = 'ENTERPRISE_OPS_LICENCE';
const cov = { state: 'COMPLETE', reason: null, basis: 'B' } as any;
type Acc = { accountType: string; active: boolean };
const accounts = (active: number, inactive: number, other = 0): Acc[] => [
  ...Array.from({ length: active }, () => ({ accountType: 'atlassian', active: true })), ...Array.from({ length: inactive }, () => ({ accountType: 'atlassian', active: false })), ...Array.from({ length: other }, () => ({ accountType: 'app', active: false }))];

function world(flagOn: boolean) {
  const jira = new SyntheticJira(); const kv = memoryKv(); const audit = new AuditSink(); const clock = { t: Date.parse('2026-12-14T10:00:00Z') };
  const env: Record<string, string | undefined> = flagOn ? { [FLAG]: 'true' } : {};
  const wired = composeOpsWiring({ kv, env: () => env, transport: jira as never, removalTransport: jira as never, nowMs: () => clock.t });
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) }, ...wired } } as any);
  const invoke = async (k: string, p: Record<string, unknown> = {}, who = 1): Promise<any> => { clock.t += 1000; return (opsLicenceModule.resolvers as Record<string, (r: unknown, c: unknown) => Promise<any>>)[`ft_opsLicence${k}_v1`]({ payload: p }, call(who)); };
  /** commit a REAL run (job, manifests, chunks, run manifest, chain) holding an accounts dataset */
  let n = 0;
  const commit = async (items: Acc[], state: 'COMPLETE' | 'PARTIAL' = 'COMPLETE') => {
    n++; const jobId = `job_lic${String(n).padStart(5, '0')}`; const snapshotId = String(1764583200000 + n * 3_600_000); const at = new Date(Date.parse('2026-12-09T10:00:00Z') + n * 3_600_000).toISOString();
    const identity = { datasetId: deriveDatasetId(snapshotId, 'accounts'), datasetKind: 'accounts', schemaVersion: 'ecl.dataset@1' } as any;
    const b = buildChunks(identity, items); if (!b.ok) throw new Error(b.errors.join());
    const m = buildManifest({ dataset: identity, collectionContext: 'ADMIN_INITIATED', coverage: { ...cov, state }, jobId, createdAtUtc: at, chunkRefs: b.chunks.map((c) => c.ref) }); if (!m.ok) throw new Error(m.errors.join());
    const j = startJob({ jobId, createdAtUtc: at, expectedDatasets: ['accounts'] }); if (!j.ok) throw new Error(j.errors.join());
    const r = await publishDatasets({ snapshotId, job: j.value, datasets: [{ chunks: b.chunks, manifest: m.value }] }, { kv, fence: { token: 1, check: async () => true }, chain: kvChainPort(kv), clock: { nowMs: () => clock.t }, actor: NO_ACTOR });
    expect(r.status, JSON.stringify(r)).toBe('COMMITTED');
  };
  return { jira, kv, invoke, commit, audit };
}

describe('ops-licence is wired by the composed product, default OFF', () => {
  it('flag off: the composition does not wire it and every key answers ENTERPRISE_ADAPTER_NOT_WIRED', async () => {
    const w = world(false); await w.commit(accounts(7, 3));
    for (const k of ['Report', 'Queue', 'Get', 'Decide']) expect(await w.invoke(k, k === 'Decide' ? { recId: 'rec_' + '0'.repeat(32), decision: 'REVIEWED' } : {}), k).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' });
  });
  it('flag is exactly "true": anything else leaves it unwired', async () => {
    for (const v of ['1', 'TRUE', 'yes', '']) { const w = world(false); (w as any); const jira = new SyntheticJira(); const env = { [FLAG]: v }; const slots = composeOpsWiring({ kv: memoryKv(), env: () => env, transport: jira as never, removalTransport: jira as never, nowMs: () => 0 }); expect((slots as any).opsLicence, v).toBeUndefined(); }
  });
});

describe('ops-licence over REAL committed runs (no seam replaced)', () => {
  it('Report measures the newest committed run: account status counts only; no activity, no billable seat, no saving', async () => {
    const w = world(true); await w.commit(accounts(8, 2)); await w.commit(accounts(6, 4, 1));
    const r = await w.invoke('Report'); expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(r.data.report.status).toBe('MEASURED'); expect(r.data.report.accounts).toMatchObject({ total: 11, inactive: 5 });
    expect(r.data.report.savings).toMatchObject({ realised: 'NONE_CLAIMED', potential: 'NOT_COMPUTED' }); expect(r.data.unsupported).toEqual(UNSUPPORTED);
    expect(w.jira.posts).toHaveLength(0); expect(w.jira.deletes).toHaveLength(0);
  });
  it('no committed run: NOT_AVAILABLE and Queue refuses (nothing is invented from the absence of data)', async () => {
    const w = world(true); expect((await w.invoke('Report')).data.report.status).toBe('NOT_AVAILABLE'); expect(await w.invoke('Queue')).toMatchObject({ ok: false, code: 'NOT_MEASURED' });
  });
  it('Queue -> second administrator Decide, from the real measurement; nothing executes and the proposer cannot decide', async () => {
    const w = world(true); await w.commit(accounts(7, 3));
    const q = await w.invoke('Queue', {}, 1); expect(q.ok, JSON.stringify(q)).toBe(true); expect(q.data).toMatchObject({ status: 'QUEUED', executable: false });
    expect((await w.invoke('Queue', {}, 1)).data.status).toBe('ALREADY_QUEUED');
    const id = q.data.recommendation.recId; expect((await w.invoke('Decide', { recId: id, decision: 'REVIEWED' }, 1)).ok).toBe(false);
    const d = await w.invoke('Decide', { recId: id, decision: 'REVIEWED' }, 2); expect(d.ok, JSON.stringify(d)).toBe(true); expect(d.data.executable).toBe(false);
    expect(w.jira.posts).toHaveLength(0); expect(w.jira.deletes).toHaveLength(0);
  });
  it('a PARTIAL run is reported as not complete: its inactive count is never presented as the tenant total', async () => {
    const w = world(true); await w.commit(accounts(5, 2), 'PARTIAL'); const r = await w.invoke('Report'); expect(r.ok).toBe(true); expect(r.data.report).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'NO_COMPLETE_ACCOUNT_COLLECTION', accounts: null, seats: { state: 'NOT_AVAILABLE' }, activity: { state: 'UNKNOWN' }, savings: { realised: 'NONE_CLAIMED' } });
    expect(await w.invoke('Queue')).toMatchObject({ ok: false });   // nothing is queued from an incomplete collection
  });
});

describe('seat figures (stored licence dataset) stay separate from account status and never become a saving', () => {
  const store = (w: ReturnType<typeof world>, state: string, items: unknown[]) => w.kv.set(extendedDatasetKey('licence'), { schema: 'ft.extended-dataset@1', collectedAtUtc: '2026-12-13T10:00:00Z', result: { id: 'licence', state, items } });
  it('a COMPLETE licence dataset shows seats, users and unassigned seats per role; unlimited seats have no unassigned figure; a saving is still NOT computed', async () => {
    const w = world(true); await w.commit(accounts(40, 10));
    await store(w, 'COMPLETE', [{ i: 'jira-software', n: 'Jira Software', a: 50, b: 60, c: null }, { i: 'jira-core', n: 'Jira Core', a: 5, b: null, c: 'UNLIMITED' }]);
    const r = await w.invoke('Report'); expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(r.data.report.seats).toMatchObject({ basis: 'SEAT_FIGURES', state: 'COMPLETE' });
    expect(r.data.report.seats.roles).toEqual(expect.arrayContaining([{ role: 'jira-software', users: 50, seats: 60, unlimited: false, unassignedSeats: 10 }, { role: 'jira-core', users: 5, seats: null, unlimited: true, unassignedSeats: null }]));
    expect(r.data.report.accounts).toMatchObject({ inactive: 10 }); expect(r.data.report.savings).toMatchObject({ realised: 'NONE_CLAIMED', potential: 'NOT_COMPUTED' });
  });
  it('a PARTIAL or unreadable licence dataset is NOT_AVAILABLE for seats; the account measurement is unaffected', async () => {
    const w = world(true); await w.commit(accounts(40, 10)); await store(w, 'PARTIAL', [{ i: 'jira-software', n: 'Jira Software', a: 50, b: 60, c: null }]);
    const r = await w.invoke('Report'); expect(r.data.report.seats).toMatchObject({ state: 'NOT_AVAILABLE', roles: [] }); expect(r.data.report.accounts).toMatchObject({ inactive: 10 });
    await w.kv.set(extendedDatasetKey('licence'), { schema: 'junk' }); expect((await w.invoke('Report')).data.report.seats).toMatchObject({ state: 'NOT_AVAILABLE' });
  });
});
