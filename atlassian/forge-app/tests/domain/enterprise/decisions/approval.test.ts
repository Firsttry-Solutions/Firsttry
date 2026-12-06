/** Lane 3B: approval, rejection, escalation (kind APPROVAL) and segregation of duties as enforced by the service. */
import { describe, it, expect } from 'vitest';
import { SEALER, issueFor, ACTOR_A, ACTOR_B, ACTOR_C, CAMPAIGN_1, ITEM_1, ctx, harness } from '../../../__mocks__/decisions-fixtures';
import { NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { issueAuthContext } from '../../../../src/domain/enterprise/decisions';

describe('approval by a different actor', () => {
  it('approves a decision, records SEPARATED, and the decision becomes APPROVED', async () => {
    const h = harness();
    const d = await h.decide();
    const a = await h.approve(d);
    expect(a.status).toBe('APPLIED');
    expect(a.primary!.kind).toBe('APPROVAL');
    expect(a.primary!.payload).toMatchObject({ outcome: 'APPROVED', separation: 'SEPARATED', reviewItemId: ITEM_1, campaignId: null, target: { kind: 'DECISION', recordId: d.primary!.recordId, contentHash: d.primary!.contentHash } });
    expect(a.primary!.actor).toEqual(ACTOR_B);
    expect(a.audit[0]).toMatchObject({ kind: 'APPROVAL_RECORD', capability: 'APPROVE', outcome: 'ALLOWED' });
    const st = await h.svc.getItemStatus(ctx(), ITEM_1);
    expect(st.data!.decision).toMatchObject({ outcome: 'ACCEPT_RISK', state: 'APPROVED' });
  });
  it('a decision that needs approval is PENDING_APPROVAL until approved', async () => {
    const h = harness();
    await h.decide();
    expect((await h.svc.getItemStatus(ctx(), ITEM_1)).data!.decision!.state).toBe('PENDING_APPROVAL');
  });
});

describe('segregation of duties', () => {
  it('self approval is prohibited where separation is required: nothing is written', async () => {
    const h = harness();
    const both = ctx(ACTOR_A, ['REVIEWER', 'APPROVER']);
    const d = await h.decide({}, both);
    const before = h.store.snapshot();
    const a = await h.approve(d, {}, both);
    expect(a).toMatchObject({ status: 'REFUSED', code: 'SEPARATION_OF_DUTIES_VIOLATION', reasons: ['SELF_APPROVAL_PROHIBITED'] });
    expect(a.audit[0]).toMatchObject({ outcome: 'FAILED', reasonCode: 'SEPARATION_OF_DUTIES_VIOLATION' });
    expect(h.store.snapshot()).toEqual(before);
  });
  it('approver who is also a reviewer through TWO actors (earlier decision in the lineage) is refused', async () => {
    const h = harness();
    await h.decide({ outcome: 'DEFER', proposedExpiresAtUtc: null }, ctx(ACTOR_A));          // reviewer A
    h.clock.t += 1000;
    const d2 = await h.decide({}, ctx(ACTOR_B));                                              // reviewer B supersedes
    const a = await h.approve(d2, {}, ctx(ACTOR_A));                                          // A approves B's decision
    expect(a).toMatchObject({ status: 'REFUSED', code: 'SEPARATION_OF_DUTIES_VIOLATION', reasons: ['SELF_APPROVAL_PROHIBITED'] });
    expect((await h.approve(d2, {}, ctx(ACTOR_C))).status).toBe('APPLIED');
  });
  it('the single-administrator policy allows it but records the permanent SINGLE_ADMIN flag, never SEPARATED', async () => {
    const h = harness({ config: { sod: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true } } });
    const both = ctx(ACTOR_A, ['REVIEWER', 'APPROVER']);
    const d = await h.decide({}, both);
    const a = await h.approve(d, {}, both);
    expect(a.status).toBe('APPLIED');
    expect(a.primary!.payload).toMatchObject({ separation: 'SINGLE_ADMIN' });
    const row = await h.svc.getOutcomeEvidenceRow(ctx(), ITEM_1);
    expect(row.data!.approval).toMatchObject({ separation: 'SINGLE_ADMIN', separationVerified: false });
  });
  it('an unattributed approver is denied by authorisation (NO_IDENTITY)', async () => {
    const h = harness();
    const d = await h.decide();
    expect(issueFor(NO_ACTOR, ['APPROVER'])).toMatchObject({ ok: false, reason: 'NO_IDENTITY' });
    const handBuilt = { ...ctx(ACTOR_B, ['APPROVER']), actor: NO_ACTOR };
    const a = await h.approve(d, {}, handBuilt);
    expect(a).toMatchObject({ status: 'REFUSED', code: 'AUTH_DENIED' });
    void issueAuthContext; void SEALER;
  });
  it('a reviewer without the APPROVER slot cannot approve; a forged slot does nothing', async () => {
    const h = harness();
    const d = await h.decide();
    expect((await h.approve(d, {}, ctx(ACTOR_B, ['REVIEWER']))).code).toBe('AUTH_DENIED');
    expect((await h.approve(d, {}, { actor: ACTOR_B, roles: ['APPROVER'] })).code).toBe('AUTH_DENIED');
  });
  it('an erased (unattributed) reviewer record proves no separation and blocks approval', async () => {
    const h = harness();
    const d = await h.decide({}, ctx(ACTOR_A));
    // simulate identity erasure: rewrite the stored decision with actor NONE (the content hash does not cover the actor)
    const key = h.store.keys().find(k => k.includes(':dec:'))!;
    const cell = JSON.parse(h.store.snapshot()[key].value);
    cell.actor = { kind: 'NONE', ref: null };
    await h.store.transact([{ key, expectVersion: 1, value: JSON.stringify(cell) }]);
    const a = await h.approve(d);
    expect(a).toMatchObject({ status: 'REFUSED', code: 'SEPARATION_OF_DUTIES_VIOLATION', reasons: ['NO_IDENTITY'] });
  });
});

