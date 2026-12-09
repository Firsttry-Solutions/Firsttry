/** R66 approved policy defaults: data, validators and the safety rules (SoD default, no slot bypass, no silent extension, deadlines never above the maximum, freshness never verifies). */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  POLICY_DEFAULTS, POLICY_DEFAULTS_LABEL, POLICY_DEFAULTS_VERSION, DEFAULT_SOD_CONFIG, SOD_MODES, REMEDIATION_SEVERITIES, validateSodConfig, checkRoleSlotSeparation, validateExceptionMaxDays,
  validateExceptionWindow, planExceptionRenewal, validateReviewIntervalDays, validateRemediationDeadlines, remediationDeadlineDays, verificationFreshness, resolvePolicyDefaults,
} from '../../../../src/domain/enterprise/policyDefaults';
import { NO_ACTOR, type ActorRef } from '../../../../src/domain/enterprise/actorRef';

const A = { kind: 'PSEUDONYM', ref: 'ap1_0123456789abcdef' } as unknown as ActorRef;
const B = { kind: 'PSEUDONYM', ref: 'ap1_fedcba9876543210' } as unknown as ActorRef;
const errs = (r: { ok: boolean; errors?: string[] }) => (r.ok ? [] : (r.errors as string[]));

describe('the approved defaults', () => {
  it('values: SEPARATION_REQUIRED, exceptions 90 days, review 90 days, remediation 90 days, freshness 24 hours; labelled as product defaults', () => {
    expect(POLICY_DEFAULTS.sod.mode).toBe('SEPARATION_REQUIRED'); expect(POLICY_DEFAULTS.exception.maxDurationDays).toBe(90); expect(POLICY_DEFAULTS.review.intervalDays).toBe(90);
    expect(POLICY_DEFAULTS.remediation.initialMaxDeadlineDays).toBe(90); expect(POLICY_DEFAULTS.verification.freshnessWindowHours).toBe(24);
    expect(POLICY_DEFAULTS.exception.renewal).toBe('NEW_SUPERSEDING_RECORD'); expect(POLICY_DEFAULTS.exception.silentExtension).toBe(false);
    expect(POLICY_DEFAULTS.verification.freshnessEstablishesVerification).toBe(false); expect(POLICY_DEFAULTS.sod.roleSlotBypassBySameActor).toBe(false);
    expect(POLICY_DEFAULTS_LABEL).toMatch(/^FirstTry product defaults/); expect(POLICY_DEFAULTS_LABEL).toMatch(/not legal, audit or compliance/); expect(POLICY_DEFAULTS_VERSION).toBe('1.0.0');
  });
  it('is frozen: no consumer can change a default at run time', () => {
    expect(Object.isFrozen(POLICY_DEFAULTS)).toBe(true); expect(Object.isFrozen(POLICY_DEFAULTS.sod)).toBe(true); expect(Object.isFrozen(DEFAULT_SOD_CONFIG)).toBe(true);
    expect(() => { (POLICY_DEFAULTS.exception as { maxDurationDays: number }).maxDurationDays = 365; }).toThrow();
  });
  it('the module makes no compliance, certification or legal claim (claims scan) and has no clock, randomness, storage or Forge import', () => {
    const src = readFileSync(join(__dirname, '..', '..', '..', '..', 'src', 'domain', 'enterprise', 'policyDefaults.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(src).not.toMatch(/Date\.now|new Date|Math\.random|@forge|kvs\./);
    expect(src.toLowerCase()).not.toMatch(/\b(soc ?2|iso ?27001|gdpr|hipaa|sox|pci|certified|compliant|attest)/);
    expect(POLICY_DEFAULTS_LABEL.toLowerCase()).not.toMatch(/\b(soc ?2|iso ?27001|certified|compliant)/);
  });
});

describe('segregation of duties', () => {
  it('the default (no input) is SEPARATION_REQUIRED with independentApprovalEstablished false', () => {
    const r = validateSodConfig(undefined); expect(r).toEqual({ ok: true, value: { mode: 'SEPARATION_REQUIRED', explicitOptIn: false, independentApprovalEstablished: false } });
    expect(validateSodConfig({ mode: 'SEPARATION_REQUIRED' })).toMatchObject({ ok: true, value: { mode: 'SEPARATION_REQUIRED' } }); expect([...SOD_MODES]).toEqual(['SEPARATION_REQUIRED', 'SINGLE_ADMIN_ALLOWED']);
  });
  it('single administrator is an explicit opt-in: without explicitOptIn:true it is refused; the disclosure flag can never be true; the stored flag is always false', () => {
    expect(errs(validateSodConfig({ mode: 'SINGLE_ADMIN_ALLOWED' }))).toContain('SOD_SINGLE_ADMIN_REQUIRES_EXPLICIT_OPT_IN');
    expect(errs(validateSodConfig({ mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: false }))).toContain('SOD_SINGLE_ADMIN_REQUIRES_EXPLICIT_OPT_IN');
    expect(errs(validateSodConfig({ mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true, independentApprovalEstablished: true }))).toContain('SOD_DISCLOSURE_FLAG_MUST_BE_FALSE');
    expect(validateSodConfig({ mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true })).toEqual({ ok: true, value: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true, independentApprovalEstablished: false } });
    expect(errs(validateSodConfig({ mode: 'SEPARATION_REQUIRED', explicitOptIn: true }))).toContain('SOD_OPT_IN_ONLY_FOR_SINGLE_ADMIN');
    for (const bad of [null, 5, [], 'SINGLE_ADMIN_ALLOWED', { mode: 'NONE' }, { mode: 'SEPARATION_REQUIRED', extra: 1 }]) expect(validateSodConfig(bad).ok).toBe(false);
  });
  it('NO ROLE-SLOT BYPASS: one actor holding REVIEWER and APPROVER (or EXCEPTION_MANAGER / REMEDIATION_MANAGER and APPROVER) is refused in the default mode, whatever the order or the number of slots', () => {
    for (const other of ['REVIEWER', 'EXCEPTION_MANAGER', 'REMEDIATION_MANAGER']) {
      expect(checkRoleSlotSeparation([{ roleSlot: other, actor: A }, { roleSlot: 'APPROVER', actor: A }])).toMatchObject({ ok: false, reason: 'SAME_ACTOR_IN_INCOMPATIBLE_SLOTS' });
      expect(checkRoleSlotSeparation([{ roleSlot: 'APPROVER', actor: A }, { roleSlot: 'APPROVER', actor: B }, { roleSlot: other, actor: A }])).toMatchObject({ ok: false });
    }
    expect(checkRoleSlotSeparation([{ roleSlot: 'REVIEWER', actor: A }, { roleSlot: 'APPROVER', actor: B }])).toEqual({ ok: true, separation: 'SEPARATED', independentApprovalEstablished: true });
  });
  it('in the explicit single-administrator mode the same actor is allowed but labelled SINGLE_ADMIN with independentApprovalEstablished false (never SEPARATED)', () => {
    const cfg = validateSodConfig({ mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true }); if (!cfg.ok) throw new Error('x');
    expect(checkRoleSlotSeparation([{ roleSlot: 'REVIEWER', actor: A }, { roleSlot: 'APPROVER', actor: A }], cfg.value)).toEqual({ ok: true, separation: 'SINGLE_ADMIN', independentApprovalEstablished: false });
    expect(checkRoleSlotSeparation([{ roleSlot: 'REVIEWER', actor: A }, { roleSlot: 'APPROVER', actor: B }], cfg.value)).toMatchObject({ separation: 'SEPARATED' });
  });
  it('an unattributed actor, an empty or malformed list proves no separation in either mode', () => {
    const single = { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true, independentApprovalEstablished: false } as const;
    for (const cfg of [DEFAULT_SOD_CONFIG, single]) {
      expect(checkRoleSlotSeparation([{ roleSlot: 'REVIEWER', actor: NO_ACTOR }, { roleSlot: 'APPROVER', actor: B }], cfg)).toMatchObject({ ok: false, reason: 'UNATTRIBUTED_ACTOR' });
      expect(checkRoleSlotSeparation([], cfg)).toMatchObject({ ok: false }); expect(checkRoleSlotSeparation(null as never, cfg)).toMatchObject({ ok: false });
    }
  });
  it('a forged config (single-admin mode without the opt-in flag) does not open the bypass', () => {
    expect(checkRoleSlotSeparation([{ roleSlot: 'REVIEWER', actor: A }, { roleSlot: 'APPROVER', actor: A }], { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: false, independentApprovalEstablished: false })).toMatchObject({ ok: false });
  });
});

describe('exceptions: 90 days maximum, renewal is a new superseding record', () => {
  const T0 = '2026-12-01T00:00:00.000Z';
  it('the maximum is 90 days: 1 to 90 accepted, 0, 91, 365, fractions and non-numbers refused (the ceiling equals the default)', () => {
    expect(validateExceptionMaxDays()).toEqual({ ok: true, value: 90 }); expect(validateExceptionMaxDays(30).ok).toBe(true);
    for (const bad of [0, 91, 365, 1.5, '90', NaN, null, -1]) expect(validateExceptionMaxDays(bad).ok, String(bad)).toBe(false);
  });
  it('a window needs an expiry after the start and within the maximum, inclusive', () => {
    expect(validateExceptionWindow({ startUtc: T0, expiresAtUtc: '2027-03-01T00:00:00.000Z' })).toEqual({ ok: true, value: { durationDays: 90 } });
    expect(errs(validateExceptionWindow({ startUtc: T0, expiresAtUtc: '2027-03-01T00:00:00.001Z' }))).toContain('EXCEPTION_DURATION_EXCEEDS_MAX');
    expect(errs(validateExceptionWindow({ startUtc: T0, expiresAtUtc: T0 }))).toContain('EXCEPTION_EXPIRY_NOT_AFTER_START');
    expect(errs(validateExceptionWindow({ startUtc: T0, expiresAtUtc: '2026-11-01T00:00:00.000Z' }))).toContain('EXCEPTION_EXPIRY_NOT_AFTER_START');
    expect(errs(validateExceptionWindow({ startUtc: 'x', expiresAtUtc: T0 }))).toContain('EXCEPTION_WINDOW_TIMESTAMP_INVALID');
    expect(errs(validateExceptionWindow({ startUtc: T0, expiresAtUtc: '2026-12-05T00:00:00.000Z' }, 3))).toContain('EXCEPTION_DURATION_EXCEEDS_MAX');
    expect(errs(validateExceptionWindow({ startUtc: T0, expiresAtUtc: '2026-12-05T00:00:00.000Z' }, 400))).toContain('EXCEPTION_MAX_DAYS_INVALID');
  });
  const prev = { recordId: 'exc_' + 'a'.repeat(32), contentHash: 'b'.repeat(64), startUtc: T0, expiresAtUtc: '2027-02-01T00:00:00.000Z' };
  it('a renewal is ALWAYS a new record that supersedes the previous one (pointer carries id and hash); it starts at the renewal time, not at the original start', () => {
    const r = planExceptionRenewal(prev, '2027-04-01T00:00:00.000Z', '2027-02-01T00:00:00.000Z');
    expect(r).toEqual({ ok: true, kind: 'NEW_SUPERSEDING_RECORD', supersedes: { recordId: prev.recordId, contentHash: prev.contentHash }, window: { startUtc: '2027-02-01T00:00:00.000Z', expiresAtUtc: '2027-04-01T00:00:00.000Z' }, durationDays: 59 });
    expect(JSON.stringify(prev)).toContain(T0);   // the prior record is only read: the function has no way to change it (frozen input below)
  });
  it('no silent extension: a renewal beyond 90 days from now is refused, the input is never mutated, and there is no extend operation', () => {
    const frozen = Object.freeze({ ...prev });
    expect(errs(planExceptionRenewal(frozen, '2027-07-01T00:00:00.000Z', '2027-02-01T00:00:00.000Z') as never)).toContain('EXCEPTION_DURATION_EXCEEDS_MAX');
    expect(JSON.stringify(frozen)).toBe(JSON.stringify(prev));
    const src = readFileSync(join(__dirname, '..', '..', '..', '..', 'src', 'domain', 'enterprise', 'policyDefaults.ts'), 'utf8');
    expect(src).not.toMatch(/export function (extend|prolong|renewInPlace)/i);
  });
  it('a renewal after the original expired is a new exception (allowed); invalid prior, clock or expiry is refused', () => {
    expect(planExceptionRenewal(prev, '2027-06-01T00:00:00.000Z', '2027-05-01T00:00:00.000Z')).toMatchObject({ ok: true });
    expect(planExceptionRenewal(null as never, '2027-06-01T00:00:00.000Z', '2027-05-01T00:00:00.000Z')).toMatchObject({ ok: false, errors: ['PRIOR_EXCEPTION_INVALID'] });
    expect(planExceptionRenewal(prev, '2027-06-01T00:00:00.000Z', 'nope')).toMatchObject({ ok: false, errors: ['NOW_INVALID'] });
    expect(planExceptionRenewal(prev, '2027-04-01T00:00:00.000Z', '2027-05-01T00:00:00.000Z')).toMatchObject({ ok: false });
  });
});

describe('review interval, remediation deadlines, verification freshness', () => {
  it('review interval defaults to 90 days and is bounded 1 to 365', () => {
    expect(validateReviewIntervalDays()).toEqual({ ok: true, value: 90 }); expect(validateReviewIntervalDays(1).ok).toBe(true); expect(validateReviewIntervalDays(365).ok).toBe(true);
    for (const bad of [0, 366, 1.5, '90', null]) expect(validateReviewIntervalDays(bad).ok).toBe(false);
  });
  it('remediation: with no policy every severity gets 90 days; customer severity deadlines are used; any value above 90 is REFUSED, not clamped; unknown severities are refused', () => {
    expect(remediationDeadlineDays('HIGH')).toEqual({ ok: true, value: 90 });
    expect(remediationDeadlineDays('CRITICAL', { CRITICAL: 7, HIGH: 30 })).toEqual({ ok: true, value: 7 }); expect(remediationDeadlineDays('LOW', { CRITICAL: 7 })).toEqual({ ok: true, value: 90 });
    expect(errs(validateRemediationDeadlines({ HIGH: 91 }))).toEqual(['REMEDIATION_DEADLINE_INVALID_OR_ABOVE_MAX:HIGH']);
    expect(errs(validateRemediationDeadlines({ HIGH: 0, LOW: 1.5 })).length).toBe(2); expect(errs(validateRemediationDeadlines({ URGENT: 3 }))).toContain('REMEDIATION_SEVERITY_UNKNOWN:URGENT');
    expect(remediationDeadlineDays('NOPE')).toMatchObject({ ok: false }); expect(validateRemediationDeadlines(null).ok).toBe(false); expect(validateRemediationDeadlines([]).ok).toBe(false);
    for (const s of REMEDIATION_SEVERITIES) { const r = remediationDeadlineDays(s, { [s]: 90 }); expect(r).toEqual({ ok: true, value: 90 }); }
  });
  it('freshness: 24 hours inclusive; older, future-dated and malformed observations are not fresh; EVERY result says it does not establish verification', () => {
    const now = Date.UTC(2026, 11, 6, 12);
    expect(verificationFreshness(now - 24 * 3_600_000, now)).toMatchObject({ fresh: true, ageHours: 24, windowHours: 24, establishesVerification: false });
    expect(verificationFreshness(now - 24 * 3_600_000 - 1, now)).toMatchObject({ fresh: false, establishesVerification: false });
    expect(verificationFreshness(now + 1, now)).toMatchObject({ fresh: false, ageHours: null, establishesVerification: false });
    for (const bad of [NaN, undefined, '1', null]) expect(verificationFreshness(bad, now)).toMatchObject({ fresh: false, establishesVerification: false });
    expect(verificationFreshness(now, now, 6)).toMatchObject({ windowHours: 6 }); expect(verificationFreshness(now, now, 0)).toMatchObject({ windowHours: 24 });
  });
});

describe('one resolved configuration', () => {
  it('no overrides gives the approved defaults with the label and version; overrides are validated; unknown fields are refused', () => {
    const r = resolvePolicyDefaults(); expect(r.ok).toBe(true);
    if (r.ok) { expect(r.value).toMatchObject({ version: '1.0.0', exceptionMaxDays: 90, reviewIntervalDays: 90, verificationFreshnessHours: 24, sod: { mode: 'SEPARATION_REQUIRED' } }); expect(r.value.remediationDeadlines.CRITICAL).toBe(90); expect(r.value.label).toBe(POLICY_DEFAULTS_LABEL); expect(Object.isFrozen(r.value)).toBe(true); }
    const o = resolvePolicyDefaults({ exceptionMaxDays: 30, reviewIntervalDays: 30, remediationDeadlines: { HIGH: 14 }, verificationFreshnessHours: 12, sod: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true } });
    expect(o).toMatchObject({ ok: true, value: { exceptionMaxDays: 30, reviewIntervalDays: 30, verificationFreshnessHours: 12, sod: { independentApprovalEstablished: false } } });
    expect(errs(resolvePolicyDefaults({ exceptionMaxDays: 120, verificationFreshnessHours: 48, remediationDeadlines: { LOW: 120 }, sod: { mode: 'SINGLE_ADMIN_ALLOWED' } }))).toEqual(
      expect.arrayContaining(['EXCEPTION_MAX_DAYS_INVALID', 'VERIFICATION_FRESHNESS_HOURS_INVALID', 'REMEDIATION_DEADLINE_INVALID_OR_ABOVE_MAX:LOW', 'SOD_SINGLE_ADMIN_REQUIRES_EXPLICIT_OPT_IN']));
    expect(errs(resolvePolicyDefaults({ surprise: 1 } as never))).toContain('POLICY_OVERRIDES_UNKNOWN_FIELD'); expect(resolvePolicyDefaults(null as never).ok).toBe(false);
  });
});
