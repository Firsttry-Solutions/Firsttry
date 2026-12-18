/**
 * R67 s2: delegated authority (role assignments), the unified sealed contract and SYSTEM authority for scheduled workers. Pure domain tests plus the pump maintenance gate.
 * Provenance, isolation, lifetime, capability scoping and replay protection are proven; an identical copy inside its legitimate invocation is VALID (not a forgery);
 * genuine tamper (altered field, wrong key, expired, other invocation, other tenant) is refused.
 */
import { describe, it, expect } from 'vitest';
import { issueAuthContext, authorize, authorizeSystem, issueSystemContext } from '../../../../src/domain/enterprise/decisions/authz';
import { EMPTY_ROLE_LEDGER, activeSlots, planGrant, planRevoke, validateRoleLedger, ASSIGNABLE_SLOTS, ROLE_ASSIGNMENT_MAX_DAYS, type RoleLedger } from '../../../../src/domain/enterprise/roleAssignments';
import { DELEGATED_CAPABILITY_ROLE, SYSTEM_CAPABILITIES, CAPABILITIES } from '../../../../src/domain/enterprise/sharedContracts';
import { CAPABILITY_REQUIREMENTS } from '../../../../src/domain/enterprise/assurance/authorize';
import { derivePseudonym } from '../../../../src/domain/enterprise/actorRef';
import { DEFAULT_SOD_CONFIG, POLICY_DEFAULTS } from '../../../../src/domain/enterprise/policyDefaults';
import { createSystemAuthority, runPumpMaintenance } from '../../../../src/infra/enterprise/pumpMaintenance';
import { createInMemoryRoleStore } from '../../../../src/infra/enterprise/roleAssignmentStore';
import { testHmac } from '../../../__mocks__/enterprise-fixtures';
import { SEALER, sealerFor, TENANT, INVOCATION, VERIFIER, T0 } from '../../../__mocks__/decisions-fixtures';

const DAY = 86_400_000;
const ADMIN = derivePseudonym('acct-admin', testHmac()), REV = derivePseudonym('acct-rev', testHmac()), APR = derivePseudonym('acct-apr', testHmac());
const G = (n: number) => `grant-request-${String(n).padStart(4, '0')}`;
const grant = (l: RoleLedger, who: typeof REV, slot: string, n: number, now = T0, extra: Record<string, unknown> = {}) => planGrant(l, { requestId: G(n), actor: who, slot, ...extra }, ADMIN, now);
const apply = (p: ReturnType<typeof planGrant>): RoleLedger => { if (p.status !== 'PLANNED') throw new Error(`NOT_PLANNED:${p.status}`); return p.ledger; };

describe('one shared contract: the delegated-capability table is the only source of slot requirements', () => {
  it('Lane 5 requirement rows, the sealed-context role table and the shared table agree; administrator-only capabilities have no slot', () => {
    for (const c of CAPABILITIES) {
      const slot = DELEGATED_CAPABILITY_ROLE[c];
      expect(CAPABILITY_REQUIREMENTS[c].roleSlot ?? undefined, c).toBe(slot);
      expect(CAPABILITY_REQUIREMENTS[c].access === 'ADMIN_OR_ROLE', c).toBe(slot !== undefined);
    }
    for (const c of ['COLLECT', 'EXPORT_EVIDENCE', 'DELETE_EVIDENCE', 'CONFIGURE', 'MANAGE_CAMPAIGNS', 'VIEW_EVIDENCE'] as const) expect(DELEGATED_CAPABILITY_ROLE[c]).toBeUndefined();
    expect(ASSIGNABLE_SLOTS).toEqual(['APPROVER', 'AUDITOR', 'EXCEPTION_MANAGER', 'REMEDIATION_MANAGER', 'REVIEWER']);   // ADMINISTRATOR and READ_ONLY are not assignable
  });
  it('policy defaults are preserved: SEPARATION_REQUIRED, assignment max = review interval 90 d, exception max 90 d, remediation 90 d, verification freshness 24 h', () => {
    expect(DEFAULT_SOD_CONFIG).toMatchObject({ mode: 'SEPARATION_REQUIRED', explicitOptIn: false, independentApprovalEstablished: false });
    expect(ROLE_ASSIGNMENT_MAX_DAYS).toBe(POLICY_DEFAULTS.review.intervalDays); expect(ROLE_ASSIGNMENT_MAX_DAYS).toBe(90);
    expect(POLICY_DEFAULTS.exception.maxDurationDays).toBe(90); expect(POLICY_DEFAULTS.remediation.initialMaxDeadlineDays).toBe(90); expect(POLICY_DEFAULTS.verification.freshnessWindowHours).toBe(24);
  });
});

