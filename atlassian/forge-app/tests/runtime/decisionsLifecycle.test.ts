/** R66 D: exception expiry, verified outcomes over real snapshots, regression reopen, sign-off, kill/resume, deletion enumeration. */
// S1b test-integrity: ISOLATED DOWNSTREAM-FLOW test (see tests/ci/authoritySimulationIsExplicit.test.ts): established evidence authority is simulated explicitly for the lifecycle flow.
(globalThis as { __FT_SIMULATE_ESTABLISHED_AUTHORITY__?: boolean }).__FT_SIMULATE_ESTABLISHED_AUTHORITY__ = true;
import { describe, it, expect } from 'vitest';
import { createWorld, kvsModuleOf } from '../support/scale/index.mts';
import { newDecisionsWorld, actorOf, DAY, baseKey, candKey, snapshot, BOTH, INV, T0, type DW } from '../support/runtime/decisionsWorld.mts';
import { adminCtx } from '../__mocks__/campaign-fixtures';
import { InMemoryGovernanceStore, loadLedger, payloadOf, type ExceptionPayload } from '../../src/domain/enterprise/decisions';
import { createForgeGovernanceStore } from '../../src/infra/enterprise/governanceStore';
import { expireDueExceptions, reevaluateAfterCollection } from '../../src/resolvers/enterprise/modules/decisions';
import { createCampaignSignoffPort } from '../../src/infra/enterprise/decisionPorts';
import { familyForKey, DELETION_COVERAGE } from '../../src/domain/enterprise/storageKeys';
import { enumerateInstallationKeys, ttlAssignment } from '../../src/domain/enterprise/runKeys';

const iso = (ms: number) => new Date(ms).toISOString();
const FORGE_CFG = { entityName: 'ftjob', versionAttribute: 'seq', valueAttribute: 'record' };
async function ready(opts: Record<string, unknown> = {}) {
  const w = await newDecisionsWorld(opts);
  const ids: string[] = [];
  for (const proj of ['10001', '10002']) {
    const id = w.itemId('FINDING_ON_PROJECT', proj); ids.push(id);
    await w.cw.svc.assignItem(adminCtx(), w.seeded.id, id, { requestId: `assign-req-${proj}`, assignee: { kind: 'ACTOR', ref: actorOf('alice').ref as string }, expectedSeq: 1 });
  }
  return { w, id: ids[0], id2: ids[1] };
}
const FIND: Record<string, [string, string]> = { '10001': ['PUBLIC_PROJECT_ACCESS', 'K10001'], '10002': ['ANY_LOGGED_IN_BROWSE', 'K10002'] };
async function grant(w: DW, id: string, proj = '10001', days = 30) {
  const over = { findingId: FIND[proj][0], projectId: proj, proposedExpiresAtUtc: iso(w.t.now + 60 * DAY) };
  const d: any = await w.decide('alice', id, over); d.__id = id;
  const a: any = await w.approve('bob', d);
  const e: any = await w.call('ft_createException_v1', 'carol', { reviewItemId: id, decisionRecordId: d.data.primaryRecordId, approvalRecordId: a.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: iso(w.t.now + days * DAY), reviewByUtc: iso(w.t.now + 10 * DAY) });
  expect(e.ok).toBe(true);
  return { d, a, e };
}
const records = async (w: DW, id: string) => { const l = await loadLedger(w.store, { kind: 'ITEM', id }); if (l.status !== 'OK') throw new Error(l.code); return l.ledger.records; };
const expiries = async (w: DW, id: string) => (await records(w, id)).filter((r) => r.kind === 'EXCEPTION' && payloadOf<ExceptionPayload>(r).revokeReasonCode === 'EXCEPTION_EXPIRED').length;

