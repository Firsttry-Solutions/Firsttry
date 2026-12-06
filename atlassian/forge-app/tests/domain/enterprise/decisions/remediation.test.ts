/** Lane 3B: remediation management (kind REMEDIATION), read-only against Jira. OVERDUE is derived from the injected clock, never stored. */
import { describe, it, expect } from 'vitest';
import { REMEDIATION_MANUAL_TRANSITIONS, REMEDIATION_STATUSES } from '../../../../src/domain/enterprise/decisions';
import { ACTOR_A, ACTOR_B, DAY, ITEM_1, ctx, harness, iso, type Harness } from '../../../__mocks__/decisions-fixtures';

const planned = async (h: Harness) => h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null });
const st = async (h: Harness) => (await h.svc.getItemStatus(ctx(), ITEM_1)).data!;
const rawStatuses = (h: Harness) => h.store.keys().filter(k => k.includes(':rem:')).map(k => JSON.parse(h.store.snapshot()[k].value).payload.status);

describe('creating a remediation', () => {
  it('requires a REMEDIATION_PLANNED decision first', async () => {
    const h = harness();
    expect(await h.plan()).toMatchObject({ status: 'REFUSED', code: 'REMEDIATION_REQUIRES_PLANNED_DECISION' });
    await h.decide({ outcome: 'DEFER', proposedExpiresAtUtc: null });
    h.clock.t += 1;
    expect(await h.plan()).toMatchObject({ code: 'REMEDIATION_REQUIRES_PLANNED_DECISION' });
  });
  it('stores ownership slot, deadline, priority and an instructions text KEY (not text), linked to the decision', async () => {
    const h = harness();
    const d = await planned(h);
    const r = await h.plan();
    expect(r.status).toBe('APPLIED');
    expect(r.primary!.kind).toBe('REMEDIATION');
    expect(r.primary!.payload).toMatchObject({ status: 'OPEN', ownerSlot: 'owner-platform', priority: 'HIGH', instructionsKey: 'remediation.anyone-browse.v1', sequence: 1, verification: null, decision: { recordId: d.primary!.recordId, contentHash: d.primary!.contentHash } });
    expect(r.audit[0]).toMatchObject({ kind: 'REMEDIATION_SAVE', capability: 'MANAGE_REMEDIATION', outcome: 'ALLOWED' });
    expect(r.reevaluationTriggers).toEqual(['REMEDIATION_PLANNED']);
  });
  it('the initial status must be OPEN; the deadline must be in the future and within the maximum', async () => {
    const h = harness();
    await planned(h);
    expect(await h.plan({ status: 'IN_PROGRESS' })).toMatchObject({ code: 'REMEDIATION_INITIAL_STATUS_MUST_BE_OPEN' });
    expect(await h.plan({ deadlineUtc: iso(h.clock.t - 1) })).toMatchObject({ code: 'DEADLINE_IN_PAST' });
    expect(await h.plan({ deadlineUtc: iso(h.clock.t + 181 * DAY) })).toMatchObject({ code: 'DEADLINE_EXCEEDS_MAXIMUM' });
    expect((await h.plan({ deadlineUtc: iso(h.clock.t + 180 * DAY) })).status).toBe('APPLIED');
  });
  it('the owner is a role label, never a person: e-mail, account-id and free-text shapes are refused', async () => {
    const h = harness();
    await planned(h);
    for (const bad of ['jane.doe@example.com', '5b10ac8d82e05b22cc7d4ef5', 'Jane Doe', 'OWNER', 'x', 'a'.repeat(50)]) {
      const r = await h.plan({ ownerSlot: bad });
      expect(r, bad).toMatchObject({ status: 'REFUSED', code: 'REQUEST_INVALID' });
      expect(r.reasons).toContain('OWNER_SLOT_INVALID');
      if (bad.length > 8) expect(JSON.stringify(r)).not.toContain(bad);
    }
    expect((await h.plan({ instructionsKey: 'Please fix the permission scheme right now' })).reasons).toContain('INSTRUCTIONS_KEY_INVALID');
    expect((await h.plan({ priority: 'URGENT' })).reasons).toContain('PRIORITY_INVALID');
  });
  it('has no field or method that could change Jira configuration (request is strict)', async () => {
    const h = harness();
    await planned(h);
    for (const extra of [{ jiraProject: 'ABC' }, { applyFix: true }, { jiraIssueKey: 'ABC-1' }]) expect((await h.plan(extra)).reasons).toContain('REQUEST_UNKNOWN_FIELD');
  });
  it('is restricted to the REMEDIATION_MANAGER slot', async () => {
    const h = harness();
    await planned(h);
    expect(await h.plan({}, ctx(ACTOR_B, ['REVIEWER', 'APPROVER']))).toMatchObject({ code: 'AUTH_DENIED' });
  });
});