describe('role assignment ledger: grant, revoke, expiry, idempotency, separation', () => {
  it('a grant is a new ledger version with a bounded expiry; the entry carries only pseudonyms, slot and instants', () => {
    const l = apply(grant(EMPTY_ROLE_LEDGER, REV, 'REVIEWER', 1));
    expect(l.version).toBe(1);
    expect(l.entries[0]).toMatchObject({ slot: 'REVIEWER', grantedAtMs: T0, expiresAtMs: T0 + 90 * DAY, revokedAtMs: null });
    expect(validateRoleLedger(l)).toMatchObject({ ok: true });
    expect(JSON.stringify(l)).not.toMatch(/acct-/);
  });
  it('active slots: not yet started, expired and revoked assignments grant nothing (stale authority denied); no cache: the answer follows the instant', () => {
    const l = apply(grant(EMPTY_ROLE_LEDGER, REV, 'REVIEWER', 1, T0, { durationDays: 1 }));
    expect(activeSlots(l, REV, T0).slots).toEqual(['REVIEWER']);
    expect(activeSlots(l, REV, T0 + DAY - 1).slots).toEqual(['REVIEWER']);
    expect(activeSlots(l, REV, T0 + DAY).slots).toEqual([]);          // expiry is exact
    expect(activeSlots(l, REV, T0 - 1).slots).toEqual([]);            // not yet started (clock regression)
    expect(activeSlots(l, APR, T0).slots).toEqual([]);                // another actor holds nothing
    const r = apply(planRevoke(l, { requestId: 'revoke-request-0001', actor: REV, slot: 'REVIEWER' }, ADMIN, T0 + 1000));
    expect(activeSlots(r, REV, T0 + 1000).slots).toEqual([]);         // revoked: immediately
    expect(r.entries).toHaveLength(1);                                 // the revoked entry stays as history; nothing is deleted
  });
  it('idempotency: the same request replays, a reused request id with other content is refused, a second live assignment of the same slot is refused', () => {
    const l = apply(grant(EMPTY_ROLE_LEDGER, REV, 'REVIEWER', 1));
    expect(grant(l, REV, 'REVIEWER', 1)).toMatchObject({ status: 'REPLAY' });
    expect(grant(l, REV, 'AUDITOR', 1)).toEqual({ status: 'REFUSED', code: 'REQUEST_ID_REUSED_FOR_DIFFERENT_GRANT' });
    expect(grant(l, APR, 'REVIEWER', 1)).toEqual({ status: 'REFUSED', code: 'REQUEST_ID_REUSED_FOR_DIFFERENT_GRANT' });
    expect(grant(l, REV, 'REVIEWER', 2)).toEqual({ status: 'REFUSED', code: 'ALREADY_ASSIGNED' });
    const rv = planRevoke(l, { requestId: 'revoke-request-0001', actor: REV, slot: 'REVIEWER' }, ADMIN, T0 + 5);
    expect(planRevoke(apply(rv), { requestId: 'revoke-request-0001', actor: REV, slot: 'REVIEWER' }, ADMIN, T0 + 9)).toMatchObject({ status: 'REPLAY' });
    expect(planRevoke(apply(rv), { requestId: 'revoke-request-0002', actor: REV, slot: 'REVIEWER' }, ADMIN, T0 + 9)).toEqual({ status: 'REFUSED', code: 'NO_ACTIVE_ASSIGNMENT' });
  });
  it('input validation: slot, duration, actors and request id', () => {
    for (const [req, code] of [[{ slot: 'ADMINISTRATOR' }, 'SLOT_INVALID'], [{ slot: 'READ_ONLY' }, 'SLOT_INVALID'], [{ slot: 7 }, 'SLOT_INVALID'], [{ slot: 'REVIEWER', durationDays: 91 }, 'DURATION_INVALID'], [{ slot: 'REVIEWER', durationDays: 0 }, 'DURATION_INVALID'], [{ slot: 'REVIEWER', durationDays: 1.5 }, 'DURATION_INVALID']] as const) {
      expect(planGrant(EMPTY_ROLE_LEDGER, { requestId: G(9), actor: REV, ...req } as never, ADMIN, T0)).toEqual({ status: 'REFUSED', code });
    }
    expect(planGrant(EMPTY_ROLE_LEDGER, { requestId: 'x', actor: REV, slot: 'REVIEWER' }, ADMIN, T0)).toEqual({ status: 'REFUSED', code: 'REQUEST_ID_INVALID' });
    expect(planGrant(EMPTY_ROLE_LEDGER, { requestId: G(1), actor: { kind: 'NONE', ref: null } as never, slot: 'REVIEWER' }, ADMIN, T0)).toEqual({ status: 'REFUSED', code: 'ASSIGNEE_INVALID' });
    expect(planGrant(EMPTY_ROLE_LEDGER, { requestId: G(1), actor: REV, slot: 'REVIEWER' }, { kind: 'NONE', ref: null } as never, T0)).toEqual({ status: 'REFUSED', code: 'GRANTOR_NOT_ATTRIBUTED' });
  });
  it('same actor across role slots: the incompatible grant is refused (default), allowed only with the explicit single-administrator opt-in; stored incompatible pairs void ALL slots', () => {
    const l = apply(grant(EMPTY_ROLE_LEDGER, REV, 'REVIEWER', 1));
    expect(grant(l, REV, 'APPROVER', 2)).toEqual({ status: 'REFUSED', code: 'SAME_ACTOR_IN_INCOMPATIBLE_SLOTS' });
    const opt = { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true, independentApprovalEstablished: false } as const;
    const both = apply(planGrant(l, { requestId: G(2), actor: REV, slot: 'APPROVER' }, ADMIN, T0, opt));
    expect(activeSlots(both, REV, T0, opt).slots).toEqual(['APPROVER', 'REVIEWER']);                       // explicit opt-in only
    expect(activeSlots(both, REV, T0)).toEqual({ slots: [], voidedBySeparation: true });                    // the default policy: fail closed
    expect(activeSlots(both, APR, T0).slots).toEqual([]);
    // a compatible pair stays
    const ok = apply(grant(l, REV, 'AUDITOR', 3));
    expect(activeSlots(ok, REV, T0).slots).toEqual(['AUDITOR', 'REVIEWER']);
  });
  it('a corrupt or tampered ledger is rejected by the validator', () => {
    const l = apply(grant(EMPTY_ROLE_LEDGER, REV, 'REVIEWER', 1));
    const e = l.entries[0] as Record<string, unknown>;
    for (const bad of [{ ...l, extra: 1 }, { ...l, version: -1 }, { ...l, entries: [{ ...e, slot: 'ROOT' }] }, { ...l, entries: [{ ...e, expiresAtMs: (e.grantedAtMs as number) + 91 * DAY }] }, { ...l, entries: [{ ...e, actor: 'acct-rev' }] }, { ...l, entries: [{ ...e, revokedAtMs: 5 }] }, { ...l, entries: [e, e] }, null, []]) expect(validateRoleLedger(bad).ok).toBe(false);
  });
  it('the store is a compare-and-set on the ledger version: a stale writer loses and sees the current ledger', async () => {
    const st = createInMemoryRoleStore();
    const l1 = apply(grant(EMPTY_ROLE_LEDGER, REV, 'REVIEWER', 1)), l1b = apply(grant(EMPTY_ROLE_LEDGER, APR, 'REVIEWER', 2));
    expect(await st.compareAndSet(0, l1)).toEqual({ ok: true });
    const lost = await st.compareAndSet(0, l1b);
    expect(lost.ok).toBe(false); expect((lost as { current: RoleLedger }).current.version).toBe(1);
    await expect(st.compareAndSet(1, l1b)).rejects.toThrow('ROLE_LEDGER_REJECTED');   // not exactly version + 1
  });
});