describe('exception expiry', () => {
  it('an expired exception with an open risk is ACCEPTED_EXPIRED_OPEN before and after the sweep; the sweep appends exactly one EXPIRED record, replay appends none', async () => {
    const { w, id } = await ready();
    const { e } = await grant(w, id);
    w.t.now += 31 * DAY;
    const before = await w.call('ft_getItemStatus_v1', 'alice', { reviewItemId: id });
    expect(before.data).toMatchObject({ riskStatus: 'RISK_ACCEPTED_EXPIRED_OPEN', exception: { lifecycle: 'EXPIRED' } });
    expect((await w.call('ft_getExceptionRegister_v1', 'alice', {})).data.page.items.find((r: any) => r.reviewItemId === id)).toMatchObject({ state: 'ACCEPTED_EXPIRED_OPEN', expiredBySystem: false });
    const s1 = await expireDueExceptions(w.deps as any, w.t.now);
    expect(s1.applied).toHaveLength(1); expect(s1.triggers[0]).toMatchObject({ kind: 'EXCEPTION_EXPIRED', detail: ['RISK_ACCEPTED_EXPIRED_OPEN'] });
    expect(s1.audit[0]).toMatchObject({ kind: 'EXCEPTION_EXPIRE_SYSTEM', outcome: 'ALLOWED' });
    const keys = (w.store as InMemoryGovernanceStore).keys().length;
    const s2 = await expireDueExceptions(w.deps as any, w.t.now);
    expect(s2.applied).toHaveLength(0); expect(s2.alreadyApplied).toBe(1);
    expect((w.store as InMemoryGovernanceStore).keys().length).toBe(keys);
    expect(await expiries(w, id)).toBe(1);
    const after = await w.call('ft_getItemStatus_v1', 'alice', { reviewItemId: id });
    expect(after.data).toMatchObject({ riskStatus: 'RISK_ACCEPTED_EXPIRED_OPEN', exception: { lifecycle: 'EXPIRED' } });
    expect((await w.call('ft_getExceptionRegister_v1', 'alice', {})).data.page.items.find((r: any) => r.reviewItemId === id)).toMatchObject({ state: 'ACCEPTED_EXPIRED_OPEN', expiredBySystem: true });
    // the original record is untouched (history only grows)
    expect((await records(w, id)).find((r) => r.recordId === e.data.primaryRecordId)).toBeTruthy();
    // renewal = a NEW superseding record, after a new approved decision
    const lv: any = await loadLedger(w.store, { kind: 'ITEM', id }); w.versions.set(id, lv.ledger.version);   // the system sweep advanced the head: a client re-reads the version
    const d2: any = await w.decide('alice', id, { proposedExpiresAtUtc: iso(w.t.now + 30 * DAY) }); if (!d2.ok) throw new Error(JSON.stringify(d2)); d2.__id = id; const a2: any = await w.approve('bob', d2);
    const exp = (await records(w, id)).filter((r) => r.kind === 'EXCEPTION').pop()!;
    const ren: any = await w.call('ft_renewException_v1', 'carol', { reviewItemId: id, decisionRecordId: d2.data.primaryRecordId, approvalRecordId: a2.data.primaryRecordId, justification: 'Renewed for one further period.', expiresAtUtc: iso(w.t.now + 30 * DAY), reviewByUtc: iso(w.t.now + 10 * DAY), renewsExceptionRecordId: exp.recordId });
    expect(ren.ok).toBe(true);
    const row = (await w.call('ft_getExceptionRegister_v1', 'alice', {})).data.page.items.find((r: any) => r.reviewItemId === id);
    expect(row).toMatchObject({ state: 'ACTIVE', renewalCount: 1 });
  });
  it('concurrent sweeps write the EXPIRED record exactly once; an exception not yet due is untouched', async () => {
    const { w, id, id2 } = await ready();
    await grant(w, id, '10001', 30); await grant(w, id2, '10002', 60);
    w.t.now += 31 * DAY;
    const [a, b] = await Promise.all([expireDueExceptions(w.deps as any, w.t.now), expireDueExceptions(w.deps as any, w.t.now)]);
    expect(a.applied.length + b.applied.length).toBe(1);
    expect(await expiries(w, id)).toBe(1); expect(await expiries(w, id2)).toBe(0);
  });
});

