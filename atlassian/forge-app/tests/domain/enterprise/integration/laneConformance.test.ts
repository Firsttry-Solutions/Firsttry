/** R66: the lanes' implementations conform to the shared contracts (sealed AuthContext, admin tri-state, unknown capability, approved defaults). */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { issueAuthContext, verifyAuthContext, authorize as authorize3b, evaluateSeparation } from '../../../../src/domain/enterprise/decisions/authz';
import { DEFAULT_DECISION_CONFIG, PRODUCT_MAX_EXCEPTION_DAYS, PRODUCT_MAX_REMEDIATION_DAYS, DEFAULT_VERIFICATION_FRESHNESS_MS, resolveDecisionConfig } from '../../../../src/domain/enterprise/decisions/config';
import { authorize as authorize5 } from '../../../../src/domain/enterprise/assurance/authorize';
import { ADMIN_CHECK_FROM_PROBE, ADMIN_CHECKS, AUTH_CONTEXT_SEALED_FIELDS, AUTH_CONTEXT_DEFAULT_LIFETIME_MS, AUTH_DENIAL_REASONS, type AuthContextSealing, type AuthSealer, type AuthVerifier } from '../../../../src/domain/enterprise/sharedContracts';
import { DEFAULT_SOD_CONFIG, POLICY_DEFAULTS } from '../../../../src/domain/enterprise/policyDefaults';
import { derivePseudonym } from '../../../../src/domain/enterprise/actorRef';

const hmac = (secret: string): AuthSealer => ({ seal: (m) => createHmac('sha256', secret).update(m).digest('hex') });
const ACTOR = derivePseudonym('account-1', { hmacSha256Hex: (m: string) => createHmac('sha256', 'actor-secret').update(m).digest('hex') });
const NOW = Date.UTC(2026, 11, 6, 12);
const impl: AuthContextSealing = { issue: issueAuthContext, verify: verifyAuthContext };
const inputs = (over: Record<string, unknown> = {}) => ({ tenantId: 'site-1', invocationId: 'invocation-0001', actor: ACTOR, adminCheck: 'VERIFIED_ADMIN' as const, roles: ['REVIEWER'], capabilities: ['REVIEW'], issuedAtMs: NOW, ...over });

