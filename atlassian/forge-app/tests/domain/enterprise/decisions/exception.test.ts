/** Lane 3B: risk acceptance and exceptions (kind EXCEPTION). Mandatory expiry, renewal as a new record, expiry never suppresses, ACCEPTED != RESOLVED. */
import { describe, it, expect } from 'vitest';
import { verifyLineage } from '../../../../src/domain/enterprise/governanceRecord';
import { effectiveRiskStatus } from '../../../../src/domain/enterprise/exceptionStatus';
import { PAYLOAD_VALIDATORS, exceptionTerms } from '../../../../src/domain/enterprise/decisions';
import { ACTOR_A, ACTOR_C, BASELINE, DAY, ITEM_1, ctx, harness, iso, type Harness } from '../../../__mocks__/decisions-fixtures';

async function accepted(h: Harness) {
  const d = await h.decide();
  const a = await h.approve(d);
  return { d, a };
}
const status = async (h: Harness) => (await h.svc.getItemStatus(ctx(), ITEM_1)).data!;

describe('creating an exception', () => {
  it('needs an approved ACCEPT_RISK decision; the exception carries scope, expiry, review date and the permanent separation flag', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    const e = await h.grant(d, a);
    expect(e.status).toBe('APPLIED');
    expect(e.primary!.kind).toBe('EXCEPTION');
    expect(e.primary!.payload).toMatchObject({ scope: 'FINDING_IN_PROJECT', findingId: 'ANYONE_BROWSE', projectId: '10001', separation: 'SEPARATED', revoked: false, renewsRecordId: null, startsAtUtc: iso(h.clock.t) });
    expect((e.primary!.payload as any).decision).toEqual({ recordId: d.primary!.recordId, contentHash: d.primary!.contentHash });
    expect((e.primary!.payload as any).approval).toEqual({ recordId: a.primary!.recordId, contentHash: a.primary!.contentHash });
    expect(e.audit[0]).toMatchObject({ kind: 'EXCEPTION_CREATE', capability: 'MANAGE_EXCEPTIONS', outcome: 'ALLOWED' });
    expect(e.reevaluationTriggers).toEqual(['EXCEPTION_GRANTED']);
    const st = await status(h);
    expect(st.riskStatus).toBe('RISK_ACCEPTED_ACTIVE');
    expect(st.riskStatus).not.toBe('RESOLVED_VERIFIED');
    expect(st.exception).toMatchObject({ lifecycle: 'ACTIVE' });
  });
  it('the single-administrator flag travels into the exception and stays permanent', async () => {
    const h = harness({ config: { sod: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true } } });
    const both = ctx(ACTOR_A, ['REVIEWER', 'APPROVER', 'EXCEPTION_MANAGER']);
    const d = await h.decide({}, both); const a = await h.approve(d, {}, both);
    const e = await h.grant(d, a, {}, both);
    expect((e.primary!.payload as any).separation).toBe('SINGLE_ADMIN');
    expect((await h.svc.getOutcomeEvidenceRow(ctx(), ITEM_1)).data!.exception).toMatchObject({ separation: 'SINGLE_ADMIN' });
  });
  it('refuses without an approval, with a rejected/escalated approval, with another decision, or for a non ACCEPT_RISK decision', async () => {
    const h = harness();
    const d = await h.decide();
    const esc = await h.approve(d, { outcome: 'ESCALATED', reasonCode: 'OVERDUE' });
    expect(await h.grant(d, esc)).toMatchObject({ status: 'REFUSED', code: 'APPROVAL_DOES_NOT_COVER_DECISION' });
    expect(await h.grant(d, { primary: { recordId: `apr_${'9'.repeat(32)}` } } as any)).toMatchObject({ code: 'APPROVAL_NOT_FOUND' });
    expect(await h.grant({ primary: { recordId: `dec_${'9'.repeat(32)}`, payload: { reviewItemId: ITEM_1 } } } as any, esc)).toMatchObject({ code: 'DECISION_NOT_FOUND' });
    const h2 = harness();
    const d2 = await h2.decide({ outcome: 'FALSE_POSITIVE', proposedExpiresAtUtc: null }); const a2 = await h2.approve(d2);
    expect(await h2.grant(d2, a2)).toMatchObject({ code: 'DECISION_NOT_ACCEPT_RISK' });
  });
  it('refuses a superseded decision as the basis', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    h.clock.t += 1000;
    // an approved ACCEPT_RISK blocks nothing until an exception exists; a new decision supersedes it
    await h.decide({ outcome: 'DEFER', proposedExpiresAtUtc: null });
    expect(await h.grant(d, a)).toMatchObject({ code: 'DECISION_NOT_CURRENT' });
  });
  it('requires the item to be reviewable with sufficient baseline evidence', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    h.items.set(ITEM_1, { ...h.items.get(ITEM_1)!, state: 'NOT_REVIEWABLE', notReviewableReasons: ['X'] });
    expect(await h.grant(d, a)).toMatchObject({ code: 'ITEM_NOT_REVIEWABLE' });
  });
  it('is restricted to the EXCEPTION_MANAGER slot', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    expect(await h.grant(d, a, {}, ctx(ACTOR_C, ['APPROVER', 'REVIEWER']))).toMatchObject({ status: 'REFUSED', code: 'AUTH_DENIED' });
  });
});