describe('rejection and escalation', () => {
  it('a rejection needs a bounded reason and makes the decision REJECTED; approving afterwards is refused as final', async () => {
    const h = harness();
    const d = await h.decide();
    expect((await h.approve(d, { outcome: 'REJECTED' })).reasons).toContain('REJECTION_REASON_NOT_A_STRING');
    expect((await h.approve(d, { outcome: 'REJECTED', reason: 'no' })).reasons).toContain('REJECTION_REASON_TOO_SHORT');
    const r = await h.approve(d, { outcome: 'REJECTED', reason: 'Evidence does not support the business need.' });
    expect(r.status).toBe('APPLIED');
    expect(r.primary!.payload).toMatchObject({ outcome: 'REJECTED', separation: 'NOT_APPLICABLE', reason: 'Evidence does not support the business need.' });
    expect((await h.svc.getItemStatus(ctx(), ITEM_1)).data!.decision!.state).toBe('REJECTED');
    expect(await h.approve(d)).toMatchObject({ status: 'REFUSED', code: 'TARGET_ALREADY_FINAL' });
  });
  it('a rejection reason containing an e-mail address is refused', async () => {
    const h = harness();
    const d = await h.decide();
    expect((await h.approve(d, { outcome: 'REJECTED', reason: 'Discussed with jane.doe@example.com already' })).reasons).toEqual(['REJECTION_REASON_CONTAINS_IDENTIFIER']);
  });
  it('an escalation needs a reason code, leaves the decision ESCALATED, and can still be approved afterwards', async () => {
    const h = harness();
    const d = await h.decide();
    expect((await h.approve(d, { outcome: 'ESCALATED' })).reasons).toContain('ESCALATION_REASON_REQUIRED');
    expect((await h.approve(d, { outcome: 'ESCALATED', reasonCode: 'MADE_UP' })).reasons).toContain('ESCALATION_REASON_REQUIRED');
    const e = await h.approve(d, { outcome: 'ESCALATED', reasonCode: 'NO_SEPARATE_APPROVER' });
    expect(e.status).toBe('APPLIED');
    expect(e.primary!.payload).toMatchObject({ outcome: 'ESCALATED', reasonCode: 'NO_SEPARATE_APPROVER', separation: 'NOT_APPLICABLE' });
    expect((await h.svc.getItemStatus(ctx(), ITEM_1)).data!.decision!.state).toBe('ESCALATED');
    expect((await h.approve(d)).status).toBe('APPLIED');
  });
  it('a reason text on an approval or a reason code on a rejection is refused', async () => {
    const h = harness();
    const d = await h.decide();
    expect((await h.approve(d, { reason: 'Looks fine to me, approving.' })).reasons).toContain('REASON_TEXT_ONLY_FOR_REJECTION');
    expect((await h.approve(d, { outcome: 'REJECTED', reason: 'Not acceptable as written.', reasonCode: 'OVERDUE' })).reasons).toContain('REASON_CODE_ONLY_FOR_ESCALATION');
  });
});

