/** Lane 3B: service-level authority (sealed server-issued context), owner-approved defaults, disclosure flag, severity deadlines, freshness never sufficient alone. */
import { describe, it, expect } from 'vitest';
import { DecisionService, InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { ACTOR_A, ACTOR_B, ACTOR_C, DAY, FRESH, ITEM_1, SEALER, TENANT, INVOCATION, VERIFIER, ctx, harness, iso, issueFor, item, resolvedObs, sealerFor, type Harness } from '../../../__mocks__/decisions-fixtures';
import { BASELINE } from '../../../__mocks__/decisions-fixtures';
import { completeCoverage } from '../../../__mocks__/enterprise-fixtures';

const denied = (r: any, reason: string) => expect(r).toMatchObject({ status: 'REFUSED', code: 'AUTH_DENIED', reasons: [reason] });

describe('service refuses unsealed, foreign, stale and escalated authority and reads nothing', () => {
  it('stale authority (valid seal, expired), clock regression, wrong tenant, wrong invocation, wrong secret, capability escalation', async () => {
    const h = harness();
    const good = ctx(ACTOR_A);
    h.clock.t += 60_000;
    denied(await h.decide({}, good), 'STALE_AUTHORITY');
    h.clock.t -= 120_000;
    denied(await h.decide({}, good), 'STALE_AUTHORITY');          // clock regression: context from the future
    h.clock.t += 60_000;
    denied(await h.decide({}, issueFor(ACTOR_A, ['REVIEWER'], { tenantId: 'tenant-other-0002' }).context), 'TENANT_MISMATCH');
    denied(await h.decide({}, issueFor(ACTOR_A, ['REVIEWER'], { invocationId: 'invocation-other-02' }).context), 'STALE_AUTHORITY');
    denied(await h.decide({}, issueFor(ACTOR_A, ['REVIEWER'], {}, sealerFor('attacker')).context), 'ROLE_NOT_ASSIGNED');
    const reviewerOnly = ctx(ACTOR_A, ['REVIEWER']);
    denied(await h.decide({}, { ...reviewerOnly, capabilities: [...reviewerOnly.capabilities, 'APPROVE'], roles: ['APPROVER', 'REVIEWER'] }), 'ROLE_NOT_ASSIGNED');
    expect(h.store.stats.gets).toBe(0); expect(h.itemCalls.n).toBe(0);
  });
  it('a context copied to another actor cannot attribute a decision to them', async () => {
    const h = harness();
    denied(await h.decide({}, { ...ctx(ACTOR_A), actor: ACTOR_B }), 'ROLE_NOT_ASSIGNED');
  });
  it('an administrator revoked between invocations: NOT_ADMIN/CHECK_FAILED/MALFORMED mint nothing; the old context is dead in the next invocation', async () => {
    const h = harness();
    const old = ctx(ACTOR_A);
    for (const adminCheck of ['NOT_ADMIN', 'CHECK_FAILED', 'MALFORMED']) expect(issueFor(ACTOR_A, ['REVIEWER'], { adminCheck, capabilities: ['CONFIGURE'] }).ok).toBe(false);   // administrator-only: a revoked administrator mints nothing
    const next = new DecisionService({ store: h.store, clock: h.clock, auth: { ...VERIFIER, invocationId: 'invocation-test-0002' }, reviewItems: { getReviewItem: async () => item() }, campaigns: { getCampaignSignoff: async () => null }, evidence: { observe: async () => ({ availability: 'MISSING' }) } } as any);
    expect(await next.getItemStatus(old, ITEM_1)).toMatchObject({ status: 'REFUSED', code: 'AUTH_DENIED', reasons: ['STALE_AUTHORITY'] });
  });
  it('reads are authority-gated with the same rules', async () => {
    const h = harness();
    const c = ctx(ACTOR_A);
    h.clock.t += 61_000;
    expect(await h.svc.queryHistory(c, ITEM_1, { cursor: null, limit: 5 })).toMatchObject({ status: 'REFUSED', code: 'AUTH_DENIED', reasons: ['STALE_AUTHORITY'] });
  });
  it('the service needs a verifier', () => {
    expect(() => new DecisionService({ store: new InMemoryGovernanceStore(), clock: { nowMs: () => 0 }, reviewItems: {} as any, campaigns: {} as any, evidence: {} as any } as any)).toThrow('DECISION_SERVICE_DEPENDENCY_MISSING');
    void SEALER; void TENANT; void INVOCATION;
  });
});

describe('owner-approved product defaults at service level', () => {
  const bare = (h: Harness, config?: unknown) => new DecisionService({ store: h.store, clock: h.clock, auth: VERIFIER, reviewItems: { getReviewItem: async (id: string) => h.items.get(id) ?? null }, campaigns: { getCampaignSignoff: async () => null }, evidence: { observe: async () => ({ availability: 'MISSING' }) }, config } as any);
  it('a service built without a config uses the defaults: separation required, 90-day exceptions, 24 h freshness', async () => {
    const h = harness();
    const svc = bare(h);
    const both = ctx(ACTOR_A, ['REVIEWER', 'APPROVER']);
    const d = await svc.recordDecision(both, { reviewItemId: ITEM_1, findingId: 'ANYONE_BROWSE', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration.', expectedEvidenceContentHash: BASELINE.contentHash, proposedExpiresAtUtc: iso(h.clock.t + 91 * DAY), expectedHeadVersion: 0, idempotencyKey: 'default-key-0001' });
    expect(d).toMatchObject({ status: 'REFUSED', code: 'EXPIRY_EXCEEDS_MAXIMUM' });
    const ok = await svc.recordDecision(both, { reviewItemId: ITEM_1, findingId: 'ANYONE_BROWSE', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration.', expectedEvidenceContentHash: BASELINE.contentHash, proposedExpiresAtUtc: iso(h.clock.t + 90 * DAY), expectedHeadVersion: 0, idempotencyKey: 'default-key-0002' });
    expect(ok.status).toBe('APPLIED');
    const self = await svc.recordApproval(both, { subjectKind: 'ITEM', subjectId: ITEM_1, targetRecordId: ok.primary!.recordId, targetContentHash: ok.primary!.contentHash, outcome: 'APPROVED', expectedHeadVersion: 1, idempotencyKey: 'default-key-0003' });
    expect(self).toMatchObject({ status: 'REFUSED', code: 'SEPARATION_OF_DUTIES_VIOLATION' });
  });
  it('an invalid config is refused at construction', () => {
    const h = harness();
    expect(() => bare(h, { exceptionMaxDurationDays: 120 })).toThrow('DECISION_CONFIG_INVALID');
  });
  it('the same actor holding every role slot in ONE context is one actor: no bypass through slots', async () => {
    const h = harness();
    const everything = ctx(ACTOR_A);                                        // REVIEWER + APPROVER + EXCEPTION_MANAGER + REMEDIATION_MANAGER
    const d = await h.decide({}, everything);
    expect(await h.approve(d, {}, everything)).toMatchObject({ code: 'SEPARATION_OF_DUTIES_VIOLATION', reasons: ['SELF_APPROVAL_PROHIBITED'] });
    expect(await h.approve(d, {}, ctx(ACTOR_A, ['APPROVER']))).toMatchObject({ code: 'SEPARATION_OF_DUTIES_VIOLATION' });  // same actor in a second context too
  });
});

describe('disclosure flag independentApprovalEstablished', () => {
  it('SEPARATED records carry true; SINGLE_ADMIN opt-in records carry a permanent false, surfaced in the outcome-evidence row', async () => {
    const sep = harness();
    const d1 = await sep.decide(); const a1 = await sep.approve(d1); const e1 = await sep.grant(d1, a1);
    expect(a1.primary!.payload).toMatchObject({ independentApprovalEstablished: true });
    expect(e1.primary!.payload).toMatchObject({ independentApprovalEstablished: true });
    expect((await sep.svc.getOutcomeEvidenceRow(ctx(), ITEM_1)).data).toMatchObject({ independentApprovalEstablished: true, approval: { independentApprovalEstablished: true }, exception: { independentApprovalEstablished: true } });

    const one = harness({ config: { sod: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true } } });
    const both = () => ctx(ACTOR_A, ['REVIEWER', 'APPROVER', 'EXCEPTION_MANAGER']);
    const d = await one.decide({}, both()); const a = await one.approve(d, {}, both()); const e = await one.grant(d, a, {}, both());
    expect(a.primary!.payload).toMatchObject({ separation: 'SINGLE_ADMIN', independentApprovalEstablished: false });
    expect(e.primary!.payload).toMatchObject({ separation: 'SINGLE_ADMIN', independentApprovalEstablished: false });
    const row = (await one.svc.getOutcomeEvidenceRow(ctx(), ITEM_1)).data!;
    expect(row.independentApprovalEstablished).toBe(false);
    expect(row.approval).toMatchObject({ separationVerified: false, independentApprovalEstablished: false });
    expect(row.exception).toMatchObject({ independentApprovalEstablished: false });
  });
  it('a different actor in SINGLE_ADMIN_ALLOWED mode is SEPARATED and true; no approval at all is never an established approval', async () => {
    const h = harness({ config: { sod: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true } } });
    const d = await h.decide();
    expect((await h.svc.getOutcomeEvidenceRow(ctx(), ITEM_1)).data!.independentApprovalEstablished).toBe(false);
    const a = await h.approve(d);
    expect(a.primary!.payload).toMatchObject({ separation: 'SEPARATED', independentApprovalEstablished: true });
    const rej = harness(); const dr = await rej.decide();
    expect((await rej.approve(dr, { outcome: 'REJECTED', reason: 'Not acceptable as written.' })).primary!.payload).toMatchObject({ independentApprovalEstablished: false });
  });
});

describe('renewal is a new authorised record, never an in-place extension', () => {
  it('the service has no update/extend method; a renewal carries justification, scope, expiry and an evidence reference and needs its own approval', async () => {
    const h = harness();
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(h.svc)).filter(n => /extend|update|edit|prolong/i.test(n))).toEqual([]);
    const d = await h.decide(); const a = await h.approve(d); const e1 = await h.grant(d, a);
    // extending by re-submitting with a later expiry under the same decision is refused
    expect(await h.grant(d, a, { renewsExceptionRecordId: e1.primary!.recordId, expiresAtUtc: iso(h.clock.t + 59 * DAY), reviewByUtc: iso(h.clock.t + 30 * DAY) })).toMatchObject({ code: 'RENEWAL_REQUIRES_NEW_DECISION' });
    h.clock.t += 61 * DAY;
    const d2 = await h.decide({ proposedExpiresAtUtc: iso(h.clock.t + 30 * DAY) });
    const a2 = await h.approve(d2);
    expect(await h.grant(d2, a2, { renewsExceptionRecordId: e1.primary!.recordId, expiresAtUtc: iso(h.clock.t + 30 * DAY), reviewByUtc: iso(h.clock.t + 10 * DAY) }, ctx(ACTOR_C, ['REVIEWER']))).toMatchObject({ code: 'AUTH_DENIED' });
    const e2 = await h.grant(d2, a2, { renewsExceptionRecordId: e1.primary!.recordId, expiresAtUtc: iso(h.clock.t + 30 * DAY), reviewByUtc: iso(h.clock.t + 10 * DAY) });
    expect(e2.status).toBe('APPLIED');
    expect(e2.primary!.payload).toMatchObject({ scope: 'FINDING_IN_PROJECT', findingId: 'ANYONE_BROWSE', projectId: '10001', renewsRecordId: e1.primary!.recordId });
    expect((e2.primary!.payload as any).justification.length).toBeGreaterThan(9);
    expect((e2.primary!.payload as any).evidence).toMatchObject({ snapshotId: '100' });
    expect(e2.primary!.recordId).not.toBe(e1.primary!.recordId);
  });
});

describe('remediation deadlines from customer policy by severity', () => {
  it('a deadline later than the configured days for the priority is refused; within it is accepted; stricter than the global maximum', async () => {
    const h = harness({ config: { remediationDeadlineDaysBySeverity: { CRITICAL: 7, HIGH: 30 } } });
    await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null });
    expect(await h.plan({ priority: 'CRITICAL', deadlineUtc: iso(h.clock.t + 8 * DAY) })).toMatchObject({ code: 'DEADLINE_EXCEEDS_SEVERITY_MAXIMUM' });
    expect(await h.plan({ priority: 'CRITICAL', deadlineUtc: iso(h.clock.t + 91 * DAY) })).toMatchObject({ code: 'DEADLINE_EXCEEDS_MAXIMUM' });
    expect((await h.plan({ priority: 'CRITICAL', deadlineUtc: iso(h.clock.t + 7 * DAY) })).status).toBe('APPLIED');
  });
  it('priorities without a configured entry are bounded only by the maximum', async () => {
    const h = harness({ config: { remediationDeadlineDaysBySeverity: { CRITICAL: 7 } } });
    await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null });
    expect((await h.plan({ priority: 'LOW', deadlineUtc: iso(h.clock.t + 90 * DAY) })).status).toBe('APPLIED');
  });
});