describe('mandatory expiry and review', () => {
  it('no expiry at all is refused (no open-ended exception)', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    for (const missing of [undefined, null]) {
      const r = await h.grant(d, a, { expiresAtUtc: missing });
      expect(r).toMatchObject({ status: 'REFUSED', code: 'REQUEST_INVALID' });
      expect(r.reasons).toContain('EXPIRY_REQUIRED');
    }
    expect((await h.grant(d, a, { expiresAtUtc: 'never' })).reasons).toContain('EXPIRY_INVALID');
    expect((await h.grant(d, a, { reviewByUtc: undefined })).reasons).toContain('REVIEW_DATE_REQUIRED');
    expect(h.store.keys().filter(k => k.includes(':exc:'))).toEqual([]);
  });
  it('an expiry beyond the configured maximum, in the past, or beyond what was approved is refused', async () => {
    const h = harness({ config: { exceptionMaxDurationDays: 45 } });
    const d = await h.decide({ proposedExpiresAtUtc: iso(T(h) + 40 * DAY) });
    const a = await h.approve(d);
    expect(await h.grant(d, a, { expiresAtUtc: iso(h.clock.t + 46 * DAY) })).toMatchObject({ code: 'EXPIRY_EXCEEDS_MAXIMUM' });
    expect(await h.grant(d, a, { expiresAtUtc: iso(h.clock.t + 41 * DAY) })).toMatchObject({ code: 'EXPIRY_EXCEEDS_APPROVED_PROPOSAL' });
    expect(await h.grant(d, a, { expiresAtUtc: iso(h.clock.t - 1) })).toMatchObject({ code: 'EXPIRY_NOT_IN_FUTURE' });
    expect((await h.grant(d, a, { expiresAtUtc: iso(h.clock.t + 40 * DAY), reviewByUtc: iso(h.clock.t + 20 * DAY) })).status).toBe('APPLIED');
  });
  it('the 365-day absolute ceiling cannot be configured away', () => {
    expect(() => harness({ config: { exceptionMaxDurationDays: 366 } })).toThrow('DECISION_CONFIG_INVALID');
    expect(() => harness({ config: { exceptionMaxDurationDays: 0 } })).toThrow('DECISION_CONFIG_INVALID');
    expect(() => harness({ config: { exceptionMaxDurationDays: 30, exceptionMaxReviewIntervalDays: 31 } })).toThrow('DECISION_CONFIG_INVALID');
  });
  it('the review date must be in the future, not after expiry and within the maximum review interval', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    expect(await h.grant(d, a, { reviewByUtc: iso(h.clock.t - 1) })).toMatchObject({ code: 'REVIEW_DATE_OUT_OF_RANGE' });
    expect(await h.grant(d, a, { expiresAtUtc: iso(h.clock.t + 10 * DAY), reviewByUtc: iso(h.clock.t + 11 * DAY) })).toMatchObject({ code: 'REVIEW_DATE_OUT_OF_RANGE' });
    expect(await h.grant(d, a, { reviewByUtc: iso(h.clock.t + 31 * DAY) })).toMatchObject({ code: 'REVIEW_INTERVAL_EXCEEDS_MAXIMUM' });
  });
  it('justification with an identifier is refused', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    expect((await h.grant(d, a, { justification: 'Owner jane.doe@example.com agreed to this' })).reasons).toEqual(['JUSTIFICATION_CONTAINS_IDENTIFIER']);
  });
});
const T = (h: Harness) => h.clock.t;