describe('verified outcomes over the real stored snapshots', () => {
  async function planned() {
    const r = await ready(); const { w, id } = r;
    expect((await w.decide('alice', id, { outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: undefined })).ok).toBe(true);
    expect((await w.call('ft_saveRemediation_v1', 'dave', { reviewItemId: id, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: iso(w.t.now + 30 * DAY), priority: 'HIGH', instructionsKey: 'remediation.public.v1' })).ok).toBe(true);
    return r;
  }
  const verify = (w: DW, id: string, snap = candKey()) => w.call('ft_submitVerification_v1', 'erin', { reviewItemId: id, candidateSnapshotId: snap });
  const outcome = async (w: DW, id: string) => (await w.call('ft_queryHistory_v1', 'dave', { reviewItemId: id, limit: 100 })).data.items.filter((x: any) => x.kind === 'VERIFICATION').pop().summary;
  const cases: Array<[string, (w: DW) => void, string]> = [
    ['missing evidence', () => undefined, 'EVIDENCE_MISSING'],
    ['legacy evidence', (w) => w.kv.map.set(candKey(), snapshot('b', '2026-12-06T09:00:00.000Z', [], { collection: { collectedAtUtc: '2026-12-06T09:00:00.000Z' } })), 'EVIDENCE_LEGACY'],
    ['S1b: a FAILED permission-scheme read (an authority or permission failure) is never a clean state and never a verified denial', (w) => w.kv.map.set(candKey(), snapshot('b', '2026-12-06T09:00:00.000Z', [], { collection: { collectedAtUtc: '2026-12-06T09:00:00.000Z', coverage: { version: 1, overall: 'FAILED', accounts: { state: 'COMPLETE' }, projects: { state: 'COMPLETE', basis: 'X' }, projectSchemeMapping: { state: 'COMPLETE' }, projectRoles: { state: 'COMPLETE' }, permissionSchemes: { state: 'FAILED' } } } })), 'DATASET_NOT_COMPLETE_PERMISSION_SCHEMES'],
    ['partial evidence', (w) => w.kv.map.set(candKey(), snapshot('b', '2026-12-06T09:00:00.000Z', [], { collection: { collectedAtUtc: '2026-12-06T09:00:00.000Z', coverage: { version: 1, overall: 'PARTIAL', accounts: { state: 'COMPLETE' }, projects: { state: 'COMPLETE', basis: 'X' }, projectSchemeMapping: { state: 'COMPLETE' }, projectRoles: { state: 'PARTIAL' }, permissionSchemes: { state: 'COMPLETE' } } } })), 'DATASET_NOT_COMPLETE_PROJECT_ROLES'],
    ['truncated history', (w) => { w.kv.map.set(candKey(), snapshot('b', '2026-12-06T09:00:00.000Z', [])); w.kv.map.set('ft:snapshot:index:v1', { entries: [{ snapshotId: candKey(), findingKeys: [], findingKeysTruncated: true }] }); }, 'EVIDENCE_TRUNCATED'],
    ['stale evidence', (w) => { w.kv.map.set(candKey(), snapshot('b', '2026-12-06T09:00:00.000Z', [])); w.t.now += 3 * DAY; }, 'EVIDENCE_STALE'],
    ['unchanged evidence (a copy of the baseline)', (w) => w.kv.map.set(candKey(), JSON.parse(JSON.stringify(w.kv.map.get(baseKey)))), 'EVIDENCE_NOT_AFTER_OBSERVATION'],
    ['corrupted evidence (content changed, recorded hash kept)', (w) => { const c: any = snapshot('b', '2026-12-06T09:00:00.000Z', [['ANY_LOGGED_IN_BROWSE', 'K10002']]); c.accessGrants.findings = []; w.kv.map.set(candKey(), c); }, 'EVIDENCE_INACCESSIBLE'],
    ['lost visibility (the item project is no longer in the inventory)', (w) => w.kv.map.set(candKey(), snapshot('b', '2026-12-06T09:00:00.000Z', [['ANY_LOGGED_IN_BROWSE', 'K10002']], { projectInventory: INV.filter((p) => p.id !== '10001'), accessGrants: { status: 'EVALUATED', projects: [{ key: 'K10002' }, { key: 'K10003' }], findings: [{ id: 'ANY_LOGGED_IN_BROWSE', severity: 'HIGH', appliesTo: ['K10002'] }] } })), 'PROJECT_NOT_VISIBLE'],
    ['non-comparable evidence (a dataset of the candidate is UNKNOWN)', (w) => w.kv.map.set(candKey(), snapshot('b', '2026-12-06T09:00:00.000Z', [['ANY_LOGGED_IN_BROWSE', 'K10002']], { collection: { collectedAtUtc: '2026-12-06T09:00:00.000Z', coverage: { version: 1, overall: 'PARTIAL', accounts: { state: 'COMPLETE' }, projects: { state: 'COMPLETE', basis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID' }, projectSchemeMapping: { state: 'PARTIAL' }, projectRoles: { state: 'COMPLETE' }, permissionSchemes: { state: 'COMPLETE' } } } })), 'DATASET_NOT_COMPLETE_PROJECT_SCHEME_MAPPING'],
  ];
  for (const [name, setup, code] of cases) it(`${name}: NOT_VERIFIABLE with reasons, remediation is not marked verified`, async () => {
    const { w, id } = await planned(); setup(w);
    const r: any = await verify(w, id); expect(r.ok).toBe(true);
    const s = await outcome(w, id); expect(s.outcome).toBe('NOT_VERIFIABLE'); expect(s.reasonCodes).toContain(code);
    expect((await w.call('ft_listRemediation_v1', 'dave', {})).data.page.items[0].storedStatus).toBe('OPEN');
    expect((await w.call('ft_getItemStatus_v1', 'dave', { reviewItemId: id })).data.riskStatus, 'no false resolution').not.toBe('RESOLVED_VERIFIED');
  });
  it('fresh, complete, identity-matched evidence with the finding gone is VERIFIED; the remediation becomes VERIFIED in the same transaction', async () => {
    const { w, id } = await planned();
    w.kv.map.set(candKey(), snapshot('b', '2026-12-06T09:00:00.000Z', [['ANY_LOGGED_IN_BROWSE', 'K10002']]));
    const r: any = await verify(w, id); expect(r.data.records.map((x: any) => x.kind)).toEqual(['VERIFICATION', 'REMEDIATION']);
    expect((await w.call('ft_getItemStatus_v1', 'dave', { reviewItemId: id })).data).toMatchObject({ riskStatus: 'RESOLVED_VERIFIED', remediation: { state: 'VERIFIED' } });
  });
  it('regression: a later committed collection that shows the risk again appends REGRESSED and reopens the remediation, once per run; insufficient evidence only signals', async () => {
    const { w, id } = await planned();
    w.kv.map.set(candKey(), snapshot('b', '2026-12-06T09:00:00.000Z', [['ANY_LOGGED_IN_BROWSE', 'K10002']]));
    await verify(w, id);
    w.t.now += 2 * 3_600_000;
    const k2 = candKey(T0 + 3_600_000);
    const partial = snapshot('c', iso(T0 + 3_600_000), BOTH, { collection: { collectedAtUtc: iso(T0 + 3_600_000), coverage: { version: 1, overall: 'PARTIAL', accounts: { state: 'COMPLETE' }, projects: { state: 'PARTIAL', basis: 'X' }, projectSchemeMapping: { state: 'COMPLETE' }, projectRoles: { state: 'COMPLETE' }, permissionSchemes: { state: 'COMPLETE' } } } });
    w.kv.map.set(k2, partial);
    const run = { runId: 'run-00000001', snapshotId: k2, createdAtUtc: iso(T0 + 3_600_000), collectionContext: 'SCHEDULED_APP' as const };
    const sig = await reevaluateAfterCollection(w.deps as any, run);
    expect(sig.applied).toHaveLength(0); expect(sig.triggers[0]).toMatchObject({ kind: 'POSSIBLE_REGRESSION_EVIDENCE_INSUFFICIENT' });
    const k3 = candKey(T0 + 2 * 3_600_000 - 60_000);
    w.kv.map.set(k3, snapshot('d', iso(T0 + 7_100_000), BOTH));
    const run3 = { runId: 'run-00000002', snapshotId: k3, createdAtUtc: iso(T0 + 7_100_000), collectionContext: 'ADMIN_INITIATED' as const };
    const r = await reevaluateAfterCollection(w.deps as any, run3);
    expect(r.applied).toHaveLength(1); expect(r.triggers.map((t) => t.kind)).toEqual(['VERIFICATION_REGRESSED']);
    const keys = (w.store as InMemoryGovernanceStore).keys().length;
    expect((await reevaluateAfterCollection(w.deps as any, run3)).applied).toHaveLength(0);
    expect((w.store as InMemoryGovernanceStore).keys().length).toBe(keys);
    const st = await w.call('ft_getItemStatus_v1', 'dave', { reviewItemId: id });
    expect(st.data).toMatchObject({ remediation: { state: 'OPEN' }, verification: { outcome: 'REGRESSED' } }); expect(st.data.riskStatus).not.toBe('RESOLVED_VERIFIED');
  });
  it('accepted risk stays distinct from resolved: a vanished condition is only signalled, nothing is written', async () => {
    const { w, id } = await ready(); await grant(w, id);
    w.t.now += 2 * 3_600_000; const k = candKey(T0 + 3_600_000);
    w.kv.map.set(k, snapshot('e', iso(T0 + 3_600_000), [['ANY_LOGGED_IN_BROWSE', 'K10002']]));
    const keys = (w.store as InMemoryGovernanceStore).keys().length;
    const r = await reevaluateAfterCollection(w.deps as any, { runId: 'run-00000003', snapshotId: k, createdAtUtc: iso(T0), collectionContext: 'ADMIN_INITIATED' });
    expect(r.triggers.map((t) => t.kind)).toEqual(['ACCEPTED_RISK_CONDITION_ABSENT']);
    expect((w.store as InMemoryGovernanceStore).keys().length).toBe(keys);
    expect((await w.call('ft_getItemStatus_v1', 'alice', { reviewItemId: id })).data.riskStatus).toBe('RISK_ACCEPTED_ACTIVE');
  });
});

describe('campaign sign-off', () => {
  it('a campaign reviewer cannot sign off the campaign; a different actor can, with the SEPARATED flag', async () => {
    const { w } = await ready();
    await w.cw.svc.transitionCampaign(adminCtx(), w.seeded.id, { toStatus: 'CLOSING', reasonCode: 'CLOSE_REQUESTED', requestId: 'close-req-001', expectedVersion: 2 });
    const view = await createCampaignSignoffPort(w.cw.kv, w.store, w.cw.rig.writer).getCampaignSignoff(w.seeded.id);
    expect(view!.state).toBe('OPEN_FOR_SIGNOFF');
    const req = { subjectKind: 'CAMPAIGN', subjectId: w.seeded.id, targetRecordId: w.seeded.id, targetContentHash: view!.contentHash, outcome: 'APPROVED' };
    expect((await w.call('ft_recordApproval_v1', 'alice', req)).ok).toBe(false);
    const ok = await w.call('ft_recordApproval_v1', 'bob', req); expect(ok.ok).toBe(true);
    expect((await w.call('ft_queryHistory_v1', 'bob', { reviewItemId: 'rvw_' + '0'.repeat(32) })).data.total).toBe(0);
  });
});

describe('kill at every write, then resume', () => {
  const forgeWorld = async () => {
    const fw = createWorld({ tenant: 'small', autoDrive: true });
    const m = kvsModuleOf(() => fw.kvs) as any;
    const store = createForgeGovernanceStore({ kvs: m.kvs, Filter: m.Filter, FilterConditions: m.FilterConditions }, FORGE_CFG);
    const r = await ready({ store });
    return { fw, ...r };
  };
  const decisionReq = (id: string) => ({ reviewItemId: id, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'DEFER', justification: 'Waiting for the owner to respond.', expectedEvidenceContentHash: 'a'.repeat(64), expectedHeadVersion: 0, idempotencyKey: 'kill-key-0001' });
  for (const mode of ['killBeforeWrite', 'killAfterWrite'] as const) it(`decision: ${mode}(1) then resume with the same key`, async () => {
    const { fw, w, id } = await forgeWorld();
    (fw.faults as any)[mode](1);
    const killed = await fw.runUi(() => w.call('ft_recordDecision_v1', 'alice', decisionReq(id), { raw: true }));
    expect(killed.status).toBe('KILLED_FAULT'); expect(fw.faults.unfired()).toEqual([]);
    fw.faults.clear();
    const resumed: any = await w.call('ft_recordDecision_v1', 'alice', decisionReq(id), { raw: true });
    expect(resumed.ok).toBe(true); expect(resumed.data.status).toBe(mode === 'killBeforeWrite' ? 'APPLIED' : 'REPLAY');
    expect((await records(w, id)).filter((r) => r.kind === 'DECISION')).toHaveLength(1);
  });
  for (const mode of ['killBeforeWrite', 'killAfterWrite'] as const) for (const k of [1, 2]) it(`expiry sweep over 2 exceptions: ${mode}(write ${k}) then resume`, async () => {
    const { fw, w, id, id2 } = await forgeWorld();
    await grant(w, id, '10001', 30); await grant(w, id2, '10002', 30);
    w.t.now += 31 * DAY;
    const base = fw.meter.kvs.writes;
    (fw.faults as any)[mode](base + k);
    const killed = await fw.runAsync(() => expireDueExceptions(w.deps as any, w.t.now));
    expect(killed.status).toBe('KILLED_FAULT'); expect(fw.faults.unfired()).toEqual([]);
    fw.faults.clear();
    const resumed = await expireDueExceptions(w.deps as any, w.t.now);
    expect(resumed.skipped).toEqual([]);
    expect(await expiries(w, id)).toBe(1); expect(await expiries(w, id2)).toBe(1);
    expect((await records(w, id)).filter((r) => r.kind === 'EXCEPTION')).toHaveLength(2);
  });
});

describe('deletion enumeration', () => {
  it('every key written by the decision flows belongs to a registered family covered by the planner, with the 365 day TTL class', async () => {
    const { w, id } = await ready();
    await grant(w, id);
    await w.decide('alice', w.itemId('FINDING_ON_PROJECT', '10002'), { findingId: 'ANY_LOGGED_IN_BROWSE', projectId: '10002', outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: undefined }).catch(() => undefined);
    const keys = (w.store as InMemoryGovernanceStore).keys();
    const fams = new Set(keys.map((k) => familyForKey(k)));
    expect([...fams].sort()).toEqual(['APPROVAL', 'DECISION', 'EXCEPTION', 'LINEAGE_HEAD']);
    for (const f of fams) expect(DELETION_COVERAGE.find((r) => r.familyId === f)).toMatchObject({ coveredByPurePlanner: true })   // R67: Integration A wired the families into the deletion tool (wiredInDeletionTool is now true and pinned by the storage tests);
    for (const k of keys) expect(ttlAssignment(k)!.ttl).toEqual({ unit: 'DAYS', value: 365 });
    const kv = { get: async () => undefined, set: async () => undefined, delete: async () => undefined, list: async (p: string, c: string | null, l: number) => { const ks = keys.filter((k) => k.startsWith(p) && (c === null || k > c)); return { keys: ks.slice(0, l), nextCursor: ks.length > l ? ks[l - 1] : null }; } };
    const en = await enumerateInstallationKeys(kv as any);
    expect(en.keys.map((e) => e.key).sort()).toEqual([...keys].sort());
  });
});
void baseKey;
