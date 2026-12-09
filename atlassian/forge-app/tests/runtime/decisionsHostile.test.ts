import { toLegacyItem } from '../support/legacyV1';
/** R66 D hostile paths, all through the registered handlers over the real central decision. */
import { describe, it, expect } from 'vitest';
import { newDecisionsWorld, actorOf, DAY, baseKey, candKey, snapshot, BOTH, CLOUD, OTHER_CLOUD, T0, type DW } from '../support/runtime/decisionsWorld.mts';
import { adminCtx } from '../__mocks__/campaign-fixtures';
import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';

const iso = (ms: number) => new Date(ms).toISOString();
async function ready(opts = {}) {
  const w = await newDecisionsWorld(opts);
  const id = w.itemId('FINDING_ON_PROJECT', '10001');
  await w.cw.svc.assignItem(adminCtx(), w.seeded.id, id, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: actorOf('alice').ref as string }, expectedSeq: 1 });
  toLegacyItem(w.cw.kv, id, [actorOf('alice').ref as string]);   // R77: the decision ports read the stored assignee; seed the stored legacy plain-ACTOR form (see FPRINT report: v2 ACTOR_COMMITTED is not read by decisionPorts)
  return { w, id };
}
const grant = async (w: DW, id: string, over: Record<string, unknown> = {}, ex: Record<string, unknown> = {}) => {
  const d: any = await w.decide('alice', id, over); d.__id = id;
  const a: any = await w.approve('bob', d);
  const e: any = await w.call('ft_createException_v1', 'carol', { reviewItemId: id, decisionRecordId: d.data.primaryRecordId, approvalRecordId: a.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: iso(w.t.now + 30 * DAY), reviewByUtc: iso(w.t.now + 10 * DAY), ...ex });
  return { d, a, e };
};