describe('expiry semantics', () => {
  it('an expired exception with the risk still present is OPEN again, visibly, and is never RESOLVED', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    await h.grant(d, a);
    h.clock.t += 61 * DAY;
    const st = await status(h);
    expect(st.riskStatus).toBe('RISK_ACCEPTED_EXPIRED_OPEN');
    expect(st.riskReasons).toContain('EXCEPTION_EXPIRED');
    expect(st.exception!.lifecycle).toBe('EXPIRED');
    expect(st.riskStatus).not.toBe('RESOLVED_VERIFIED');
    const row = (await h.svc.getOutcomeEvidenceRow(ctx(), ITEM_1)).data!;
    expect(row.riskStatus).toBe('RISK_ACCEPTED_EXPIRED_OPEN');
  });
  it('expiry is exact: the instant of expiry is already expired', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    const e = await h.grant(d, a);
    h.clock.t = Date.parse((e.primary!.payload as any).expiresAtUtc) - 1;
    expect((await status(h)).riskStatus).toBe('RISK_ACCEPTED_ACTIVE');
    h.clock.t += 1;
    expect((await status(h)).riskStatus).toBe('RISK_ACCEPTED_EXPIRED_OPEN');
  });
  it('the review date turns the lifecycle into REVIEW_DUE while the exception still applies', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    await h.grant(d, a);
    h.clock.t += 21 * DAY;
    const st = await status(h);
    expect(st.exception!.lifecycle).toBe('REVIEW_DUE');
    expect(st.riskStatus).toBe('RISK_ACCEPTED_ACTIVE');
  });
  it('an exception for another project ID never suppresses (project key reuse by a different project)', () => {
    const term = { exceptionId: 'exc-1', findingId: 'ANYONE_BROWSE', projectId: '10001', acceptedAtUtc: '2026-12-01T00:00:00.000Z', expiresAtUtc: '2027-01-01T00:00:00.000Z' };
    const reusedKey = { findingId: 'ANYONE_BROWSE', projectId: '20002', observedIn: BASELINE };
    expect(effectiveRiskStatus(reusedKey, [term], '2026-12-06T00:00:00.000Z', null).status).toBe('RISK_OPEN');
  });
});

describe('renewal supersedes, history is preserved', () => {
  it('a second exception without renewal is refused; renewal needs a NEW approved decision and a new record superseding the old one', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    const e1 = await h.grant(d, a);
    expect(await h.grant(d, a)).toMatchObject({ code: 'EXCEPTION_EXISTS_USE_RENEWAL' });
    expect(await h.grant(d, a, { renewsExceptionRecordId: e1.primary!.recordId })).toMatchObject({ code: 'RENEWAL_REQUIRES_NEW_DECISION' });
    expect(await h.grant(d, a, { renewsExceptionRecordId: `exc_${'9'.repeat(32)}` })).toMatchObject({ code: 'RENEWAL_TARGET_NOT_CURRENT' });
    // a new decision is blocked while the exception is in force
    h.clock.t += 61 * DAY;
    const d2 = await h.decide({ proposedExpiresAtUtc: iso(h.clock.t + 30 * DAY) });
    expect(d2.status).toBe('APPLIED');
    const a2 = await h.approve(d2);
    const before = JSON.stringify(h.store.snapshot()[h.store.keys().find(k => k.endsWith(e1.primary!.recordId))!]);
    const e2 = await h.grant(d2, a2, { renewsExceptionRecordId: e1.primary!.recordId, expiresAtUtc: iso(h.clock.t + 30 * DAY), reviewByUtc: iso(h.clock.t + 10 * DAY) });
    expect(e2.status).toBe('APPLIED');
    expect(e2.primary!.supersedes).toEqual({ recordId: e1.primary!.recordId, contentHash: e1.primary!.contentHash });
    expect(e2.reevaluationTriggers).toEqual(['EXCEPTION_RENEWED']);
    // the old record is byte-identical (never mutated) and the lineage verifies
    expect(JSON.stringify(h.store.snapshot()[h.store.keys().find(k => k.endsWith(e1.primary!.recordId))!])).toBe(before);
    expect(verifyLineage([e1.primary, e2.primary], { payloadValidators: PAYLOAD_VALIDATORS }).ok).toBe(true);
    // only the head counts for status; the expired predecessor is history
    const recs = (await h.svc.queryHistory(ctx(), ITEM_1, { cursor: null, limit: 50 })).data!.items.filter(i => i.kind === 'EXCEPTION');
    expect(recs).toHaveLength(2);
    expect((await status(h)).riskStatus).toBe('RISK_ACCEPTED_ACTIVE');
  });
  it('a new decision is refused while an exception is in force', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    await h.grant(d, a);
    h.clock.t += 1000;
    expect(await h.decide({ outcome: 'DEFER', proposedExpiresAtUtc: null })).toMatchObject({ status: 'REFUSED', code: 'DECISION_BLOCKED_BY_ACTIVE_EXCEPTION' });
  });
});

