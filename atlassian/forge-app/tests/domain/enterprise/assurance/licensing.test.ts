/**
 * Lane 5 / native licensing adapter (pure). Requirements L02, L03, L04, L05, L14, T8 (r64 traceability). The license value is read ONLY from the server-side
 * resolver context; every malformed shape fails closed (UNKNOWN, never LICENSED); the free floor is never paywalled; unlicensed means free features only.
 */
import { describe, it, expect } from 'vitest';
import {
  readLicenseSnapshot, readLicenseFromRequest, classifyEntitlement, DOCUMENTED_LICENSE_FIELDS,
  CAPABILITY_TIER, FEATURE_POLICY, FREE_FLOOR_FEATURES, isFreeFloorFeature, paidFeaturesAllowed,
  validateLicensingConfig, observeEntitlement, effectivePaidAccess, existingFreeInstallTransition,
  scheduledRunGate, chunkBoundaryGate, skippedUnlicensedLedgerEntry,
  type LicensingConfig, type EntitlementObservation,
} from '../../../../src/domain/enterprise/assurance/licensing';
import { CAPABILITIES } from '../../../../src/domain/enterprise/sharedContracts';

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const DAY = 86_400_000;
const cfg: LicensingConfig = { lapseGraceMs: 7 * DAY, transitionNoticeMs: 30 * DAY };
const state = (raw: unknown, now = NOW) => classifyEntitlement(readLicenseSnapshot(raw), now, 'FRESH');

describe('classification of the five documented license contexts', () => {
  it('active paid license is LICENSED', () => {
    const a = state({ active: true, isEvaluation: false });
    expect(a.state).toBe('LICENSED');
    expect(a.reason).toBe('ACTIVE_PAID');
    expect(a.lapse).toBe('NONE');
  });
  it('active license with isEvaluation true is TRIAL; trial end date is carried for display only', () => {
    const a = state({ active: true, isEvaluation: true, trialEndDate: '2026-12-30T00:00:00.000Z' });
    expect(a.state).toBe('TRIAL');
    expect(a.displayTrialEndDate).toBe('2026-12-30T00:00:00.000Z');
  });
  it('inactive license is UNLICENSED (INACTIVE) and carries no end-date claim when there is none', () => {
    const a = state({ active: false });
    expect(a).toMatchObject({ state: 'UNLICENSED', reason: 'INACTIVE', lapse: 'INACTIVE' });
  });
  it('inactive with an end date in the past is UNLICENSED (EXPIRED), for subscription and for trial', () => {
    expect(state({ active: false, subscriptionEndDate: '2026-11-01T00:00:00.000Z' })).toMatchObject({ state: 'UNLICENSED', reason: 'EXPIRED', lapse: 'EXPIRED' });
    expect(state({ active: false, isEvaluation: true, trialEndDate: '2026-12-01T00:00:00.000Z' })).toMatchObject({ state: 'UNLICENSED', reason: 'EXPIRED' });
  });
  it('inactive with an end date in the future is INACTIVE, not EXPIRED (the date alone never grants or removes anything)', () => {
    expect(state({ active: false, subscriptionEndDate: '2027-01-01T00:00:00.000Z' })).toMatchObject({ state: 'UNLICENSED', reason: 'INACTIVE' });
  });
  it('license undefined (free app, unlisted, unsubscribed, dev, staging) is UNLICENSED, never UNKNOWN: it is the documented normal case', () => {
    for (const raw of [undefined]) expect(state(raw)).toMatchObject({ state: 'UNLICENSED', reason: 'LICENSE_UNDEFINED', lapse: 'NONE' });
    expect(readLicenseSnapshot(undefined).snapshot.present).toBe(false);
  });
  it('the platform end dates never change the state of an ACTIVE license (active is the only documented authority)', () => {
    expect(state({ active: true, subscriptionEndDate: '2020-01-01T00:00:00.000Z' }).state).toBe('LICENSED');
    const t = state({ active: true, isEvaluation: true, trialEndDate: '2020-01-01T00:00:00.000Z' });
    expect(t.state).toBe('TRIAL');
    expect(t.anomalies).toContain('END_DATE_IN_PAST_WHILE_ACTIVE');
  });
});