describe('sealed context: delegation, provenance, isolation, lifetime, scoping, replay (identical copy valid)', () => {
  const issueDelegate = (roles: string[], capabilities: string[], over: Record<string, unknown> = {}, sealer = SEALER) => issueAuthContext({ tenantId: TENANT, invocationId: INVOCATION, actor: REV, adminCheck: 'NOT_ADMIN', roles, capabilities, issuedAtMs: T0, ...over } as never, sealer);
  const az = (c: unknown, cap: never, v = VERIFIER, now = T0) => authorize(c, cap, v, now);
  it('a delegated reviewer is allowed exactly his capability; an identical copy inside its invocation is the SAME authority (valid), not a forgery', () => {
    const c = issueDelegate(['REVIEWER'], ['REVIEW']).context!;
    expect(az(c, 'REVIEW' as never).allow).toBe(true);
    expect(az({ ...c }, 'REVIEW' as never).allow).toBe(true);
    expect(az(JSON.parse(JSON.stringify(c)), 'REVIEW' as never).allow).toBe(true);
    for (const other of ['APPROVE', 'MANAGE_EXCEPTIONS', 'MANAGE_REMEDIATION', 'VIEW_AUDIT_HISTORY', 'CONFIGURE', 'DELETE_EVIDENCE'] as const) expect(az(c, other as never).allow, other).toBe(false);
  });
  it('provenance: a wrong key, a hand-built object or an altered field fails; isolation: another tenant or another invocation fails; lifetime: expiry and the future fail', () => {
    const c = issueDelegate(['REVIEWER'], ['REVIEW']).context!;
    expect(az(c, 'REVIEW' as never, { ...VERIFIER, sealer: sealerFor('other-key') })).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
    expect(az({ ...c, seal: 'f'.repeat(64) }, 'REVIEW' as never)).toMatchObject({ allow: false });
    expect(az({ ...c, actor: APR }, 'REVIEW' as never)).toMatchObject({ allow: false });
    expect(az({ ...c, roles: ['REVIEWER', 'APPROVER'], capabilities: ['REVIEW', 'APPROVE'] }, 'APPROVE' as never)).toMatchObject({ allow: false });
    expect(az({ roles: ['REVIEWER'], capabilities: ['REVIEW'], actor: REV }, 'REVIEW' as never)).toMatchObject({ allow: false });
    expect(az(c, 'REVIEW' as never, { ...VERIFIER, tenantId: 'tenant-other-0002' })).toMatchObject({ allow: false, reason: 'TENANT_MISMATCH' });
    expect(az(c, 'REVIEW' as never, { ...VERIFIER, invocationId: 'invocation-other-0002' })).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
    expect(az(c, 'REVIEW' as never, VERIFIER, T0 + 60_000)).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
    expect(az(c, 'REVIEW' as never, VERIFIER, T0 - 1)).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
  });
  it('capability scoping at issue: a delegate can never be issued an administrator-only capability or one whose slot he does not hold, whatever the check says', () => {
    for (const adminCheck of ['NOT_ADMIN', 'CHECK_FAILED', 'MALFORMED']) {
      expect(issueDelegate(['REVIEWER', 'APPROVER', 'AUDITOR', 'EXCEPTION_MANAGER', 'REMEDIATION_MANAGER'], ['CONFIGURE'], { adminCheck }).ok, adminCheck).toBe(false);
      expect(issueDelegate(['REVIEWER'], ['REVIEW', 'MANAGE_CAMPAIGNS'], { adminCheck }).ok, adminCheck).toBe(false);
      expect(issueDelegate(['REVIEWER'], ['REVIEW', 'APPROVE'], { adminCheck }).ok, adminCheck).toBe(false);
    }
  });
  it('replay protection: a context dies with its invocation id and lifetime; a later invocation needs a fresh issue from the CURRENT stored assignment', () => {
    const c = issueDelegate(['REVIEWER'], ['REVIEW']).context!;
    const next = { ...VERIFIER, invocationId: 'invocation-test-0002' };
    expect(az(c, 'REVIEW' as never, next, T0 + 1_000)).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
    const revoked = activeSlots(apply(planRevoke(apply(grant(EMPTY_ROLE_LEDGER, REV, 'REVIEWER', 1)), { requestId: 'revoke-request-0001', actor: REV, slot: 'REVIEWER' }, ADMIN, T0 + 500)), REV, T0 + 1_000).slots;
    expect(issueDelegate([...revoked], ['REVIEW'], { invocationId: 'invocation-test-0002', issuedAtMs: T0 + 1_000 })).toEqual({ ok: false, reason: 'NOT_ADMINISTRATOR' });   // nothing is minted for the revoked delegate
  });
});

