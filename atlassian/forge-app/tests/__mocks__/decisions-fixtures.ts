/** Lane 3B test harness: ports, fixtures and an auto-versioning caller. Synthetic values only; no real identifiers, no clock, no network. */
import { createHmac } from 'crypto';
import { derivePseudonym } from '../../src/domain/enterprise/actorRef';
import { DecisionService, InMemoryGovernanceStore, issueAuthContext, type AuthSealer, type AuthVerifier, type DecisionConfig, type ReviewItemView, type EvidenceObservation, type CampaignSignoffView, type MutationResult } from '../../src/domain/enterprise/decisions';
import { completeCoverage, mkRef, testHmac } from './enterprise-fixtures';

export const DAY = 86_400_000;
export const T0 = Date.parse('2026-12-06T10:00:00.000Z');
/** Fixture formatter: an unrepresentable instant (used to feed hostile clocks) maps to a fixed far-future date so request builders never throw. */
export const iso = (ms: number): string => (Number.isFinite(ms) && Math.abs(ms) < 8.6e15 ? new Date(ms).toISOString() : '2999-01-01T00:00:00.000Z');
export const ACTOR_A = derivePseudonym('acct-alpha', testHmac());
export const ACTOR_B = derivePseudonym('acct-beta', testHmac());
export const ACTOR_C = derivePseudonym('acct-gamma', testHmac());
export const ALL_ROLES = ['REVIEWER', 'APPROVER', 'EXCEPTION_MANAGER', 'REMEDIATION_MANAGER', 'AUDITOR'];
/** Test sealer: HMAC under a closure-held secret, exactly like a per-invocation provider. */
export const sealerFor = (secret = 'unit-test-seal-secret-not-real'): AuthSealer => ({ seal: (m: string) => createHmac('sha256', secret).update(m, 'utf8').digest('hex') });
export const SEALER = sealerFor();
export const TENANT = 'tenant-test-0001';
export const INVOCATION = 'invocation-test-0001';
export const VERIFIER: AuthVerifier = { sealer: SEALER, tenantId: TENANT, invocationId: INVOCATION };
const CAP_FOR: Record<string, string> = { REVIEWER: 'REVIEW', APPROVER: 'APPROVE', EXCEPTION_MANAGER: 'MANAGE_EXCEPTIONS', REMEDIATION_MANAGER: 'MANAGE_REMEDIATION', AUDITOR: 'VIEW_AUDIT_HISTORY' };
/** Clock the next issued contexts are stamped with: the harness sets it, so a context is issued "now" (60 s lifetime) at the moment a test builds it. */
export const fixtureClock = { nowMs: () => T0 };
export const issueFor = (actor: any, roles: string[], over: Record<string, unknown> = {}, sealer: AuthSealer = SEALER) => issueAuthContext({
  tenantId: TENANT, invocationId: INVOCATION, actor, adminCheck: 'VERIFIED_ADMIN', roles, capabilities: roles.map(r => CAP_FOR[r]), issuedAtMs: fixtureClock.nowMs(), ...over,
} as any, sealer);
export const ctx = (actor = ACTOR_A, roles: string[] = ALL_ROLES, over: Record<string, unknown> = {}, sealer: AuthSealer = SEALER) => issueFor(actor, roles, over, sealer).context!;

export const ITEM_1 = `rvw_${'1'.repeat(32)}`;
export const ITEM_2 = `rvw_${'2'.repeat(32)}`;
export const CAMPAIGN_1 = `cmp_${'c'.repeat(32)}`;
export const POLICY = { policyId: 'pol-access', version: 3, contentHash: 'd'.repeat(64) };
export const BASELINE = mkRef({ snapshotId: '100', contentHash: 'a'.repeat(64), collectedAtUtc: '2026-11-01T10:00:00.000Z' });
export const FRESH = (over: Record<string, unknown> = {}) => mkRef({ snapshotId: '200', contentHash: 'b'.repeat(64), collectedAtUtc: '2026-12-05T10:00:00.000Z', ...over });

export const item = (over: Partial<ReviewItemView> = {}): ReviewItemView => ({
  reviewItemId: ITEM_1, campaignId: null, state: 'REVIEWABLE', notReviewableReasons: [], findingId: 'ANYONE_BROWSE', projectId: '10001', observedIn: BASELINE, policyVersion: POLICY, ...over,
} as ReviewItemView);

export const CONFIG: DecisionConfig = { sod: { mode: 'SEPARATION_REQUIRED' }, exceptionMaxDurationDays: 90, exceptionMaxReviewIntervalDays: 30, remediationMaxDays: 90, remediationDeadlineDaysBySeverity: {}, verificationMaxAgeMs: 14 * DAY };