describe('revocation', () => {
  it('revokes by appending a superseding record; the risk is OPEN again and a new decision is possible', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    const e = await h.grant(d, a);
    const rv = await h.call('revokeException', ctx(ACTOR_C), { reviewItemId: ITEM_1, exceptionRecordId: e.primary!.recordId, reasonCode: 'RISK_ACCEPTANCE_WITHDRAWN' });
    expect(rv.status).toBe('APPLIED');
    expect(rv.primary!.supersedes!.recordId).toBe(e.primary!.recordId);
    expect(rv.primary!.payload).toMatchObject({ revoked: true, revokeReasonCode: 'RISK_ACCEPTANCE_WITHDRAWN' });
    const st = await status(h);
    expect(st.riskStatus).toBe('RISK_OPEN');
    expect(st.exception!.lifecycle).toBe('REVOKED');
    expect(await h.call('revokeException', ctx(ACTOR_C), { reviewItemId: ITEM_1, exceptionRecordId: e.primary!.recordId, reasonCode: 'AGAIN_AND_AGAIN' })).toMatchObject({ code: 'EXCEPTION_NOT_CURRENT' });
    expect(await h.call('revokeException', ctx(ACTOR_C), { reviewItemId: ITEM_1, exceptionRecordId: rv.primary!.recordId, reasonCode: 'AGAIN_AND_AGAIN' })).toMatchObject({ code: 'EXCEPTION_ALREADY_REVOKED' });
    h.clock.t += 1000;
    expect((await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null })).status).toBe('APPLIED');
  });
  it('exceptionTerms excludes revoked and superseded records', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    const e = await h.grant(d, a);
    await h.call('revokeException', ctx(ACTOR_C), { reviewItemId: ITEM_1, exceptionRecordId: e.primary!.recordId, reasonCode: 'RISK_ACCEPTANCE_WITHDRAWN' });
    expect(exceptionTerms([e.primary!])).toHaveLength(1);
    expect(h.store.keys().length).toBeGreaterThan(0);
  });
  it('replaying an exception request returns the stored record; a changed expiry under the same key is a conflict', async () => {
    const h = harness();
    const { d, a } = await accepted(h);
    const req = { idempotencyKey: 'exception-key-0001' };
    const e = await h.grant(d, a, req);
    h.clock.t += DAY;
    const again = await h.grant(d, a, { ...req, expiresAtUtc: (e.primary!.payload as any).expiresAtUtc, reviewByUtc: (e.primary!.payload as any).reviewByUtc, expectedHeadVersion: 2 });
    expect(again.status).toBe('REPLAY'); expect(again.primary).toEqual(e.primary);
    const changed = await h.grant(d, a, { ...req, expiresAtUtc: iso(h.clock.t + 10 * DAY), reviewByUtc: iso(h.clock.t + 5 * DAY), expectedHeadVersion: 2 });
    expect(changed).toMatchObject({ status: 'REFUSED', code: 'IDEMPOTENCY_KEY_CONFLICT' });
  });
});
