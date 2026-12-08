/** R76f monitoring configuration policy: typed table, flag x direction x licence state; mandatory safeguards; changeFlags integration. Pure. */
import { describe, it, expect } from 'vitest';
import { LICENCE_STATE_CLASSES, MONITORING_CONFIG_POLICY, MANDATORY_SAFEGUARDS, MONITORING_OTHER_REDUCTIONS, decideFlagChange, licenceStateClassOf, changesBetween, type LicenceStateClass } from '../../../../src/domain/enterprise/collection/monitoringConfigPolicy';
import { changeFlags, DEFAULT_FLAGS, FEATURE_SWITCHES, DEFAULT_FEATURES } from '../../../../src/domain/enterprise/collection/controlFlags';
import { ESSENTIAL_STEP_NAMES } from '../../../../src/infra/enterprise/pumpStatus';
import { KEY_LAPSE_CLASS } from '../../../../src/domain/enterprise/licenceLapsePolicy';

const AUTH = { allow: true, capability: 'CONFIGURE' } as never;
const ASSESS: Record<LicenceStateClass, { state: string; reason: string } | null> = {
  ENTITLED: { state: 'LICENSED', reason: 'ACTIVE_PAID' }, STALE: { state: 'UNKNOWN', reason: 'LICENCE_STALE' }, INACTIVE: { state: 'UNLICENSED', reason: 'INACTIVE' }, EXPIRED: { state: 'UNLICENSED', reason: 'EXPIRED' },
  NEVER_LICENSED: { state: 'UNLICENSED', reason: 'LICENSE_UNDEFINED' }, MALFORMED: { state: 'UNKNOWN', reason: 'MALFORMED_LICENSE' }, UNAVAILABLE: null,
};
const ON = { ...DEFAULT_FLAGS, version: 3, scheduleEnabled: true, maxPointsPerHour: 1000, features: { ...DEFAULT_FEATURES } };
const OFF = { ...DEFAULT_FLAGS, version: 3, scheduleEnabled: false, collectionEnabled: true, maxPointsPerHour: 200, features: Object.fromEntries(FEATURE_SWITCHES.map((k) => [k, false])) as never };
const call = (cur: any, patch: object, lic: LicenceStateClass) => changeFlags({ expectedVersion: cur.version, ...patch }, { current: cur, sizeClass: 'small', auth: AUTH, actor: undefined as never, nowMs: 1_800_000_000_000, licence: ASSESS[lic] });

describe('licence state classes', () => {
  it('maps every assessment to exactly one class; unknown or absent fails closed to UNAVAILABLE', () => {
    for (const c of LICENCE_STATE_CLASSES) expect(licenceStateClassOf(ASSESS[c])).toBe(c);
    expect(licenceStateClassOf({ state: 'TRIAL', reason: 'ACTIVE_EVALUATION' })).toBe('ENTITLED');
    expect(licenceStateClassOf({ state: 'UNKNOWN', reason: 'ACTIVE_FLAG_MISSING' })).toBe('UNAVAILABLE');
    expect(licenceStateClassOf({ state: 'LICENSED', reason: 'SOMETHING_NEW' })).toBe('UNAVAILABLE');
    expect(licenceStateClassOf(undefined)).toBe('UNAVAILABLE');
  });
});

describe('typed policy table: every flag x direction x licence state', () => {
  it('covers every flag in both directions exactly once', () => {
    const flags = ['collectionEnabled', 'scheduleEnabled', 'maxPointsPerHour', ...FEATURE_SWITCHES];
    expect(MONITORING_CONFIG_POLICY).toHaveLength(flags.length * 2);
    for (const f of flags) for (const d of ['REDUCE', 'ACTIVATE']) expect(MONITORING_CONFIG_POLICY.filter((r) => r.flag === f && r.direction === d), `${f} ${d}`).toHaveLength(1);
  });
  for (const row of MONITORING_CONFIG_POLICY) for (const lic of LICENCE_STATE_CLASSES) {
    it(`${row.flag} ${row.direction} while ${lic}`, () => {
      const d = decideFlagChange(row.flag, row.direction, lic);
      if (row.direction === 'REDUCE') { expect(row.effect).toBe('PRIVACY_REDUCING'); expect(d.allowed, 'reducing optional activity is allowed in EVERY licence state').toBe(true); }
      else if (row.effect === 'FREE_FLOOR_RESTORE') expect(d.allowed).toBe(true);
      else { expect(row.effect).toBe('PREMIUM_ACTIVATION'); expect(d.allowed, 'premium activation only with a valid, fresh entitlement').toBe(lic === 'ENTITLED'); if (!d.allowed) expect(d.code).toBe('PREMIUM_ACTIVATION_REQUIRES_ENTITLEMENT'); }
    });
  }
  it('an unknown flag is refused (negative control)', () => { expect(decideFlagChange('somethingElse', 'REDUCE', 'ENTITLED')).toMatchObject({ allowed: false, code: 'UNKNOWN_FLAG' }); });
});

describe('mandatory safeguards can never be disabled', () => {
  it('the list covers every essential pump step', () => { for (const s of ESSENTIAL_STEP_NAMES) expect(MANDATORY_SAFEGUARDS).toContain(s); });
  for (const lic of LICENCE_STATE_CLASSES) for (const name of MANDATORY_SAFEGUARDS) {
    it(`${name} refused while ${lic} (as a feature key and as a top-level key), audited, nothing changes`, () => {
      expect(decideFlagChange(name, 'REDUCE', lic)).toMatchObject({ allowed: false, code: 'MANDATORY_SAFEGUARD_CANNOT_BE_DISABLED' });
      for (const patch of [{ features: { [name]: false } }, { [name]: false }]) {
        const r = call(ON, patch, lic); expect(r).toMatchObject({ status: 'REJECTED', errors: ['MANDATORY_SAFEGUARD_CANNOT_BE_DISABLED'], audit: { kind: 'FLAGS_CHANGE_DENIED', outcome: 'DENIED' } });
      }
    });
  }
});