export interface Harness {
  svc: DecisionService; store: InMemoryGovernanceStore; clock: { t: number; nowMs(): number };
  items: Map<string, ReviewItemView>; campaigns: Map<string, CampaignSignoffView>; observations: Array<EvidenceObservation | Error>; observeCalls: any[]; itemCalls: { n: number };
  versions: Map<string, number>; n: { v: number };
  call(method: 'recordDecision' | 'recordApproval' | 'createException' | 'revokeException' | 'saveRemediation' | 'submitVerification', auth: unknown, req: Record<string, unknown>): Promise<MutationResult>;
  decide(over?: Record<string, unknown>, auth?: unknown): Promise<MutationResult>;
  approve(decision: MutationResult, over?: Record<string, unknown>, auth?: unknown): Promise<MutationResult>;
  grant(decision: MutationResult, approval: MutationResult, over?: Record<string, unknown>, auth?: unknown): Promise<MutationResult>;
  plan(over?: Record<string, unknown>, auth?: unknown): Promise<MutationResult>;
  verify(obs: EvidenceObservation | Error, over?: Record<string, unknown>, auth?: unknown): Promise<MutationResult>;
}

const ITEM_FIELD: Record<string, string> = { recordApproval: 'subjectId' };

export function harness(over: { config?: Partial<DecisionConfig>; item?: Partial<ReviewItemView> } = {}): Harness {
  const store = new InMemoryGovernanceStore();
  const clock = { t: T0, nowMs() { return this.t; } };
  fixtureClock.nowMs = () => clock.t;
  const items = new Map<string, ReviewItemView>([[ITEM_1, item(over.item)]]);
  const campaigns = new Map<string, CampaignSignoffView>();
  const observations: Array<EvidenceObservation | Error> = [];
  const observeCalls: any[] = []; const itemCalls = { n: 0 };
  const svc = new DecisionService({
    store, clock, auth: VERIFIER,
    reviewItems: { async getReviewItem(id) { itemCalls.n++; return items.get(id) ?? null; } },
    campaigns: { async getCampaignSignoff(id) { return campaigns.get(id) ?? null; } },
    evidence: { async observe(input) { observeCalls.push(input); const o = observations.shift(); if (o === undefined) return { availability: 'MISSING' }; if (o instanceof Error) throw o; return o; } },
    config: { ...CONFIG, ...(over.config ?? {}) } as DecisionConfig,
  });
  const versions = new Map<string, number>(); const n = { v: 0 };
  const h: Harness = {
    svc, store, clock, items, campaigns, observations, observeCalls, itemCalls, versions, n,
    async call(method, auth, req) {
      const id = (req.reviewItemId ?? req.subjectId) as string;
      const full = { expectedHeadVersion: versions.get(id) ?? 0, idempotencyKey: `idem-${++n.v}-${method}`, ...req };
      const r = await (svc as any)[method](auth, full);
      if ((r.status === 'APPLIED' || r.status === 'REPLAY') && typeof id === 'string') versions.set(id, r.headVersion);
      return r;
    },
    decide(o = {}, auth = ctx(ACTOR_A)) {
      const it = (items.get((o.reviewItemId as string) ?? ITEM_1) ?? item()) as ReviewItemView;
      return h.call('recordDecision', auth, { reviewItemId: it.reviewItemId, findingId: it.findingId, projectId: it.projectId, outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: it.observedIn.contentHash, proposedExpiresAtUtc: iso(clock.t + 60 * DAY), ...o });
    },
    approve(decision, o = {}, auth = ctx(ACTOR_B)) {
      const d = decision.primary!;
      return h.call('recordApproval', auth, { subjectKind: 'ITEM', subjectId: (d.payload as any).reviewItemId, targetRecordId: d.recordId, targetContentHash: d.contentHash, outcome: 'APPROVED', ...o });
    },
    grant(decision, approval, o = {}, auth = ctx(ACTOR_C)) {
      return h.call('createException', auth, { reviewItemId: (decision.primary!.payload as any).reviewItemId, decisionRecordId: decision.primary!.recordId, approvalRecordId: approval.primary!.recordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: iso(clock.t + 60 * DAY), reviewByUtc: iso(clock.t + 20 * DAY), ...o });
    },
    plan(o = {}, auth = ctx(ACTOR_A)) {
      return h.call('saveRemediation', auth, { reviewItemId: ITEM_1, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: iso(clock.t + 30 * DAY), priority: 'HIGH', instructionsKey: 'remediation.anyone-browse.v1', ...o });
    },
    // R76b: the default attesting person is ACTOR_B (the planner/decider is ACTOR_A): a self-review is refused by the independence rule, so the default fixture attestation is independent
    verify(obs, o = {}, auth = ctx(ACTOR_B)) {
      observations.push(obs);
      return h.call('submitVerification', auth, { reviewItemId: ITEM_1, candidateSnapshotId: '200', ...o });
    },
  };
  void ITEM_FIELD;
  return h;
}

/** Observation of a fresh, sufficient candidate snapshot in which the finding is gone. */
export const resolvedObs = (over: Partial<Extract<EvidenceObservation, { availability: 'AVAILABLE' }>> = {}): EvidenceObservation => ({ availability: 'AVAILABLE', evidenceRef: FRESH(), lifecycleState: 'RESOLVED_VERIFIED', findingId: 'ANYONE_BROWSE', projectId: '10001', /* S1b: the trusted evidence a real port derives (datasets collected under an established authority); tests of the refusal pass authorityBasis explicitly */ authorityBasis: { established: true, gaps: [] }, ...over });
export { completeCoverage, mkRef };
