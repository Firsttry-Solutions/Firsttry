/** R72 W4: legitimate additive Forge licence evolution (capabilitySet, deprecated isActive) and unknown-field handling. Fail-closed toward paid features is unchanged. */
import { describe, it, expect } from 'vitest';
import { readLicenseSnapshot, classifyEntitlement, paidFeaturesAllowed, readLicenseFromRequest } from '../../../src/domain/enterprise/entitlement';
import { scheduledRunGate } from '../../../src/domain/enterprise/assurance/licensing';
import { FEATURE_POLICY, FREE_FLOOR_FEATURES, FEATURE_IDS } from '../../../src/domain/enterprise/capabilityTiers';

const NOW = Date.UTC(2026, 11, 8, 12);
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const cls = (raw: unknown, now = NOW) => classifyEntitlement(readLicenseSnapshot(raw), now, 'FRESH');

describe('documented capabilitySet', () => {
  it.each(['capabilitystandard', 'capabilityadvanced', 'capabilityadvanced '])('accepts %j without changing the active authority', (v) => {
    const a = cls({ active: true, capabilitySet: v });
    expect(a.state).toBe('LICENSED'); expect(paidFeaturesAllowed(a)).toBe(true);
  });
  it('null and absent capabilitySet are valid', () => {
    expect(cls({ active: true, capabilitySet: null }).state).toBe('LICENSED');
    expect(cls({ active: true }).state).toBe('LICENSED');
  });
  it('capabilitySet never grants: inactive stays UNLICENSED, and capabilitySet alone is not a licence', () => {
    expect(paidFeaturesAllowed(cls({ active: false, capabilitySet: 'capabilityadvanced' }))).toBe(false);
    expect(paidFeaturesAllowed(cls({ capabilitySet: 'capabilityadvanced' }))).toBe(false);
  });
  it.each([['premium'], ['capabilityplatinum'], [''], ['capabilityenterprise']])('unrecognised value %j fails closed to UNKNOWN (no paid)', (v) => {
    const a = cls({ active: true, capabilitySet: v });
    expect(a.state).toBe('UNKNOWN'); expect(paidFeaturesAllowed(a)).toBe(false);
    expect(a.anomalies).toContain('LICENSE_CAPABILITYSET_UNRECOGNISED');
  });
  it.each([[1], [true], [{ a: 1 }], [['capabilityadvanced']]])('wrong type %j is malformed', (v) => {
    const a = cls({ active: true, capabilitySet: v });
    expect(a.state).toBe('UNKNOWN'); expect(a.reason).toBe('MALFORMED_LICENSE');
  });
  it('deprecated isActive is documented, type-checked, and never an authority', () => {
    expect(cls({ active: true, isActive: true }).state).toBe('LICENSED');
    expect(cls({ isActive: true }).state).toBe('UNKNOWN');
    expect(cls({ active: true, isActive: 'yes' }).reason).toBe('MALFORMED_LICENSE');
  });
});

describe('unknown extra fields', () => {
  it('do not deny a valid licence, are recorded informationally, and never grant', () => {
    const a = cls({ active: true, plan: 'enterprise', futureField: { x: 1 } });
    expect(a.state).toBe('LICENSED');
    expect(a.anomalies).toContain('LICENSE_UNKNOWN_FIELD_IGNORED');
  });
  it('do not grant on an inactive or empty licence', () => {
    expect(paidFeaturesAllowed(cls({ active: false, plan: 'enterprise', entitlement: 'paid', isPaid: true }))).toBe(false);
    expect(paidFeaturesAllowed(cls({ plan: 'enterprise', active: undefined }))).toBe(false);
  });
  it('an unknown field named like an authority (paid, licensed, edition) cannot override active=false', () => {
    const a = cls({ active: false, licensed: true, paid: true, edition: 'advanced' });
    expect(a.state).toBe('UNLICENSED'); expect(a.anomalies).toContain('LICENSE_UNKNOWN_FIELD_IGNORED');
  });
  it.each(['__proto__', 'constructor', 'prototype'])('prototype-pollution key %s is refused', (k) => {
    const a = cls(JSON.parse(`{"active":true,"${k}":{"active":true}}`));
    expect(a.state).toBe('UNKNOWN'); expect(paidFeaturesAllowed(a)).toBe(false);
  });
  it('malformed types and shapes remain malformed', () => {
    for (const raw of ['x', 1, null, [], { active: 'true' }, { active: true, trialEndDate: 'nope' }, { active: true, billingPeriod: 5 }]) expect(cls(raw).state).toBe('UNKNOWN');
  });
});