describe('approval targets', () => {
  it('approving a superseded decision, a wrong hash or an unknown record is refused', async () => {
    const h = harness();
    const d1 = await h.decide({ outcome: 'DEFER', proposedExpiresAtUtc: null });
    h.clock.t += 1000;
    const d2 = await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null });
    expect(await h.approve(d1)).toMatchObject({ status: 'REFUSED', code: 'TARGET_SUPERSEDED' });
    expect(await h.approve(d2, { targetContentHash: 'e'.repeat(64) })).toMatchObject({ status: 'REFUSED', code: 'TARGET_HASH_MISMATCH' });
    expect(await h.approve(d2, { targetRecordId: `dec_${'9'.repeat(32)}` })).toMatchObject({ status: 'REFUSED', code: 'TARGET_NOT_FOUND' });
  });
  it('approval is refused when the item is no longer reviewable (rejection stays possible)', async () => {
    const h = harness();
    const d = await h.decide();
    h.items.set(ITEM_1, { ...h.items.get(ITEM_1)!, state: 'NOT_REVIEWABLE', notReviewableReasons: ['BASELINE_COVERAGE_NOT_COMPLETE'] });
    expect(await h.approve(d)).toMatchObject({ status: 'REFUSED', code: 'ITEM_NOT_REVIEWABLE' });
    expect((await h.approve(d, { outcome: 'REJECTED', reason: 'Baseline is no longer reliable.' })).status).toBe('APPLIED');
  });
  it('replaying an approval returns the stored record', async () => {
    const h = harness();
    const d = await h.decide();
    const a = await h.approve(d, { idempotencyKey: 'approval-key-0001' });
    const b = await h.approve(d, { idempotencyKey: 'approval-key-0001', expectedHeadVersion: 1 });
    expect(b.status).toBe('REPLAY'); expect(b.primary).toEqual(a.primary);
  });
});

describe('campaign sign-off approval', () => {
  const view = (over: Record<string, unknown> = {}) => ({ campaignId: CAMPAIGN_1, recordId: CAMPAIGN_1, contentHash: '7'.repeat(64), state: 'OPEN_FOR_SIGNOFF' as const, reviewerActors: [ACTOR_A, ACTOR_B], ...over });
  const signoff = (h: any, auth: unknown, over: Record<string, unknown> = {}) => h.call('recordApproval', auth, { subjectKind: 'CAMPAIGN', subjectId: CAMPAIGN_1, targetRecordId: CAMPAIGN_1, targetContentHash: '7'.repeat(64), outcome: 'APPROVED', ...over });
  it('a campaign reviewer cannot sign it off; another actor can, with a campaign-bound record', async () => {
    const h = harness(); h.campaigns.set(CAMPAIGN_1, view());
    expect(await signoff(h, ctx(ACTOR_B))).toMatchObject({ status: 'REFUSED', code: 'SEPARATION_OF_DUTIES_VIOLATION' });
    const ok = await signoff(h, ctx(ACTOR_C));
    expect(ok.status).toBe('APPLIED');
    expect(ok.primary!.payload).toMatchObject({ target: { kind: 'CAMPAIGN_SIGNOFF', recordId: CAMPAIGN_1 }, campaignId: CAMPAIGN_1, reviewItemId: null, separation: 'SEPARATED' });
    expect(await signoff(h, ctx(ACTOR_C))).toMatchObject({ status: 'REFUSED', code: 'TARGET_ALREADY_FINAL' });
  });
  it('unknown, closed or hash-mismatched campaigns are refused', async () => {
    const h = harness();
    expect(await signoff(h, ctx(ACTOR_C))).toMatchObject({ code: 'CAMPAIGN_NOT_FOUND' });
    h.campaigns.set(CAMPAIGN_1, view({ state: 'NOT_OPEN' }));
    expect(await signoff(h, ctx(ACTOR_C))).toMatchObject({ code: 'CAMPAIGN_NOT_OPEN_FOR_SIGNOFF' });
    h.campaigns.set(CAMPAIGN_1, view({ contentHash: '8'.repeat(64) }));
    expect(await signoff(h, ctx(ACTOR_C))).toMatchObject({ code: 'TARGET_HASH_MISMATCH' });
  });
  it('item and campaign ids are not interchangeable', async () => {
    const h = harness();
    expect((await h.call('recordApproval', ctx(ACTOR_C), { subjectKind: 'CAMPAIGN', subjectId: ITEM_1, targetRecordId: CAMPAIGN_1, targetContentHash: '7'.repeat(64), outcome: 'APPROVED' })).reasons).toContain('SUBJECT_ID_INVALID');
  });
});