describe('derived OVERDUE and the state machine', () => {
  it('OVERDUE is derived from the injected clock and is never stored', async () => {
    const h = harness();
    await planned(h);
    const r = await h.plan();
    expect((await st(h)).remediation!.state).toBe('OPEN');
    h.clock.t += 31 * DAY;
    expect((await st(h)).remediation).toMatchObject({ state: 'OVERDUE', priority: 'HIGH' });
    expect((await h.svc.getOutcomeEvidenceRow(ctx(), ITEM_1)).data!.remediation!.state).toBe('OVERDUE');
    expect(rawStatuses(h)).toEqual(['OPEN']);                       // the stored value did not change
    h.clock.t = Date.parse((r.primary!.payload as any).deadlineUtc);
    expect((await st(h)).remediation!.state).toBe('OPEN');          // the deadline instant itself is not yet overdue
  });
  it('pending verification is never relabelled overdue', async () => {
    const h = harness();
    await planned(h); await h.plan();
    h.clock.t += 1000;
    await h.plan({ status: 'PENDING_VERIFICATION', deadlineUtc: iso(h.clock.t + 30 * DAY) });
    h.clock.t += 60 * DAY;
    expect((await st(h)).remediation!.state).toBe('PENDING_VERIFICATION');
  });
  it('storing OVERDUE, VERIFIED or FAILED_VERIFICATION by hand is refused', async () => {
    const h = harness();
    await planned(h); await h.plan();
    expect((await h.plan({ status: 'OVERDUE' })).reasons).toContain('REMEDIATION_OVERDUE_IS_DERIVED');
    expect((await h.plan({ status: 'VERIFIED' })).reasons).toContain('REMEDIATION_STATUS_ONLY_VIA_VERIFICATION');
    expect((await h.plan({ status: 'FAILED_VERIFICATION' })).reasons).toContain('REMEDIATION_STATUS_ONLY_VIA_VERIFICATION');
    expect((await h.plan({ status: 'DONE' })).reasons).toContain('REMEDIATION_STATUS_INVALID');
  });
  it('allows the manual transitions in the table and nothing else; every change is a new superseding record', async () => {
    const h = harness();
    await planned(h);
    const first = await h.plan();
    h.clock.t += 1000;
    const wip = await h.plan({ status: 'IN_PROGRESS' });
    expect(wip.primary!.supersedes!.recordId).toBe(first.primary!.recordId);
    expect((wip.primary!.payload as any).sequence).toBe(2);
    expect(await h.plan({ status: 'IN_PROGRESS' })).toMatchObject({ code: 'REMEDIATION_NO_CHANGE' });
    expect(REMEDIATION_MANUAL_TRANSITIONS.VERIFIED).toEqual([]);
    for (const s of REMEDIATION_STATUSES) expect(REMEDIATION_MANUAL_TRANSITIONS[s].includes(s)).toBe(false);
    // attribute-only update (same status) is allowed and recorded
    h.clock.t += 1000;
    const bumped = await h.plan({ status: 'IN_PROGRESS', priority: 'CRITICAL' });
    expect(bumped.status).toBe('APPLIED');
    expect(rawStatuses(h)).toHaveLength(3);
  });
  it('a past deadline cannot be set on an update, an unchanged old deadline can stay', async () => {
    const h = harness();
    await planned(h);
    const first = await h.plan();
    h.clock.t += 40 * DAY;                                           // now overdue
    const same = await h.plan({ status: 'IN_PROGRESS', deadlineUtc: (first.primary!.payload as any).deadlineUtc });
    expect(same.status).toBe('APPLIED');
    expect(await h.plan({ status: 'OPEN', deadlineUtc: iso(h.clock.t - DAY) })).toMatchObject({ code: 'DEADLINE_IN_PAST' });
  });
  it('replay returns the stored record', async () => {
    const h = harness();
    await planned(h);
    const a = await h.plan({ idempotencyKey: 'remediation-key-01' });
    h.clock.t += DAY;
    const b = await h.plan({ idempotencyKey: 'remediation-key-01', deadlineUtc: (a.primary!.payload as any).deadlineUtc, expectedHeadVersion: 1 });
    expect(b.status).toBe('REPLAY'); expect(b.primary).toEqual(a.primary);
    expect(await h.plan({ idempotencyKey: 'remediation-key-01', priority: 'LOW', deadlineUtc: (a.primary!.payload as any).deadlineUtc, expectedHeadVersion: 1 })).toMatchObject({ code: 'IDEMPOTENCY_KEY_CONFLICT' });
  });
});