describe('Lane 3B implements the shared AuthContext sealing contract', () => {
  it('issue then verify round-trips; the context has exactly the shared sealed fields plus the seal; the default lifetime is the shared 60 s', () => {
    const r = impl.issue(inputs(), hmac('s1')); expect(r.ok).toBe(true);
    const ctx = r.context!; expect(Object.keys(ctx).filter((k) => k !== 'seal').sort()).toEqual([...AUTH_CONTEXT_SEALED_FIELDS].sort());
    expect(ctx.expiresAtMs - ctx.issuedAtMs).toBe(AUTH_CONTEXT_DEFAULT_LIFETIME_MS);
    const v: AuthVerifier = { sealer: hmac('s1'), tenantId: 'site-1', invocationId: 'invocation-0001' };
    expect(impl.verify(ctx, v, NOW + 1)).toMatchObject({ valid: true });
  });
  it('verification refuses a wrong secret, another tenant, another invocation, an expired and a future context with shared denial reasons', () => {
    const ctx = impl.issue(inputs(), hmac('s1')).context!; const v: AuthVerifier = { sealer: hmac('s1'), tenantId: 'site-1', invocationId: 'invocation-0001' };
    expect(impl.verify(ctx, { ...v, sealer: hmac('other') }, NOW + 1)).toMatchObject({ valid: false });
    expect(impl.verify(ctx, { ...v, tenantId: 'site-2' }, NOW + 1)).toEqual({ valid: false, reason: 'TENANT_MISMATCH' });
    expect(impl.verify(ctx, { ...v, invocationId: 'invocation-0002' }, NOW + 1)).toEqual({ valid: false, reason: 'STALE_AUTHORITY' });
    expect(impl.verify(ctx, v, ctx.expiresAtMs)).toEqual({ valid: false, reason: 'STALE_AUTHORITY' }); expect(impl.verify(ctx, v, NOW - 1)).toEqual({ valid: false, reason: 'STALE_AUTHORITY' });
    for (const r of ['TENANT_MISMATCH', 'STALE_AUTHORITY']) expect(AUTH_DENIAL_REASONS).toContain(r);
  });
  it('the shared admin tri-state mints an ADMINISTRATOR-ONLY capability set ONLY for VERIFIED_ADMIN; a failed check is CHECK_FAILED (PERMISSION_CHECK_FAILED), never NOT_ADMINISTRATOR', () => {
    for (const c of ADMIN_CHECKS) {
      const r = impl.issue(inputs({ adminCheck: c, roles: ['REVIEWER', 'APPROVER', 'AUDITOR'], capabilities: ['CONFIGURE'] }), hmac('s1'));   // CONFIGURE is not delegated: no role slot can carry it
      expect(r.ok).toBe(c === 'VERIFIED_ADMIN');
      if (c === 'NOT_ADMIN') expect(r.reason).toBe('NOT_ADMINISTRATOR'); if (c === 'CHECK_FAILED') expect(r.reason).toBe('PERMISSION_CHECK_FAILED'); if (c === 'MALFORMED') expect(r.reason).toBe('MALFORMED_PERMISSION_RESPONSE');
    }
    // a DELEGATED set (every capability backed by its stored role slot) does not need the administrator check at all
    for (const c of ['NOT_ADMIN', 'CHECK_FAILED', 'MALFORMED'] as const) expect(impl.issue(inputs({ adminCheck: c }), hmac('s1')).ok).toBe(true);
    expect(impl.issue(inputs({ adminCheck: 'GRANTED' }), hmac('s1'))).toEqual({ ok: false, reason: 'MALFORMED_PERMISSION_RESPONSE' });   // the pre-R66 names are not accepted
    expect(Object.values(ADMIN_CHECK_FROM_PROBE).sort()).toEqual([...ADMIN_CHECKS].sort());
  });
  it('an unknown capability is UNKNOWN_CAPABILITY with a null capability in BOTH decision modules (never typed as a Capability)', async () => {
    const ctx = impl.issue(inputs(), hmac('s1')).context!; const v: AuthVerifier = { sealer: hmac('s1'), tenantId: 'site-1', invocationId: 'invocation-0001' };
    expect(authorize3b(ctx, 'LAUNCH_ROCKET' as never, v, NOW + 1)).toEqual({ allow: false, capability: null, reason: 'UNKNOWN_CAPABILITY' });
    expect(await authorize5('LAUNCH_ROCKET' as never, { actor: null, installation: { contextInstallation: null, resourceInstallation: null }, permissions: { administrator: () => 'GRANTED' }, roleSlots: [], license: undefined, nowMs: NOW, policy: { roleDelegationEnabled: false }, separation: null })).toEqual({ allow: false, capability: null, reason: 'UNKNOWN_CAPABILITY' });
  });
});

describe('Lane 3B uses the shared approved defaults (no second copy)', () => {
  it('the decision config defaults are the shared defaults, number for number', () => {
    expect(DEFAULT_DECISION_CONFIG.sod).toBe(DEFAULT_SOD_CONFIG);
    expect(PRODUCT_MAX_EXCEPTION_DAYS).toBe(POLICY_DEFAULTS.exception.maxDurationDays); expect(PRODUCT_MAX_REMEDIATION_DAYS).toBe(POLICY_DEFAULTS.remediation.initialMaxDeadlineDays);
    expect(DEFAULT_DECISION_CONFIG.exceptionMaxReviewIntervalDays).toBe(POLICY_DEFAULTS.review.intervalDays); expect(DEFAULT_VERIFICATION_FRESHNESS_MS).toBe(POLICY_DEFAULTS.verification.freshnessWindowHours * 3_600_000);
    const src = readFileSync(join(__dirname, '..', '..', '..', '..', 'src', 'domain', 'enterprise', 'decisions', 'config.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(src).toMatch(/from '\.\.\/policyDefaults'/); expect(src).not.toMatch(/=\s*90\b|Math\.min\(90/);
  });
  it('single administrator needs the explicit opt-in in the decision config AND in the separation evaluation (a forged mode without opt-in does not bypass)', () => {
    expect(resolveDecisionConfig({ sod: { mode: 'SINGLE_ADMIN_ALLOWED' } }).ok).toBe(false);
    const forged = { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: false, independentApprovalEstablished: false } as const;
    expect(evaluateSeparation(ACTOR, [ACTOR], forged)).toMatchObject({ allow: false, reason: 'SELF_APPROVAL_PROHIBITED' });
    expect(evaluateSeparation(ACTOR, [ACTOR], { ...forged, explicitOptIn: true })).toMatchObject({ allow: true, separation: 'SINGLE_ADMIN' });
  });
});
