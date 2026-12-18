/**
 * Acceptance 5 (R67 s2): DELEGATED authority without Jira administrator, through registerEnterpriseModules with the real deps and SYNTHETIC actors.
 * Reviewer, approver, exception manager and remediation manager derive from stored, administrator-granted role assignments read at issue time; a delegate is authorised for
 * exactly his capability and never needs (or gets) Jira administration; revocation, expiry and the same actor across incompatible slots all deny; administrator-only keys stay administrator-only.
 */
import { describe, it, expect } from 'vitest';
import { world } from '../../support/runtime/governanceWorld.mts';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { EMPTY_ROLE_LEDGER } from '../../../src/domain/enterprise/roleAssignments';

const DAY = 86_400_000, HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
let seq = 0;
const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;

/** A world with an assigned review item; every non-admin call is made with the Jira administrator probe answering NOT_ADMIN. */
async function setup() {
  const w = await world();
  const a = w.a;
  const asAdmin = async (key: string, payload: Record<string, unknown>) => { a.transport.script = 'ADMIN'; return a.call(key, payload, w.who('admin')); };
  const asDelegate = async (key: string, name: string, payload: Record<string, unknown>) => { a.transport.script = 'NOT_ADMIN'; try { return await w.gcall(key, name, payload); } finally { a.transport.script = 'ADMIN'; } };
  const grant = (name: string, slot: string, over: Record<string, unknown> = {}) => asAdmin('ft_assignRole_v1', { requestId: rid('grant'), accountId: `SYN_${name}`, slot, ...over });
  const asg = await asAdmin('ft_campAssign_v1', { campaignId: w.campaignId, requestId: rid('assign'), assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] });
  if (!asg.ok) throw new Error('assign ' + JSON.stringify(asg));
  const decisionBody = (over: Record<string, unknown> = {}) => ({ reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: w.base.canonicalHash, proposedExpiresAtUtc: iso(a.rt.ports.clock.nowMs() + 60 * DAY), ...over });
  return { w, a, asAdmin, asDelegate, grant, decisionBody };
}