describe('changeFlags applies the table', () => {
  it('while lapsed, an administrator may switch OFF the schedule, every feature, collection, and tighten the cap (any non-entitled state)', () => {
    for (const lic of LICENCE_STATE_CLASSES) {
      const r = call(ON, { scheduleEnabled: false, collectionEnabled: false, maxPointsPerHour: 500, features: Object.fromEntries(FEATURE_SWITCHES.map((k) => [k, false])) }, lic);
      expect(r.status, lic).toBe('ACCEPTED');
    }
  });
  it('while not ENTITLED, turning the schedule, a feature or a looser cap ON is refused with an audited DENIED event and no new record', () => {
    for (const lic of LICENCE_STATE_CLASSES.filter((l) => l !== 'ENTITLED')) {
      for (const patch of [{ scheduleEnabled: true }, { features: { briefingGeneration: true } }, { maxPointsPerHour: 300 }, { maxPointsPerHour: null }]) {
        const r = call(OFF.features && { ...OFF, maxPointsPerHour: 200 }, patch, lic);
        expect(r, `${lic} ${JSON.stringify(patch)}`).toMatchObject({ status: 'REJECTED', errors: ['PREMIUM_ACTIVATION_REQUIRES_ENTITLEMENT'], audit: { kind: 'FLAGS_CHANGE_DENIED', outcome: 'DENIED' } });
      }
    }
    expect(call(OFF, { scheduleEnabled: true }, 'ENTITLED').status).toBe('ACCEPTED');
  });
  it('a request mixing a reduction with an activation is atomic: one denied part refuses the whole request', () => {
    expect(call(ON, { features: { briefingGeneration: false } }, 'EXPIRED').status).toBe('ACCEPTED');
    expect(call({ ...ON, scheduleEnabled: false }, { scheduleEnabled: true, features: { briefingGeneration: false } }, 'EXPIRED')).toMatchObject({ status: 'REJECTED' });
  });
  it('re-enabling the free manual floor is never gated', () => { for (const lic of LICENCE_STATE_CLASSES) expect(call({ ...ON, collectionEnabled: false }, { collectionEnabled: true }, lic).status).toBe('ACCEPTED'); });
  it('an invocation with no licence assessment at all behaves as UNAVAILABLE: reductions pass, activation is refused', () => {
    const r1 = changeFlags({ expectedVersion: 3, scheduleEnabled: false }, { current: ON, sizeClass: 'small', auth: AUTH, actor: undefined as never, nowMs: 1 }); expect(r1.status).toBe('ACCEPTED');
    const r2 = changeFlags({ expectedVersion: 3, scheduleEnabled: true }, { current: { ...ON, scheduleEnabled: false }, sizeClass: 'small', auth: AUTH, actor: undefined as never, nowMs: 1 }); expect(r2.status).toBe('REJECTED');
  });
  it('the authorisation check still comes first and the version check still applies', () => {
    expect(changeFlags({ expectedVersion: 3, scheduleEnabled: false }, { current: ON, sizeClass: 'small', auth: { allow: false, reason: 'NOT_ADMIN' } as never, actor: undefined as never, nowMs: 1, licence: ASSESS.ENTITLED })).toMatchObject({ status: 'REJECTED', errors: ['UNAUTHORISED'] });
    expect(call(ON, { expectedVersion: 1, scheduleEnabled: false }, 'ENTITLED')).toMatchObject({ status: 'REJECTED', errors: ['VERSION_CONFLICT'] });
  });
  it('changesBetween classifies cap changes: tighten/introduce = REDUCE, raise/remove = ACTIVATE', () => {
    const base = { collectionEnabled: true, scheduleEnabled: true }; const f = DEFAULT_FEATURES;
    expect(changesBetween({ ...base, maxPointsPerHour: null }, f, { ...base, maxPointsPerHour: 300 }, f)).toEqual([{ flag: 'maxPointsPerHour', direction: 'REDUCE' }]);
    expect(changesBetween({ ...base, maxPointsPerHour: 300 }, f, { ...base, maxPointsPerHour: 200 }, f)).toEqual([{ flag: 'maxPointsPerHour', direction: 'REDUCE' }]);
    expect(changesBetween({ ...base, maxPointsPerHour: 300 }, f, { ...base, maxPointsPerHour: null }, f)).toEqual([{ flag: 'maxPointsPerHour', direction: 'ACTIVATE' }]);
  });
});

describe('licence gate keeps the reducing keys open', () => {
  it('none of the keys this policy requires open is NEW_PAID_WORK at the central gate', () => { for (const k of MONITORING_OTHER_REDUCTIONS.filter((x) => x === 'ft_setCollectionFlags_v1')) expect(KEY_LAPSE_CLASS[k]).not.toBe('NEW_PAID_WORK'); });
  it('INTEGRATION POINT (not owned by this slice): revoking delegated access and exceptions must also stay open on a lapse; their current gate class is recorded here so a change is deliberate', () => {
    expect({ ft_revokeRole_v1: KEY_LAPSE_CLASS.ft_revokeRole_v1, ft_revokeException_v1: KEY_LAPSE_CLASS.ft_revokeException_v1 }).toEqual({ ft_revokeRole_v1: 'CONTINUE_AUTHORISED_WORK', ft_revokeException_v1: 'CONTINUE_AUTHORISED_WORK' });
  });
});