describe('malformed license values fail closed (UNKNOWN, paid features refused)', () => {
  const bad: Array<[string, unknown]> = [
    ['active as the string "true"', { active: 'true' }],
    ['active as number 1', { active: 1 }],
    ['active null', { active: null }],
    ['isEvaluation as string', { active: true, isEvaluation: 'yes' }],
    ['trialEndDate NaN date', { active: true, isEvaluation: true, trialEndDate: 'not-a-date' }],
    ['trialEndDate number', { active: true, trialEndDate: 12345 }],
    ['subscriptionEndDate empty', { active: false, subscriptionEndDate: '' }],
    // 'unknown extra field' moved out: additive schema evolution must not deny a valid licence (r72, see licenceR72.test.ts)
    ['extra field __proto__', JSON.parse('{"active":true,"__proto__":{"active":true}}')],
    ['license is a string', 'active'],
    ['license is a number', 1],
    ['license is true', true],
    ['license is null', null],
    ['license is an array', [{ active: true }]],
    ['license is a function', () => ({ active: true })],
    ['class instance', new (class L { active = true })()],
    ['object without active', { isEvaluation: false }],
    ['empty object', {}],
  ];
  it.each(bad)('%s -> UNKNOWN and paid features are not allowed', (_name, raw) => {
    const r = readLicenseSnapshot(raw);
    const a = classifyEntitlement(r, NOW, 'FRESH');
    expect(a.state).toBe('UNKNOWN');
    expect(paidFeaturesAllowed(a)).toBe(false);
  });
  it('a malformed value never yields active:true in the snapshot', () => {
    for (const [, raw] of bad) expect(readLicenseSnapshot(raw).snapshot.active).not.toBe(true);
  });
  it('the documented field list is exactly the platform LicenseDetails fields (extension is a conscious data change)', () => {
    expect([...DOCUMENTED_LICENSE_FIELDS].sort()).toEqual(['active', 'billingPeriod', 'capabilitySet', 'ccpEntitlementId', 'ccpEntitlementSlug', 'isActive', 'isEvaluation', 'subscriptionEndDate', 'supportEntitlementNumber', 'trialEndDate', 'type']);
    expect(state({ active: true, billingPeriod: 'MONTHLY', type: 'COMMERCIAL', ccpEntitlementId: 'x', ccpEntitlementSlug: 'y', supportEntitlementNumber: 'SEN-1' }).state).toBe('LICENSED');
  });
  it('documented fields with the wrong type are malformed too', () => {
    expect(state({ active: true, billingPeriod: 7 }).state).toBe('UNKNOWN');
  });
});

describe('the license is read ONLY from the server-side context, never from payload or browser hints', () => {
  it('reads request.context.license', () => {
    expect(classifyEntitlement(readLicenseFromRequest({ context: { license: { active: true } } }), NOW, 'FRESH').state).toBe('LICENSED');
  });
  it('ignores a forged license in every client-controlled location', () => {
    const forged = { active: true };
    const req = { call: { functionKey: 'k', payload: { license: forged, context: { license: forged } } }, license: forged, payload: { license: forged }, isLicensed: true, entitlement: 'LICENSED', context: { accountId: 'a' } };
    const r = readLicenseFromRequest(req);
    expect(r.snapshot.present).toBe(false);
    expect(classifyEntitlement(r, NOW, 'FRESH').state).toBe('UNLICENSED');
  });
  it('a request with no context, a non-object request or a non-object context never throws and is not licensed', () => {
    for (const req of [undefined, null, 5, 'x', [], { context: null }, { context: 7 }, {}]) {
      expect(classifyEntitlement(readLicenseFromRequest(req), NOW, 'FRESH').state).not.toBe('LICENSED');
    }
  });
});