describe('delegation without Jira administrator (ft_assignRole_v1 / ft_revokeRole_v1 and the central authorisation)', () => {
  it('a delegated reviewer WITHOUT administrator records a decision; the Jira administrator probe is not even asked for that call; only his own capability is allowed', async () => {
    const s = await setup();
    expect(await s.grant('reviewer', 'REVIEWER')).toMatchObject({ ok: true, data: { status: 'APPLIED', slot: 'REVIEWER' } });
    const probesBefore = s.a.transport.calls();
    s.a.transport.script = 'NOT_ADMIN';
    const d = await s.w.gcall('ft_recordDecision_v1', 'reviewer', s.decisionBody());
    expect(d, JSON.stringify(d).slice(0, 400)).toMatchObject({ ok: true, data: { status: 'APPLIED' } });
    expect(s.a.transport.calls()).toBe(probesBefore);   // delegated authority comes from the stored assignment: no administrator check, no Jira call
    // ... and nothing beyond it
    const own = { subjectKind: 'ITEM', subjectId: s.w.itemId, targetRecordId: d.data.primaryRecordId, targetContentHash: d.data.primaryContentHash, outcome: 'APPROVED' };
    expect(await s.w.gcall('ft_recordApproval_v1', 'reviewer', own)).toMatchObject({ ok: false, debugCode: 'ROLE_NOT_ASSIGNED' });                                       // another delegated capability
    expect(await s.w.gcall('ft_createException_v1', 'reviewer', { reviewItemId: s.w.itemId })).toMatchObject({ ok: false, debugCode: 'ROLE_NOT_ASSIGNED' });
    expect(await s.w.gcall('ft_assignRole_v1', 'reviewer', { requestId: rid('self'), accountId: 'SYN_reviewer', slot: 'APPROVER' })).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });   // administrator-only
    expect(await s.w.gcall('ft_campCreateTemplate_v1', 'reviewer', { template: {} })).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
    expect(await s.w.gcall('ft_setCollectionFlags_v1', 'reviewer', {})).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
    s.a.transport.script = 'ADMIN';
  }, 120000);

  it('the full delegated chain: reviewer, independent approver and exception manager are all non-administrators; separation is recorded as SEPARATED', async () => {
    const s = await setup();
    for (const [n, slot] of [['reviewer', 'REVIEWER'], ['approver', 'APPROVER'], ['excmgr', 'EXCEPTION_MANAGER']] as const) expect(await s.grant(n, slot), n).toMatchObject({ ok: true });
    const d = await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.decisionBody());
    expect(d).toMatchObject({ ok: true });
    const ap = await s.asDelegate('ft_recordApproval_v1', 'approver', { subjectKind: 'ITEM', subjectId: s.w.itemId, targetRecordId: d.data.primaryRecordId, targetContentHash: d.data.primaryContentHash, outcome: 'APPROVED' });
    expect(ap, JSON.stringify(ap).slice(0, 400)).toMatchObject({ ok: true });
    const ex = await s.asDelegate('ft_createException_v1', 'excmgr', { reviewItemId: s.w.itemId, decisionRecordId: d.data.primaryRecordId, approvalRecordId: ap.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: iso(s.a.rt.ports.clock.nowMs() + 30 * DAY), reviewByUtc: iso(s.a.rt.ports.clock.nowMs() + 10 * DAY) });
    expect(ex, JSON.stringify(ex).slice(0, 400)).toMatchObject({ ok: true });
    const st = await s.asAdmin('ft_getItemStatus_v1', { reviewItemId: s.w.itemId });
    expect(st.data).toMatchObject({ riskStatus: 'RISK_ACCEPTED_ACTIVE' });
    const reg = await s.asAdmin('ft_getExceptionRegister_v1', { limit: 10 });
    expect(reg.data.page.items[0], JSON.stringify(reg).slice(0, 300)).toMatchObject({ separation: 'SEPARATED', independentApprovalEstablished: true });   // ONE shared outcome representation, no duplicated stored flag
  }, 120000);

  it('the same actor across incompatible role slots is denied: the grant is refused, and an incompatible pair found in storage voids both slots at issue time', async () => {
    const s = await setup();
    expect(await s.grant('reviewer', 'REVIEWER')).toMatchObject({ ok: true });
    expect(await s.grant('reviewer', 'APPROVER')).toMatchObject({ ok: false, reasons: ['SAME_ACTOR_IN_INCOMPATIBLE_SLOTS'] });
    expect(await s.grant('reviewer', 'EXCEPTION_MANAGER')).toMatchObject({ ok: true });   // not an incompatible pair with REVIEWER
    // hostile storage: an APPROVER entry for the same actor written behind the planner (a policy change, or tampering): the actor loses BOTH
    const l = await s.a.roles.read();
    const e0 = l.entries[0];
    const forged = { version: l.version + 1, entries: [...l.entries, { ...e0, assignmentId: 'ra_99', slot: 'APPROVER', grantRequestId: 'forged-grant-0001' }] };
    expect((await s.a.roles.compareAndSet(l.version, forged as never)).ok).toBe(true);
    const d = await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.decisionBody());
    expect(d).toMatchObject({ ok: false, debugCode: 'ROLE_NOT_ASSIGNED' });
    const w0 = s.a.rt.writes();
    expect(await s.asDelegate('ft_recordApproval_v1', 'reviewer', { subjectKind: 'ITEM', subjectId: s.w.itemId, targetRecordId: 'dec_' + 'a'.repeat(32), targetContentHash: 'a'.repeat(64), outcome: 'APPROVED' })).toMatchObject({ ok: false, debugCode: 'ROLE_NOT_ASSIGNED' });
    expect(s.a.rt.writes() - w0).toBe(0);
  }, 120000);

  it('a revoked assignment is denied on the very next invocation, and nothing is written', async () => {
    const s = await setup();
    await s.grant('reviewer', 'REVIEWER');
    expect(await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.decisionBody({ outcome: 'DEFER', proposedExpiresAtUtc: undefined, deferUntilUtc: iso(s.a.rt.ports.clock.nowMs() + 5 * DAY) }))).toBeDefined();
    const rv = await s.asAdmin('ft_revokeRole_v1', { requestId: rid('revoke'), accountId: 'SYN_reviewer', slot: 'REVIEWER' });
    expect(rv).toMatchObject({ ok: true, data: { status: 'APPLIED', revoked: true } });
    const w0 = s.a.rt.writes();
    expect(await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.decisionBody())).toMatchObject({ ok: false, debugCode: 'ROLE_NOT_ASSIGNED' });
    expect(s.a.rt.writes() - w0).toBe(0);
    // the ledger keeps the revoked entry as history (nothing is deleted)
    expect((await s.a.roles.read()).entries).toHaveLength(1);
    expect((await s.a.roles.read()).entries[0]).toMatchObject({ slot: 'REVIEWER', revokeRequestId: expect.any(String) });
    // revoking again: no active assignment; the same revoke request replays
    expect(await s.asAdmin('ft_revokeRole_v1', { requestId: rid('revoke'), accountId: 'SYN_reviewer', slot: 'REVIEWER' })).toMatchObject({ ok: false, reasons: ['NO_ACTIVE_ASSIGNMENT'] });
  }, 120000);

  it('stale authority is denied: an assignment past its expiry grants nothing (no silent extension); a renewal is a NEW grant', async () => {
    const s = await setup();
    expect(await s.grant('reviewer', 'REVIEWER', { durationDays: 1 })).toMatchObject({ ok: true });
    await s.a.rt.world.advance(23 * HOUR);
    expect(await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.decisionBody({ outcome: 'DEFER', proposedExpiresAtUtc: undefined }))).toBeDefined();
    await s.a.rt.world.advance(2 * HOUR);   // 25 h after the grant
    const w0 = s.a.rt.writes();
    expect(await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.decisionBody())).toMatchObject({ ok: false, debugCode: 'ROLE_NOT_ASSIGNED' });
    expect(s.a.rt.writes() - w0).toBe(0);
    expect(await s.grant('reviewer', 'REVIEWER')).toMatchObject({ ok: true, data: { status: 'APPLIED' } });   // the renewal
  }, 120000);

  it('mutation idempotency and bounds: the same requestId replays, a reused requestId with other content is refused, the duration is bounded to the review interval', async () => {
    const s = await setup();
    const r1 = await s.asAdmin('ft_assignRole_v1', { requestId: 'grant-fixed-0001', accountId: 'SYN_reviewer', slot: 'REVIEWER' });
    const r2 = await s.asAdmin('ft_assignRole_v1', { requestId: 'grant-fixed-0001', accountId: 'SYN_reviewer', slot: 'REVIEWER' });
    expect(r1).toMatchObject({ ok: true, data: { status: 'APPLIED', ledgerVersion: 1 } });
    expect(r2).toMatchObject({ ok: true, data: { status: 'REPLAY', ledgerVersion: 1 } });
    expect(await s.asAdmin('ft_assignRole_v1', { requestId: 'grant-fixed-0001', accountId: 'SYN_reviewer', slot: 'AUDITOR' })).toMatchObject({ ok: false, reasons: ['REQUEST_ID_REUSED_FOR_DIFFERENT_GRANT'] });
    expect(await s.grant('reviewer', 'REVIEWER')).toMatchObject({ ok: false, reasons: ['ALREADY_ASSIGNED'] });
    expect(await s.grant('other', 'AUDITOR', { durationDays: 91 })).toMatchObject({ ok: false, reasons: ['DURATION_INVALID'] });
    expect(await s.grant('other', 'ADMINISTRATOR')).toMatchObject({ ok: false, reasons: ['SLOT_INVALID'] });   // administrator is never a slot
    expect((await s.a.roles.read()).entries).toHaveLength(1);
    // concurrent grants of different actors: the compare-and-set serialises them, both applied exactly once
    const [x, y] = await Promise.all([s.grant('c1', 'AUDITOR'), s.grant('c2', 'AUDITOR')]);
    expect([x.ok, y.ok]).toEqual([true, true]);
    expect((await s.a.roles.read()).entries).toHaveLength(3);
  }, 120000);

  it('hostile: no role field in the payload helps; identity persistence OFF refuses to grant (nothing stored); a delegate on an unlicensed install is LICENSE_REQUIRED; unknown slots and fields are refused', async () => {
    const s = await setup();
    await s.grant('reviewer', 'REVIEWER');
    s.a.transport.script = 'NOT_ADMIN';
    expect(await s.w.gcall('ft_recordApproval_v1', 'reviewer', { subjectKind: 'ITEM', subjectId: s.w.itemId, roles: ['APPROVER'], capabilities: ['APPROVE'] })).toMatchObject({ ok: false });
    expect(await s.a.call('ft_recordDecision_v1', { reviewItemId: s.w.itemId }, { accountId: 'SYN_reviewer', license: { active: false } })).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    s.a.transport.script = 'ADMIN';
    expect(await s.asAdmin('ft_assignRole_v1', { requestId: rid('bad'), accountId: 'SYN_x', slot: 'REVIEWER', isAdmin: true })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    const off = makeAcceptance({ identity: 'OFF' });
    expect(await off.call('ft_assignRole_v1', { requestId: rid('off'), accountId: 'SYN_x', slot: 'REVIEWER' }, { accountId: 'SYN_admin_0001' })).toMatchObject({ ok: false, status: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    expect(off.roles.snapshot()).toEqual(EMPTY_ROLE_LEDGER);
  }, 120000);

  it('a corrupt stored ledger fails closed: PERMISSION_CHECK_UNAVAILABLE (retryable), never an allow, never a role', async () => {
    const s = await setup();
    await s.grant('reviewer', 'REVIEWER');
    const bad = { read: async () => { throw new Error('STORED_ROLE_LEDGER_CORRUPT:ENTRY_SLOT_INVALID'); }, compareAndSet: async () => ({ ok: false as const, current: EMPTY_ROLE_LEDGER }) };
    const orig = (s.a.deps as any).roleSlots;
    (s.a.deps as any).roleSlots = async () => bad.read();
    s.a.transport.script = 'NOT_ADMIN';
    const r = await s.w.gcall('ft_recordDecision_v1', 'reviewer', s.decisionBody());
    (s.a.deps as any).roleSlots = orig; s.a.transport.script = 'ADMIN';
    expect(r).toMatchObject({ ok: false, status: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true });
  }, 120000);
});
