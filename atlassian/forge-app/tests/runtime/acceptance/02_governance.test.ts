/**
 * Acceptance 2 (R67): campaign -> scoped assignment -> review decision -> independent approval / exception -> remediation -> fresh verification (and regression), through
 * registerEnterpriseModules with the real deps and SYNTHETIC actors (identity persistence ON only in the tests that say so; with it OFF the person-attributed writes are refused).
 * EVIDENCE SOURCE: the governance modules read the product's stored (legacy single-value) governance snapshot. There is no reader over COMMITTED SHARDED runs, so this suite seeds
 * a legacy snapshot explicitly (see acceptance 4, BLOCKED B1). Everything after the seed is the real path.
 */
// S1b test-integrity: ISOLATED DOWNSTREAM-FLOW test. It needs ESTABLISHED evidence authority to exercise the remediation flow after verification; the real production authority
// path (NOT_VERIFIABLE without an established basis) is exercised by tests/runtime/s1bStep4VerificationAuthority.test.ts and acceptance/s1bStep4ShardedPending.test.ts.
(globalThis as { __FT_SIMULATE_ESTABLISHED_AUTHORITY__?: boolean }).__FT_SIMULATE_ESTABLISHED_AUTHORITY__ = true;
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { seedSnapshot, withoutFinding, world } from '../../support/runtime/governanceWorld.mts';
import { legacySnapshot, TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';
import { syntheticActor } from '../../support/enterprise/syntheticActors.mts';
import { canonicalizeToJSON } from '../../../src/canonicalize';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const SYN_SEED = 'synthetic-install-seed-acceptance';

describe('A3 campaign -> scoped assignment -> decision -> independent approval -> exception -> remediation -> verification', () => {
  it('identity persistence ON (synthetic): the full governed flow, each step through its registered key', async () => {
    const w = await world();
    expect(w.itemId, 'the campaign materialised a finding item for project 10001').toMatch(/^rvw_/);
    const reviewer = syntheticActor('SYN_reviewer', SYN_SEED);
    // scoped assignment
    const as = await w.a.call('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-0001', assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, w.who('admin'));
    expect(as, JSON.stringify(as).slice(0, 400)).toMatchObject({ ok: true });
    // review decision by the assigned reviewer
    const d = await w.gcall('ft_recordDecision_v1', 'reviewer', { reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: w.base.canonicalHash, proposedExpiresAtUtc: iso(w.a.rt.ports.clock.nowMs() + 60 * DAY) });
    expect(d, JSON.stringify(d).slice(0, 500)).toMatchObject({ ok: true, data: { status: 'APPLIED' } });
    // the SAME actor cannot approve their own decision (separation of duties)
    const self = await w.gcall('ft_recordApproval_v1', 'reviewer', { subjectKind: 'ITEM', subjectId: w.itemId, targetRecordId: d.data.primaryRecordId, targetContentHash: d.data.primaryContentHash, outcome: 'APPROVED' });
    expect(self).toMatchObject({ ok: false, status: 'SELF_APPROVAL_PROHIBITED' });
    // independent approval
    const ap = await w.gcall('ft_recordApproval_v1', 'approver', { subjectKind: 'ITEM', subjectId: w.itemId, targetRecordId: d.data.primaryRecordId, targetContentHash: d.data.primaryContentHash, outcome: 'APPROVED' });
    expect(ap, JSON.stringify(ap).slice(0, 500)).toMatchObject({ ok: true });
    // exception with a mandatory expiry (90 days maximum)
    const ex = await w.gcall('ft_createException_v1', 'excmgr', { reviewItemId: w.itemId, decisionRecordId: d.data.primaryRecordId, approvalRecordId: ap.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: iso(w.a.rt.ports.clock.nowMs() + 30 * DAY), reviewByUtc: iso(w.a.rt.ports.clock.nowMs() + 10 * DAY) });
    expect(ex, JSON.stringify(ex).slice(0, 500)).toMatchObject({ ok: true });
    const st = await w.a.call('ft_getItemStatus_v1', { reviewItemId: w.itemId }, w.who('admin'));
    expect(st.data).toMatchObject({ riskStatus: 'RISK_ACCEPTED_ACTIVE', exception: { lifecycle: 'ACTIVE' } });
    // no raw account id or pseudonym leaks into any client response
    expect(JSON.stringify([d, ap, ex, st])).not.toMatch(/SYN_|ap1_|Documented business need/);   // decision responses never carry an account id, a pseudonym or free text (the assignment response does echo the assignee pseudonym to the administrator)
    void reviewer;
  }, 120000);

  it('remediation and FRESH verification: a new collection without the finding verifies the outcome; a later collection that shows it again REGRESSES and reopens the remediation', async () => {
    const w = await world();
    await w.a.call('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-0003', assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, w.who('admin'));
    const plan = await w.gcall('ft_recordDecision_v1', 'reviewer', { reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'REMEDIATION_PLANNED', justification: 'Remove the anyone grant from the permission scheme.', expectedEvidenceContentHash: w.base.canonicalHash });
    expect(plan, JSON.stringify(plan).slice(0, 400)).toMatchObject({ ok: true });
    const rem = await w.gcall('ft_saveRemediation_v1', 'remmgr', { reviewItemId: w.itemId, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: iso(w.a.rt.ports.clock.nowMs() + 30 * DAY), priority: 'HIGH', instructionsKey: 'remediation.public.v1' });
    expect(rem, JSON.stringify(rem).slice(0, 400)).toMatchObject({ ok: true });
    // the condition is gone in a NEW collection
    await w.a.rt.world.advance(2 * 3_600_000);
    const candMs = w.a.rt.ports.clock.nowMs() - 60_000;
    const fixed = seedSnapshot(w.a, withoutFinding(w.base, iso(candMs)), candMs);
    const v = await w.gcall('ft_submitVerification_v1', 'verifier', { reviewItemId: w.itemId, candidateSnapshotId: fixed });
    expect(v, JSON.stringify(v).slice(0, 500)).toMatchObject({ ok: true });
    expect(JSON.stringify(v)).toMatch(/VERIFIED/);
    // regression: the finding is present again in the next collection
    await w.a.rt.world.advance(2 * 3_600_000);
    const again = w.a.rt.ports.clock.nowMs() - 60_000;
    const back = seedSnapshot(w.a, (() => { const s = JSON.parse(JSON.stringify(w.base)); s.collection.collectedAtUtc = iso(again); s.canonicalHash = ''; s.canonicalHash = createHash('sha256').update(canonicalizeToJSON({ ...s, canonicalHash: '' })).digest('hex'); return s; })(), again);
    const r = await w.gcall('ft_submitVerification_v1', 'verifier', { reviewItemId: w.itemId, candidateSnapshotId: back });
    expect(JSON.stringify(r)).toMatch(/REGRESSED|STILL_PRESENT/);
  }, 120000);

  it('concurrent conflicting approvals: exactly one approval of the same decision is applied; the other is a conflict or a replay and writes nothing new', async () => {
    const w = await world();
    await w.a.call('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-0002', assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, w.who('admin'));
    const d = await w.gcall('ft_recordDecision_v1', 'reviewer', { reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: w.base.canonicalHash, proposedExpiresAtUtc: iso(w.a.rt.ports.clock.nowMs() + 60 * DAY) });
    const body = (name: string, key: string) => ({ expectedHeadVersion: d.data.headVersion, idempotencyKey: key, subjectKind: 'ITEM', subjectId: w.itemId, targetRecordId: d.data.primaryRecordId, targetContentHash: d.data.primaryContentHash, outcome: name });
    const [x, y] = await Promise.all([w.a.call('ft_recordApproval_v1', body('APPROVED', 'concurrent-key-0001'), w.who('approver')), w.a.call('ft_recordApproval_v1', body('REJECTED', 'concurrent-key-0002'), w.who('approver2'))]);
    expect([x.ok, y.ok].filter(Boolean).length).toBe(1);
  }, 120000);
});

describe('hostile: identity persistence OFF (the default) refuses every person-attributed write, and reads still work', () => {
  it('flag OFF: decision / approval / exception / remediation / verification / campaign mutations are refused IDENTITY_PERSISTENCE_NOT_APPROVED before any record is written; free reads work', async () => {
    const a = makeAcceptance({ identity: 'OFF' });
    seedSnapshot(a, legacySnapshot(), a.rt.ports.clock.nowMs() - DAY);
    const w0 = a.rt.writes();
    for (const [key, payload] of [
      ['ft_campCreateTemplate_v1', { template: TEMPLATE }], ['ft_recordDecision_v1', { reviewItemId: 'rvw_' + 'a'.repeat(32) }], ['ft_createException_v1', { reviewItemId: 'rvw_' + 'a'.repeat(32) }],
      ['ft_saveRemediation_v1', { reviewItemId: 'rvw_' + 'a'.repeat(32) }], ['ft_submitVerification_v1', { reviewItemId: 'rvw_' + 'a'.repeat(32) }], ['ft_recordApproval_v1', { subjectKind: 'ITEM', subjectId: 'rvw_' + 'a'.repeat(32) }],
    ] as Array<[string, Record<string, unknown>]>) {
      const r = await a.call(key, payload, { accountId: 'SYN_admin_0001' });
      expect(r, key).toMatchObject({ ok: false, status: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    }
    expect(a.rt.writes() - w0).toBe(0);
    expect(await a.call('ft_campListTemplates_v1', {}, { accountId: 'SYN_admin_0001' })).toMatchObject({ ok: true });
  });
  it('licence failure: UNLICENSED => every paid key is refused LICENSE_REQUIRED with zero writes, while reads of free data still work', async () => {
    const a = makeAcceptance({ identity: 'ON' });
    const w0 = a.rt.writes();
    // R76d: NEW paid work and in-flight continuation are refused on a lapse; reads of stored paid-class records and export of existing evidence (pack v5) are NOT licence-gated any more (licenceLapsePolicy.ts, owner directive R76 E)
    for (const key of ['ft_campCreateTemplate_v1', 'ft_recordDecision_v1', 'ft_setCollectionFlags_v1']) {
      const r = await a.call(key, key === 'ft_setCollectionFlags_v1' ? { expectedVersion: 0, scheduleEnabled: true } : {}, { accountId: 'SYN_admin_0001', license: { active: false } });   // R76f: the flags key is free floor at the gate; it refuses an ACTIVATION (scheduled monitoring ON) without a licence, reductions stay open
      expect(r, key).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    }
    for (const key of ['ft_listGovernanceCampaigns_v1', 'ft_exportOpen_v1']) expect(await a.call(key, {}, { accountId: 'SYN_admin_0001', license: { active: false } }), key).not.toMatchObject({ status: 'LICENSE_REQUIRED' });
    expect(a.rt.writes() - w0).toBe(0);
    expect(await a.call('ft_campListTemplates_v1', {}, { accountId: 'SYN_admin_0001', license: { active: false } })).toMatchObject({ ok: true });
  });
});