describe('policy table: free floor versus paid, derived from the shared capability list', () => {
  it('every shared capability has a tier (deny-by-default: a new capability must be classified)', () => {
    for (const c of CAPABILITIES) expect(['FREE', 'PAID']).toContain(CAPABILITY_TIER[c]);
    expect(Object.keys(CAPABILITY_TIER).sort()).toEqual([...CAPABILITIES].sort());
  });
  it('the free floor lists collection, coverage, recheck, format-4 and format-5 export (R76 final closure), deletion, reading and exporting stored evidence and offline verification', () => {
    expect([...FREE_FLOOR_FEATURES].sort()).toEqual([
      'COLLECT_MANUAL', 'COVERAGE_VIEW', 'DELETE_STORED_EVIDENCE', 'EXPORT_PACK_V4', 'EXPORT_PACK_V5', 'EXPORT_STORED_EVIDENCE', 'OFFLINE_VERIFICATION', 'READ_STORED_EVIDENCE', 'RECHECK_LIFECYCLE',
    ]);
  });
  it('every free-floor feature is FREE in the table and every paid feature is not in the floor', () => {
    for (const f of FREE_FLOOR_FEATURES) { expect(FEATURE_POLICY[f].tier).toBe('FREE'); expect(isFreeFloorFeature(f)).toBe(true); }
    for (const [f, p] of Object.entries(FEATURE_POLICY)) if (p.tier === 'PAID') expect(isFreeFloorFeature(f as any)).toBe(false);
  });
  it('scheduled collection, review workflow, approvals, exceptions and audit history are PAID', () => {
    for (const f of ['COLLECT_SCHEDULED', 'REVIEW_WORKFLOW', 'APPROVAL_WORKFLOW', 'EXCEPTION_WORKFLOW', 'REMEDIATION_TRACKING', 'AUDIT_HISTORY', 'RETENTION_CONFIGURATION', 'COMPARISON_DRIFT'] as const) expect(FEATURE_POLICY[f].tier).toBe('PAID');
  });
  it('after a lapse (UNLICENSED, EXPIRED, UNKNOWN) every free-floor feature is still available and no paid feature is', () => {
    for (const raw of [undefined, { active: false }, { active: false, subscriptionEndDate: '2026-01-01T00:00:00.000Z' }, { active: 'x' }]) {
      const a = state(raw);
      expect(paidFeaturesAllowed(a)).toBe(false);
      for (const f of FREE_FLOOR_FEATURES) expect(isFreeFloorFeature(f)).toBe(true);
    }
  });
});

describe('licensing configuration is injected and validated (no default numbers)', () => {
  it('accepts explicit non-negative integer millisecond values up to the ceiling', () => {
    expect(validateLicensingConfig(cfg).ok).toBe(true);
    expect(validateLicensingConfig({ lapseGraceMs: 0, transitionNoticeMs: 0 }).ok).toBe(true);
  });
  it.each([
    [{}], [{ lapseGraceMs: 1 }], [{ lapseGraceMs: -1, transitionNoticeMs: 0 }], [{ lapseGraceMs: 1.5, transitionNoticeMs: 0 }], [{ lapseGraceMs: NaN, transitionNoticeMs: 0 }],
    [{ lapseGraceMs: '7', transitionNoticeMs: 0 }], [{ lapseGraceMs: 400 * DAY, transitionNoticeMs: 0 }], [null], [{ lapseGraceMs: 0, transitionNoticeMs: 0, extra: 1 }],
  ])('rejects %j', (c) => { expect(validateLicensingConfig(c as any).ok).toBe(false); });
});

