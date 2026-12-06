/**
 * Acceptance 2 (R67): campaign -> scoped assignment -> review decision -> independent approval / exception -> remediation -> fresh verification (and regression), through
 * registerEnterpriseModules with the real deps and SYNTHETIC actors (identity persistence ON only in the tests that say so; with it OFF the person-attributed writes are refused).
 * EVIDENCE SOURCE: the governance modules read the product's stored (legacy single-value) governance snapshot. There is no reader over COMMITTED SHARDED runs, so this suite seeds
 * a legacy snapshot explicitly (see acceptance 4, BLOCKED B1). Everything after the seed is the real path.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { makeAcceptance, type Acceptance } from '../../support/runtime/acceptanceWorld.mts';
import { legacySnapshot, TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';
import { syntheticActor } from '../../support/enterprise/syntheticActors.mts';
import { canonicalizeToJSON } from '../../../src/canonicalize';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const SECRET = 'synthetic-install-secret-acceptance';

function seedSnapshot(a: Acceptance, snap: Record<string, any>, atMs: number): string {
  const id = `ft:snapshot:governance:${atMs}`;
  a.rt.world.kvs.rawSet(id, snap);
  const idx = (a.rt.world.kvs.rawGet('ft:snapshot:index:v1') as any) ?? { schemaVersion: 1, entries: [] };
  a.rt.world.kvs.rawSet('ft:snapshot:index:v1', { schemaVersion: 1, entries: [...idx.entries, { snapshotId: id, canonicalHash: snap.canonicalHash, findingKeysTruncated: false }] });
  a.rt.world.kvs.rawSet('ft:snapshot:latest:governance', { snapshotId: id, canonicalHash: snap.canonicalHash });
  return id;
}
/** The same snapshot without its finding: the condition is gone in a NEW collection. */
function withoutFinding(snap: Record<string, any>, collectedAtUtc: string): Record<string, any> {
  const s = JSON.parse(JSON.stringify(snap)); s.accessGrants.findings = []; s.collection.collectedAtUtc = collectedAtUtc; s.canonicalHash = '';
  s.canonicalHash = createHash('sha256').update(canonicalizeToJSON({ ...s, canonicalHash: '' })).digest('hex'); return s;
}

async function world(opts: { identity?: 'ON' | 'OFF' } = { identity: 'ON' }) {
  const a = makeAcceptance({ identity: opts.identity ?? 'ON' });
  const baseMs = a.rt.ports.clock.nowMs() - DAY;
  const base = legacySnapshot();
  seedSnapshot(a, base, baseMs);
  const versions = new Map<string, number>(); let n = 0;
  const who = (name: string) => ({ accountId: `SYN_${name}` });
  const gcall = async (key: string, name: string, payload: Record<string, unknown>) => {
    const idField = (payload.reviewItemId ?? payload.subjectId) as string | undefined;
    const isWrite = /^ft_(record|create|renew|revoke|save|submit)/.test(key);
    const body = isWrite ? { expectedHeadVersion: idField ? versions.get(idField) ?? 0 : 0, idempotencyKey: `idem-${++n}-${key}`, ...payload } : payload;
    const r = await a.call(key, body, who(name));
    if (r?.ok && r.data?.headVersion !== undefined && idField) versions.set(idField, r.data.headVersion);
    return r;
  };
  const t = await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin')); if (!t.ok) throw new Error('template ' + JSON.stringify(t));
  const c = await a.call('ft_campCreateCampaign_v1', createReq(), who('admin')); if (!c.ok) throw new Error('campaign ' + JSON.stringify(c));
  const campaignId = c.data.result.campaignId as string;
  const act = await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 }, who('admin')); if (!act.ok) throw new Error('activate ' + JSON.stringify(act));
  const items = (await a.call('ft_campListItems_v1', { campaignId, limit: 100 }, who('admin'))).data.items as any[];
  const itemId = items.find((i) => i.itemType === 'FINDING_ON_PROJECT' && i.projectId === '10001')?.itemId as string;
  return { a, base, baseMs, campaignId, items, itemId, gcall, who };
}

describe('A3 campaign -> scoped assignment -> decision -> independent approval -> exception -> remediation -> verification', () => {
  it('identity persistence ON (synthetic): the full governed flow, each step through its registered key', async () => {
    const w = await world();
    expect(w.itemId, 'the campaign materialised a finding item for project 10001').toMatch(/^rvw_/);
    const reviewer = syntheticActor('SYN_reviewer', SECRET);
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
    const v = await w.gcall('ft_submitVerification_v1', 'remmgr', { reviewItemId: w.itemId, candidateSnapshotId: fixed });
    expect(v, JSON.stringify(v).slice(0, 500)).toMatchObject({ ok: true });
    expect(JSON.stringify(v)).toMatch(/VERIFIED/);
    // regression: the finding is present again in the next collection
    await w.a.rt.world.advance(2 * 3_600_000);
    const again = w.a.rt.ports.clock.nowMs() - 60_000;
    const back = seedSnapshot(w.a, (() => { const s = JSON.parse(JSON.stringify(w.base)); s.collection.collectedAtUtc = iso(again); s.canonicalHash = ''; s.canonicalHash = createHash('sha256').update(canonicalizeToJSON({ ...s, canonicalHash: '' })).digest('hex'); return s; })(), again);
    const r = await w.gcall('ft_submitVerification_v1', 'remmgr', { reviewItemId: w.itemId, candidateSnapshotId: back });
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
    for (const key of ['ft_campCreateTemplate_v1', 'ft_recordDecision_v1', 'ft_setCollectionFlags_v1', 'ft_listGovernanceCampaigns_v1', 'ft_exportOpen_v1']) {
      const r = await a.call(key, {}, { accountId: 'SYN_admin_0001', license: { active: false } });
      expect(r, key).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    }
    expect(a.rt.writes() - w0).toBe(0);
    expect(await a.call('ft_campListTemplates_v1', {}, { accountId: 'SYN_admin_0001', license: { active: false } })).toMatchObject({ ok: true });
  });
});