describe('entitlement mapping, all states, injected clock', () => {
  it('active / trial / inactive / missing', () => {
    expect(cls({ active: true, isEvaluation: false }).state).toBe('LICENSED');
    expect(cls({ active: true, isEvaluation: true, trialEndDate: iso(NOW + DAY) }).state).toBe('TRIAL');
    expect(cls({ active: false }).reason).toBe('INACTIVE');
    expect(cls(undefined)).toMatchObject({ state: 'UNLICENSED', reason: 'LICENSE_UNDEFINED' });
    expect(paidFeaturesAllowed(cls({}))).toBe(false);
  });
  it('expired by subscriptionEndDate and trialEndDate', () => {
    expect(cls({ active: false, subscriptionEndDate: iso(NOW - DAY) }).reason).toBe('EXPIRED');
    expect(cls({ active: false, isEvaluation: true, trialEndDate: iso(NOW - DAY) }).reason).toBe('EXPIRED');
  });
  it('reactivation: inactive -> active at the same clock returns to paid; no sticky lapse', () => {
    const lapsed = cls({ active: false, subscriptionEndDate: iso(NOW - DAY) });
    const back = cls({ active: true, subscriptionEndDate: iso(NOW + 30 * DAY), capabilitySet: 'capabilitystandard' });
    expect(paidFeaturesAllowed(lapsed)).toBe(false);
    expect(paidFeaturesAllowed(back)).toBe(true);
    expect(cls({ active: false }).state).toBe('UNLICENSED');
  });
  it('free floor is never paywalled in any state, also after lapse or unknown', () => {
    expect(FREE_FLOOR_FEATURES.length).toBeGreaterThan(0);
    for (const id of FEATURE_IDS) if (FEATURE_POLICY[id].tier === 'FREE') expect(FREE_FLOOR_FEATURES).toContain(id);
  });
});

describe('contexts', () => {
  it('request context reads only context.license; top-level fields are ignored', () => {
    expect(readLicenseFromRequest({ license: { active: true }, payload: { license: { active: true } } }).snapshot.present).toBe(false);
    expect(readLicenseFromRequest({ context: { license: { active: true } } }).snapshot.active).toBe(true);
  });
  it('scheduled/consumer context without a licence object skips the run (fail closed, UNVERIFIED hosted)', () => {
    const cfg = { lapseGraceMs: 0, transitionNoticeMs: 0 };
    for (const serverContext of [{}, undefined, null, { license: undefined }]) {
      const g = scheduledRunGate({ serverContext, nowMs: NOW, observation: null, config: cfg, freshness: 'FRESH' });
      expect(g.run).toBe(false); expect(g.jiraCallsAllowed).toBe(0);
    }
    expect(scheduledRunGate({ serverContext: { license: { active: true, capabilitySet: 'capabilityadvanced', x: 1 } }, nowMs: NOW, observation: null, config: cfg, freshness: 'FRESH' }).run).toBe(true);
    expect(scheduledRunGate({ serverContext: { license: { active: true, capabilitySet: 'bogus' } }, nowMs: NOW, observation: null, config: cfg, freshness: 'FRESH' }).run).toBe(false);
  });
});

describe('R74: documented optional metadata is nullable (null = not set), active stays strict', () => {
  const full = { active: true, isEvaluation: false, trialEndDate: null, subscriptionEndDate: null, billingPeriod: null, ccpEntitlementId: null, ccpEntitlementSlug: null, supportEntitlementNumber: null, type: null, capabilitySet: null, isActive: null };
  it('a paid active licence with every optional field null is NOT malformed and is LICENSED', () => {
    const r = readLicenseSnapshot(full);
    expect(r.malformed).toBe(false);
    expect(cls(full).state).toBe('LICENSED');
    expect(paidFeaturesAllowed(cls(full))).toBe(true);
  });
  it('null optional metadata never grants: inactive stays inactive, missing active stays UNKNOWN', () => {
    expect(paidFeaturesAllowed(cls({ ...full, active: false }))).toBe(false);
    const { active: _a, ...noActive } = full;
    expect(paidFeaturesAllowed(cls(noActive))).toBe(false);
  });
  it('active itself must be a boolean: null, string and number are malformed and never paid', () => {
    for (const a of [null, 'true', 1]) { expect(readLicenseSnapshot({ ...full, active: a }).malformed).toBe(true); expect(paidFeaturesAllowed(cls({ ...full, active: a }))).toBe(false); }
  });
  it('non-null wrong types for optional fields are still malformed', () => {
    for (const bad of [{ isEvaluation: 'no' }, { trialEndDate: 5 }, { subscriptionEndDate: 'not a date' }, { billingPeriod: 3 }]) expect(readLicenseSnapshot({ ...full, ...bad }).malformed).toBe(true);
  });
  it('an inactive licence past its subscriptionEndDate (null trialEndDate) is EXPIRED, not paid; active remains the sole authority', () => {
    const a = cls({ ...full, active: false, subscriptionEndDate: iso(NOW - DAY) });
    expect(a.reason).toBe('EXPIRED'); expect(paidFeaturesAllowed(a)).toBe(false);
  });
});