describe('subscription lifecycle as pure state functions (no storage, no clock)', () => {
  const obs = (raw: unknown, prev: EntitlementObservation | null, now = NOW, c = cfg) => observeEntitlement(prev, state(raw, now), now, c);

  it('first observation of an undefined license on an install that already holds free-product data is an EXISTING_FREE_INSTALL transition', () => {
    const r = obs(undefined, null);
    expect(r.transition).toBe('FIRST_OBSERVATION_UNLICENSED');
    expect(r.next).toMatchObject({ lastState: 'UNLICENSED', lapsedSinceMs: null, firstObservedAtMs: NOW });
    const t = existingFreeInstallTransition({ hasPriorFreeData: true, observation: r.next, nowMs: NOW, config: cfg });
    expect(t.freeFeatures).toBe('ALL_PRESERVED');
    expect(t.paidFeatures).toBe('REQUIRES_SUBSCRIPTION');
    expect(t.noticeVisible).toBe(true);
    expect(t.noticeEndsAtMs).toBe(NOW + 30 * DAY);
    expect(t.appBroken).toBe(false);
  });
  it('the transition notice ends after the injected period but the free floor never ends', () => {
    const r = obs(undefined, null);
    const t = existingFreeInstallTransition({ hasPriorFreeData: true, observation: r.next, nowMs: NOW + 31 * DAY, config: cfg });
    expect(t.noticeVisible).toBe(false);
    expect(t.freeFeatures).toBe('ALL_PRESERVED');
  });
  it('a fresh install without prior data gets no transition notice', () => {
    const r = obs(undefined, null);
    expect(existingFreeInstallTransition({ hasPriorFreeData: false, observation: r.next, nowMs: NOW, config: cfg }).noticeVisible).toBe(false);
  });
  it('activation: UNLICENSED -> LICENSED', () => {
    const first = obs(undefined, null).next;
    const r = obs({ active: true }, first, NOW + DAY);
    expect(r.transition).toBe('ACTIVATED');
    expect(r.next.lastState).toBe('LICENSED');
    expect(r.next.lapsedSinceMs).toBeNull();
  });
  it('trial start and trial conversion', () => {
    const first = obs(undefined, null).next;
    const t = obs({ active: true, isEvaluation: true }, first, NOW + DAY);
    expect(t.transition).toBe('TRIAL_STARTED');
    const c = obs({ active: true, isEvaluation: false }, t.next, NOW + 20 * DAY);
    expect(c.transition).toBe('TRIAL_CONVERTED');
  });
  it('cancellation or expiry records the lapse time once; a repeated observation does not move it', () => {
    const lic = obs({ active: true }, null).next;
    const l1 = obs({ active: false }, lic, NOW + 2 * DAY);
    expect(l1.transition).toBe('LAPSED');
    expect(l1.next.lapsedSinceMs).toBe(NOW + 2 * DAY);
    const l2 = obs({ active: false }, l1.next, NOW + 5 * DAY);
    expect(l2.transition).toBe('NO_CHANGE');
    expect(l2.next.lapsedSinceMs).toBe(NOW + 2 * DAY);
  });
  it('re-subscription clears the lapse', () => {
    const lic = obs({ active: true }, null).next;
    const l1 = obs({ active: false }, lic, NOW + 2 * DAY).next;
    const r = obs({ active: true }, l1, NOW + 3 * DAY);
    expect(r.transition).toBe('REACTIVATED');
    expect(r.next.lapsedSinceMs).toBeNull();
  });
  it('an UNKNOWN (malformed) observation never starts, extends or ends anything and never grants', () => {
    const lic = obs({ active: true }, null).next;
    const r = obs({ active: 'true' }, lic, NOW + DAY);
    expect(r.transition).toBe('OBSERVATION_UNRELIABLE');
    expect(r.next.lastState).toBe('LICENSED');                           // memory kept, but effective access below is denied
    expect(effectivePaidAccess(state({ active: 'true' }), r.next, NOW + DAY, cfg).paid).toBe('DENIED');
  });
  it('a clock that moves backwards is refused (the observation is returned unchanged with a transition code)', () => {
    const lic = obs({ active: true }, null).next;
    const r = obs({ active: false }, lic, NOW - DAY);
    expect(r.transition).toBe('CLOCK_REGRESSION');
    expect(r.next).toEqual(lic);
  });
  it('a corrupt previous observation is treated as no observation (fail closed for grace)', () => {
    const r = obs({ active: false }, { lastState: 'LICENSED', lastObservedAtMs: 'x', firstObservedAtMs: 1, lapsedSinceMs: null } as any);
    expect(r.transition).toBe('FIRST_OBSERVATION_UNLICENSED');
    expect(r.next.lapsedSinceMs).toBeNull();
  });

  describe('grace after a lapse (injected length)', () => {
    const lapsed = (at: number): EntitlementObservation => ({ lastState: 'UNLICENSED', lastObservedAtMs: at, firstObservedAtMs: at - 100 * DAY, lapsedSinceMs: at });
    it('LICENSED and TRIAL are ALLOWED', () => {
      expect(effectivePaidAccess(state({ active: true }), null, NOW, cfg).paid).toBe('ALLOWED');
      expect(effectivePaidAccess(state({ active: true, isEvaluation: true }), null, NOW, cfg).paid).toBe('ALLOWED');
    });
    it('inside the grace window paid access is GRACE with the end time; after it, DENIED', () => {
      const o = lapsed(NOW - 3 * DAY);
      const g = effectivePaidAccess(state({ active: false }), o, NOW, cfg);
      expect(g).toMatchObject({ paid: 'GRACE', graceEndsAtMs: NOW - 3 * DAY + 7 * DAY });
      expect(effectivePaidAccess(state({ active: false }), lapsed(NOW - 8 * DAY), NOW, cfg).paid).toBe('DENIED');
    });
    it('grace length 0 means immediate refusal (the r63 3.3 behaviour)', () => {
      expect(effectivePaidAccess(state({ active: false }), lapsed(NOW), NOW, { lapseGraceMs: 0, transitionNoticeMs: 0 }).paid).toBe('DENIED');
    });
    it('no recorded lapse, undefined license, unknown state, or a lapse in the future: DENIED (grace needs proof)', () => {
      expect(effectivePaidAccess(state({ active: false }), null, NOW, cfg).paid).toBe('DENIED');
      expect(effectivePaidAccess(state(undefined), lapsed(NOW - DAY), NOW, cfg).paid).toBe('DENIED');
      expect(effectivePaidAccess(state({ active: 1 }), lapsed(NOW - DAY), NOW, cfg).paid).toBe('DENIED');
      expect(effectivePaidAccess(state({ active: false }), lapsed(NOW + DAY), NOW, cfg).paid).toBe('DENIED');
    });
    it('free features are ALLOWED in every case', () => {
      for (const raw of [undefined, { active: false }, { active: 'x' }, { active: true }]) expect(effectivePaidAccess(state(raw), null, NOW, cfg).free).toBe('ALLOWED');
    });
  });
});