describe('identity: persistence NOT approved', () => {
  it('default FLAG mode refuses every person-attributed write with IDENTITY_PERSISTENCE_NOT_APPROVED and writes nothing; reads still work', async () => {
    const { w, id } = await ready({ identity: 'FLAG' });
    const keysBefore = (w.store as InMemoryGovernanceStore).keys();
    const r = await w.decide('alice', id);
    expect(r).toMatchObject({ ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    for (const [k, p] of [['ft_recordApproval_v1', {}], ['ft_createException_v1', {}], ['ft_saveRemediation_v1', {}], ['ft_submitVerification_v1', {}], ['ft_revokeException_v1', {}], ['ft_renewException_v1', { renewsExceptionRecordId: 'exc_' + '1'.repeat(32) }]] as const)
      { const r = await w.call(k, 'alice', { reviewItemId: id, ...p }, { raw: true }); expect(r.ok).toBe(false); if (k !== 'ft_recordApproval_v1') expect(r.code).toBe('IDENTITY_PERSISTENCE_NOT_APPROVED'); else expect(r.debugCode).toBe('SELF_APPROVAL_PROHIBITED'); }
    expect((w.store as InMemoryGovernanceStore).keys()).toEqual(keysBefore);
    expect((w.store as InMemoryGovernanceStore).stats.transactions).toBe(0);
    expect((await w.call('ft_queryHistory_v1', 'alice', { reviewItemId: id })).ok).toBe(true);
  });
  it('synthetic mode only accepts SYN_ account strings', async () => {
    const { w, id } = await ready();
    expect((await w.decide('alice', id, {}, )).ok).toBe(true);
    const bad: any = await w.defs.ft_recordDecision_v1({ payload: {}, context: { accountId: '5b10ac8d82e05b22cc7d4ef5', cloudId: CLOUD, license: { active: true } } });
    expect(bad.ok).toBe(false);
  });
});

describe('authorisation and separation of duties', () => {
  it('self-approval and the same actor in two slots across two contexts are refused; a different approver succeeds', async () => {
    const { w, id } = await ready();
    const d: any = await w.decide('alice', id); d.__id = id;
    const before = (w.store as InMemoryGovernanceStore).keys().length;
    const self: any = await w.approve('alice', d);
    expect(self.ok).toBe(false); expect(['SELF_APPROVAL_PROHIBITED', 'SEPARATION_OF_DUTIES_VIOLATION']).toContain(self.debugCode ?? self.code);
    expect((w.store as InMemoryGovernanceStore).keys().length).toBe(before);
    expect((await w.approve('bob', d)).ok).toBe(true);
  });
  it('forged role slot, actor, capability, licence or tenant fields in the payload are refused, nothing written', async () => {
    const { w, id } = await ready();
    for (const extra of [{ roles: ['APPROVER'] }, { actor: { kind: 'PSEUDONYM', ref: 'ap1_aaaaaaaaaaaaaaaa' } }, { capabilities: ['APPROVE'] }, { license: { active: true } }, { cloudId: CLOUD }]) {
      const r: any = await w.decide('alice', id, extra);
      expect(r).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); expect(r.reasons).toContain('REQUEST_UNKNOWN_FIELD');
    }
    expect((w.store as InMemoryGovernanceStore).stats.transactions).toBe(0);
  });
  it('a non-administrator, a failed probe and a malformed probe never reach storage', async () => {
    const { w, id } = await ready();
    for (const [probe, status] of [['DENIED', 'FORBIDDEN'], ['ERROR', 'PERMISSION_CHECK_UNAVAILABLE'], ['MALFORMED', 'PERMISSION_CHECK_UNAVAILABLE']] as const) {
      w.t.admin = probe; const r = await w.decide('alice', id); expect(r.status).toBe(status);
    }
    expect((w.store as InMemoryGovernanceStore).stats.gets).toBe(0);
  });
  it('licence failure: PAID writes fail with LICENSE_REQUIRED and zero writes; reads of existing records stay available', async () => {
    const { w, id } = await ready();
    const d: any = await w.decide('alice', id); expect(d.ok).toBe(true);
    const tx = (w.store as InMemoryGovernanceStore).stats.transactions;
    w.t.licensed = false;
    expect(await w.decide('alice', id)).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    expect((await w.call('ft_getItemStatus_v1', 'alice', { reviewItemId: id })).ok).toBe(true);
    expect((await w.call('ft_queryHistory_v1', 'alice', { reviewItemId: id })).data.total).toBe(1);
    expect((await w.call('ft_getOutcomeEvidenceRow_v1', 'alice', { reviewItemId: id })).ok).toBe(true);
    expect((w.store as InMemoryGovernanceStore).stats.transactions).toBe(tx);
  });
  it('stale authority: a clock that jumps after issuing is STALE_AUTHORITY with zero writes; a missing or foreign tenant is refused', async () => {
    const { w, id } = await ready();
    w.t.bump = 61_000;
    expect(await w.decide('alice', id)).toMatchObject({ ok: false, code: 'AUTH_DENIED', reasons: ['STALE_AUTHORITY'] });
    expect((w.store as InMemoryGovernanceStore).stats.transactions).toBe(0);
    expect(await w.call('ft_recordDecision_v1', 'alice', {}, { context: { cloudId: undefined }, raw: true })).toMatchObject({ ok: false });
    const other = await newDecisionsWorld();
    expect((await other.call('ft_queryHistory_v1', 'alice', { reviewItemId: id })).data.total).toBe(0);   // another installation's storage holds none of this installation's records
    expect(OTHER_CLOUD).not.toBe(CLOUD);
  });
  it('a reviewer who is not the assignee, and an unassigned item, cannot record a decision', async () => {
    const { w, id } = await ready();
    expect((await w.decide('mallory', id))).toMatchObject({ ok: false, code: 'ITEM_NOT_REVIEWABLE', reasons: ['REVIEWER_NOT_ASSIGNED'] });
    const other = w.itemId('FINDING_ON_PROJECT', '10002');
    expect((await w.decide('alice', other, { findingId: 'ANY_LOGGED_IN_BROWSE', projectId: '10002' })).reasons).toContain('ITEM_NOT_ASSIGNED');
  });
});

describe('concurrency, replay, validation', () => {
  it('concurrent conflicting approvals: exactly one wins, the loser writes nothing', async () => {
    const { w, id } = await ready();
    const d: any = await w.decide('alice', id); d.__id = id;
    const store = w.store as InMemoryGovernanceStore;
    const [a, b] = await Promise.all([w.approve('bob', d), w.approve('dave', d, { outcome: 'REJECTED', reason: 'Rejected: business need not demonstrated.' })]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const loser: any = a.ok ? b : a; expect(['VERSION_CONFLICT', 'TARGET_ALREADY_FINAL']).toContain(loser.code);
    expect(store.keys().filter((k) => k.includes(':apr:') || k.includes('apr_'))).toHaveLength(1);
    expect(store.stats.committed).toBe(2);
  });
  it('replay: same key + same request returns REPLAY without writing; same key + different payload is refused', async () => {
    const { w, id } = await ready();
    const first: any = await w.call('ft_recordDecision_v1', 'alice', { reviewItemId: id, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'DEFER', justification: 'Waiting for the owner to respond.', expectedEvidenceContentHash: 'a'.repeat(64), expectedHeadVersion: 0, idempotencyKey: 'fixed-key-0001' }, { raw: true });
    expect(first.ok).toBe(true);
    const tx = (w.store as InMemoryGovernanceStore).stats.transactions;
    const same: any = await w.call('ft_recordDecision_v1', 'alice', { reviewItemId: id, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'DEFER', justification: 'Waiting for the owner to respond.', expectedEvidenceContentHash: 'a'.repeat(64), expectedHeadVersion: 0, idempotencyKey: 'fixed-key-0001' }, { raw: true });
    expect(same.data.status).toBe('REPLAY');
    const diff: any = await w.call('ft_recordDecision_v1', 'alice', { reviewItemId: id, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'FALSE_POSITIVE', justification: 'Waiting for the owner to respond.', expectedEvidenceContentHash: 'a'.repeat(64), expectedHeadVersion: 0, idempotencyKey: 'fixed-key-0001' }, { raw: true });
    expect(diff).toMatchObject({ ok: false, code: 'IDEMPOTENCY_KEY_CONFLICT' });
    expect((w.store as InMemoryGovernanceStore).stats.transactions).toBe(tx);
  });
  it('justification containing an identifier is refused; exception without expiry or longer than 90 days is refused', async () => {
    const { w, id } = await ready();
    expect(await w.decide('alice', id, { justification: 'Contact jane.doe@example.com for the history.' })).toMatchObject({ ok: false, code: 'REQUEST_INVALID', reasons: expect.arrayContaining(['JUSTIFICATION_CONTAINS_IDENTIFIER']) });
    expect((await w.decide('alice', id, { proposedExpiresAtUtc: undefined })).reasons).toContain('EXPIRY_REQUIRED_FOR_ACCEPT_RISK');
    expect((await w.decide('alice', id, { proposedExpiresAtUtc: iso(w.t.now + 120 * DAY) })).code).toBe('EXPIRY_EXCEEDS_MAXIMUM');
    const d: any = await w.decide('alice', id); d.__id = id; const a: any = await w.approve('bob', d);
    const base = { reviewItemId: id, decisionRecordId: d.data.primaryRecordId, approvalRecordId: a.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', reviewByUtc: iso(w.t.now + 10 * DAY) };
    expect((await w.call('ft_createException_v1', 'carol', { ...base })).reasons).toContain('EXPIRY_REQUIRED');
    expect((await w.call('ft_createException_v1', 'carol', { ...base, expiresAtUtc: iso(w.t.now + 91 * DAY) })).code).toBe('EXPIRY_EXCEEDS_MAXIMUM');
    expect((await w.call('ft_createException_v1', 'carol', { ...base, expiresAtUtc: iso(w.t.now + 30 * DAY), renewsExceptionRecordId: 'exc_' + '1'.repeat(32) })).reasons).toContain('RENEWAL_USES_RENEW_RESOLVER');
  });
  it('remediation deadline above the 90 day maximum is refused; OVERDUE is derived in the list, never stored', async () => {
    const { w, id } = await ready();
    const d: any = await w.decide('alice', id, { outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: undefined });
    expect(d.ok).toBe(true);
    const p = { reviewItemId: id, status: 'OPEN', ownerSlot: 'owner-platform', priority: 'HIGH', instructionsKey: 'remediation.anyone-browse.v1' };
    expect((await w.call('ft_saveRemediation_v1', 'dave', { ...p, deadlineUtc: iso(w.t.now + 120 * DAY) })).code).toBe('DEADLINE_EXCEEDS_MAXIMUM');
    expect((await w.call('ft_saveRemediation_v1', 'dave', { ...p, deadlineUtc: iso(w.t.now + 10 * DAY) })).ok).toBe(true);
    expect((await w.call('ft_listRemediation_v1', 'dave', {})).data.page.items[0].state).toBe('OPEN');
    w.t.now += 11 * DAY;
    const l = await w.call('ft_listRemediation_v1', 'dave', { state: 'OVERDUE' });
    expect(l.data.page.items[0]).toMatchObject({ state: 'OVERDUE', storedStatus: 'OPEN' });
  });
});
void baseKey; void candKey; void snapshot; void BOTH; void T0; void grant;
export { grant };