describe('freshness alone never establishes verified remediation', () => {
  async function ready(h: Harness) {
    await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null }); h.clock.t += 1000; await h.plan(); h.clock.t += 1000; await h.plan({ status: 'PENDING_VERIFICATION' }); h.clock.t += 1000;
  }
  const fresh = (h: Harness, over: Record<string, unknown> = {}) => FRESH({ collectedAtUtc: iso(h.clock.t - 60_000), ...over });
  it('evidence collected a minute ago still yields NOT_VERIFIABLE or STILL_PRESENT unless sufficiency, identity and an observed change all hold', async () => {
    const h = harness({ config: { verificationMaxAgeMs: 24 * 3_600_000 } });
    await ready(h);
    const cases: Array<[any, string]> = [
      [resolvedObs({ evidenceRef: fresh(h, { coverage: completeCoverage({ historyTruncated: true }) }) }), 'NOT_VERIFIABLE'],        // fresh, not sufficient
      [resolvedObs({ evidenceRef: fresh(h, { contentHash: BASELINE.contentHash }) }), 'NOT_VERIFIABLE'],                              // fresh, no observed change
      [resolvedObs({ evidenceRef: fresh(h), projectId: '99999' }), 'NOT_VERIFIABLE'],                                                  // fresh, wrong identity
      [resolvedObs({ evidenceRef: fresh(h), lifecycleState: 'RISK_REMAINS' }), 'STILL_PRESENT'],                                       // fresh, risk still there
      [resolvedObs({ evidenceRef: fresh(h), lifecycleState: 'COVERAGE_INCOMPLETE' }), 'NOT_VERIFIABLE'],                               // fresh, classifier cannot say
    ];
    for (const [obs, expected] of cases) {
      h.clock.t += 1000;
      const r = await h.verify(obs, { candidateSnapshotId: `s${h.n.v}` });
      expect(r.status).toBe('APPLIED');
      expect((r.primary!.payload as any).outcome).toBe(expected);
      expect((r.primary!.payload as any).outcome).not.toBe('VERIFIED');
    }
  });
  it('with the 24 h default window, evidence a little over a day old is stale even when everything else is right', async () => {
    const h = harness({ config: { verificationMaxAgeMs: 24 * 3_600_000 } });
    await ready(h);
    const r = await h.verify(resolvedObs({ evidenceRef: FRESH({ collectedAtUtc: iso(h.clock.t - 24 * 3_600_000 - 1) }) }));
    expect((r.primary!.payload as any)).toMatchObject({ outcome: 'NOT_VERIFIABLE', reasonCodes: ['EVIDENCE_STALE'] });
    const r2 = await h.verify(resolvedObs({ evidenceRef: FRESH({ snapshotId: '201', contentHash: 'e'.repeat(64), collectedAtUtc: iso(h.clock.t - 24 * 3_600_000 + 1000) }) }), { candidateSnapshotId: '201' });
    expect((r2.primary!.payload as any).outcome).toBe('VERIFIED');
  });
});