describe('SYSTEM authority for scheduled workers (no asUser, no person)', () => {
  const sys = (caps: string[] = [...SYSTEM_CAPABILITIES], over: Record<string, unknown> = {}, sealer = SEALER) => issueSystemContext({ tenantId: TENANT, invocationId: INVOCATION, capabilities: caps, issuedAtMs: T0, ...over } as never, sealer);
  it('a system context carries system capabilities only; it has no actor and no human capability, and a human context is not a system context (and vice versa)', () => {
    const c = sys();
    expect(Object.keys(c).sort()).toEqual(['capabilities', 'expiresAtMs', 'invocationId', 'issuedAtMs', 'seal', 'tenantId']);
    expect(() => sys(['REVIEW'])).toThrow('AUTH_CAPABILITY_INVALID');
    expect(() => sys([])).toThrow('AUTH_CAPABILITY_INVALID');
    expect(authorizeSystem(c, 'SYSTEM_EXPIRE_EXCEPTIONS', VERIFIER, T0)).toEqual({ allow: true, capability: 'SYSTEM_EXPIRE_EXCEPTIONS' });
    expect(authorizeSystem(sys(['SYSTEM_EXPIRE_EXCEPTIONS']), 'SYSTEM_REEVALUATE', VERIFIER, T0)).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
    const human = issueAuthContext({ tenantId: TENANT, invocationId: INVOCATION, actor: ADMIN, adminCheck: 'VERIFIED_ADMIN', roles: ['REVIEWER'], capabilities: ['REVIEW'], issuedAtMs: T0 }, SEALER).context;
    expect(authorizeSystem(human, 'SYSTEM_EXPIRE_EXCEPTIONS', VERIFIER, T0).allow).toBe(false);
    expect(authorize(c, 'REVIEW' as never, VERIFIER, T0).allow).toBe(false);
    expect(authorizeSystem(c, 'LAUNCH' as never, VERIFIER, T0)).toMatchObject({ allow: false, reason: 'UNKNOWN_CAPABILITY' });
  });
  it('provenance, tenant, invocation and lifetime are enforced; an identical copy in its invocation is valid', () => {
    const c = sys();
    expect(authorizeSystem({ ...c }, 'SYSTEM_RECONCILE_DRAFTS', VERIFIER, T0).allow).toBe(true);
    expect(authorizeSystem(c, 'SYSTEM_RECONCILE_DRAFTS', { ...VERIFIER, sealer: sealerFor('x') }, T0)).toMatchObject({ allow: false });
    expect(authorizeSystem({ ...c, capabilities: [...c.capabilities, 'SYSTEM_COLLECT_SCHEDULED'] }, 'SYSTEM_COLLECT_SCHEDULED', VERIFIER, T0)).toMatchObject({ allow: false });
    expect(authorizeSystem(c, 'SYSTEM_RECONCILE_DRAFTS', { ...VERIFIER, tenantId: 'tenant-other-0002' }, T0)).toMatchObject({ allow: false, reason: 'TENANT_MISMATCH' });
    expect(authorizeSystem(c, 'SYSTEM_RECONCILE_DRAFTS', { ...VERIFIER, invocationId: 'invocation-other-0002' }, T0)).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
    expect(authorizeSystem(c, 'SYSTEM_RECONCILE_DRAFTS', VERIFIER, T0 + 60_000)).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
  });
  it('pump maintenance: every step needs its own system capability; with no established tenant NO step runs and each is reported FAILED (never silently skipped, never run)', async () => {
    let touched = 0;
    const kv = new Proxy({}, { get: () => { touched++; throw new Error('KV_TOUCHED'); } }) as never;
    const clock = { nowMs: () => T0 };
    const base = { kv, clock, entitlement: 'LICENSED' as const, governance: {} as never, campaigns: {} as never };
    const denied = await runPumpMaintenance({ ...base, system: createSystemAuthority({ sealer: SEALER, tenantId: null, invocationId: INVOCATION, clock }) });
    expect(denied.map((s) => [s.step, s.status])).toEqual([['A.reconcileDrafts', 'FAILED'], ['D.expireDueExceptions', 'FAILED'], ['H.reconcileRemediationHistory', 'FAILED'], ['R.sweepRetention', 'FAILED'], ['P.backfillPriorityIndex', 'FAILED'], ['D.reevaluateAfterCollection', 'FAILED'], ['V.recordObservedVerification', 'FAILED'], ['E.evaluateExceptions', 'FAILED'], ['B.generateBriefings', 'FAILED'], ['C.advanceDueRecurrences', 'FAILED']]);
    expect(denied.every((s) => s.detail === 'SYSTEM_AUTHORITY_DENIED:TENANT_MISMATCH')).toBe(true);
    expect(touched).toBe(0);
    const sa = createSystemAuthority({ sealer: SEALER, tenantId: TENANT, invocationId: INVOCATION, clock });
    expect(sa.require('SYSTEM_EXPIRE_EXCEPTIONS')).toBeNull();
    // R74: the two narrow capabilities are distinct; a context carrying one never grants the other
    expect(SYSTEM_CAPABILITIES).toContain('SYSTEM_EVALUATE_EXCEPTIONS'); expect(SYSTEM_CAPABILITIES).toContain('SYSTEM_GENERATE_BRIEFINGS'); expect(SYSTEM_CAPABILITIES).toContain('SYSTEM_RECONCILE_REMEDIATION_HISTORY');
    expect(authorizeSystem(sys(['SYSTEM_EVALUATE_EXCEPTIONS']), 'SYSTEM_GENERATE_BRIEFINGS', VERIFIER, T0)).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
    expect(authorizeSystem(sys(['SYSTEM_GENERATE_BRIEFINGS']), 'SYSTEM_EVALUATE_EXCEPTIONS', VERIFIER, T0)).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
    expect(createSystemAuthority({ sealer: SEALER, tenantId: TENANT, invocationId: INVOCATION, clock, capabilities: ['SYSTEM_EVALUATE_EXCEPTIONS'] }).require('SYSTEM_GENERATE_BRIEFINGS')).toBe('ROLE_NOT_ASSIGNED');
    expect(createSystemAuthority({ sealer: SEALER, tenantId: TENANT, invocationId: INVOCATION, clock: { nowMs: () => T0 } }).require('SYSTEM_REEVALUATE')).toBeNull();
  });
});