describe('scheduled / asynchronous execution has no user: gate on entitlement only (filter.appIsLicensed equivalent)', () => {
  const lic = (raw: unknown) => ({ license: raw });
  it('runs for LICENSED and TRIAL, skips for UNLICENSED, UNKNOWN and undefined', () => {
    expect(scheduledRunGate({ serverContext: lic({ active: true }), nowMs: NOW, observation: null, config: cfg, freshness: 'FRESH' }).run).toBe(true);
    expect(scheduledRunGate({ serverContext: lic({ active: true, isEvaluation: true }), nowMs: NOW, observation: null, config: cfg, freshness: 'FRESH' }).run).toBe(true);
    for (const raw of [undefined, { active: false }, { active: 'true' }, null]) {
      const g = scheduledRunGate({ serverContext: lic(raw), nowMs: NOW, observation: null, config: cfg, freshness: 'FRESH' });
      expect(g.run).toBe(false);
      expect(g.ledger).toBe('SKIPPED_UNLICENSED');
      expect(g.jiraCallsAllowed).toBe(0);
    }
  });
  it('a missing or non-object server context is not licensed', () => {
    for (const ctx of [undefined, null, 4, 'x']) expect(scheduledRunGate({ serverContext: ctx, nowMs: NOW, observation: null, config: cfg, freshness: 'FRESH' }).run).toBe(false);
  });
  it('the gate has no administrator input at all (there is no user in a scheduled invocation)', () => {
    const g = scheduledRunGate({ serverContext: lic({ active: true }), nowMs: NOW, observation: null, config: cfg, freshness: 'FRESH' } as any);
    expect(Object.keys(g)).not.toContain('administrator');
  });
  it('grace keeps scheduled runs going until it ends, then stops them', () => {
    const o: EntitlementObservation = { lastState: 'UNLICENSED', lastObservedAtMs: NOW - DAY, firstObservedAtMs: NOW - 90 * DAY, lapsedSinceMs: NOW - DAY };
    expect(scheduledRunGate({ serverContext: lic({ active: false }), nowMs: NOW, observation: o, config: cfg, freshness: 'FRESH' }).run).toBe(true);
    expect(scheduledRunGate({ serverContext: lic({ active: false }), nowMs: NOW + 7 * DAY, observation: o, config: cfg, freshness: 'FRESH' }).run).toBe(false);
  });
  it('mid-run flip: the next chunk boundary stops with ABORTED_LICENSE and permits no further Jira call', () => {
    const stop = chunkBoundaryGate({ serverContext: lic({ active: false }), nowMs: NOW, observation: null, config: cfg, freshness: 'FRESH' });
    expect(stop).toMatchObject({ continue: false, runState: 'ABORTED_LICENSE', jiraCallsAllowed: 0 });
    const go = chunkBoundaryGate({ serverContext: lic({ active: true }), nowMs: NOW, observation: null, config: cfg, freshness: 'FRESH' });
    expect(go.continue).toBe(true);
  });
  it('the skipped-run ledger entry is one per UTC day, at most 300 bytes, deterministic, and carries no identifiers', () => {
    const a = skippedUnlicensedLedgerEntry(NOW);
    const b = skippedUnlicensedLedgerEntry(NOW + 3 * 3_600_000);
    const c = skippedUnlicensedLedgerEntry(NOW + DAY);
    expect(a.idempotencyKey).toBe(b.idempotencyKey);
    expect(a.idempotencyKey).not.toBe(c.idempotencyKey);
    expect(a.kind).toBe('SCHEDULE_RUN');
    expect(Buffer.byteLength(JSON.stringify({ k: a.idempotencyKey, p: a.payload }), 'utf8')).toBeLessThanOrEqual(300);
    expect(a.payload).toEqual(b.payload);
    expect(JSON.stringify(a)).not.toMatch(/accountId|cloudId|@/);
    expect(a.payload.outcome).toBe('SKIPPED_UNLICENSED');
  });
});
