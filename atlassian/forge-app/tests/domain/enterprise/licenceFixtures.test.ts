/**
 * R74 regression fixtures from OFFICIAL Forge licence schemas (fetched 2026-12-08, see docs/enterprise/LICENCE_API_FALLBACK.md).
 * Sources: app-editions page (capabilitySet: 'capabilitystandard ' | 'capabilityadvanced' | null, stray space as printed), app-context-api page (all-optional License type),
 * License API page (GET /forge/app/v1/license: active/isEvaluation boolean non-null, type/trialEndDate/supportEntitlementNumber nullable, empty `data` = no licence,
 * documented example capabilitySet "capabilityAdvanced"). The License API example timestamp format is not reproduced verbatim by the source extraction, so dates here are ISO-8601 stand-ins.
 */
import { describe, it, expect } from 'vitest';
import { readLicenseSnapshot, classifyEntitlement, paidFeaturesAllowed } from '../../../src/domain/enterprise/entitlement';

const NOW = Date.UTC(2026, 11, 8, 12);
const cls = (raw: unknown) => classifyEntitlement(readLicenseSnapshot(raw), NOW, 'FRESH');

describe('official schema fixtures: editions page capabilitySet union', () => {
  it.each(['capabilitystandard ', 'capabilityadvanced', null])('capabilitySet %j with active=true is LICENSED', (cs) => {
    const a = cls({ active: true, capabilitySet: cs });
    expect(a.state).toBe('LICENSED'); expect(paidFeaturesAllowed(a)).toBe(true);
  });
  it('active=false with a valid capabilitySet never grants', () => {
    const a = cls({ active: false, capabilitySet: 'capabilityadvanced' });
    expect(a.state).toBe('UNLICENSED'); expect(paidFeaturesAllowed(a)).toBe(false);
  });
  it('unknown capabilitySet string => UNKNOWN, paid denied', () => {
    const a = cls({ active: true, capabilitySet: 'capabilityenterprise' });
    expect(a.state).toBe('UNKNOWN'); expect(paidFeaturesAllowed(a)).toBe(false);
  });
});

describe('official schema fixtures: License API data (nullable documented metadata)', () => {
  const commercial = { active: true, type: 'commercial', isEvaluation: false, trialEndDate: null, subscriptionEndDate: '2027-01-01T00:00:00.000Z', billingPeriod: 'ANNUAL', supportEntitlementNumber: null, ccpEntitlementId: 'ent-1', ccpEntitlementSlug: 'slug-1', capabilitySet: 'capabilityadvanced' };
  it('commercial active licence with null optional metadata is LICENSED', () => {
    const a = cls(commercial);
    expect(a.state).toBe('LICENSED'); expect(a.reason).toBe('ACTIVE_PAID'); expect(paidFeaturesAllowed(a)).toBe(true);
  });
  it('type null is accepted (documented nullable)', () => { expect(cls({ ...commercial, type: null }).state).toBe('LICENSED'); });
  it('active must be strictly boolean (string/null/number are malformed, paid denied)', () => {
    for (const active of ['true', 1, null]) { const a = cls({ ...commercial, active }); expect(a.state).toBe('UNKNOWN'); expect(paidFeaturesAllowed(a)).toBe(false); }
  });
  it('empty data object (documented "no licence") is not a grant: UNKNOWN until an adapter maps it to absent', () => {
    const a = cls({}); expect(a.state).toBe('UNKNOWN'); expect(a.reason).toBe('ACTIVE_FLAG_MISSING'); expect(paidFeaturesAllowed(a)).toBe(false);
  });
  it('per-app error entry shape is not a licence', () => {
    const a = cls({ error: { type: 'NOT_FOUND', message: 'x' } }); expect(paidFeaturesAllowed(a)).toBe(false);
  });
  it('trial: isEvaluation true with active true is TRIAL', () => {
    expect(cls({ ...commercial, isEvaluation: true, trialEndDate: '2027-01-01T00:00:00.000Z', subscriptionEndDate: null }).state).toBe('TRIAL');
  });
});

describe('KNOWN DEFECT (R74): capabilitySet casing differs between official pages', () => {
  // The License API page example shows "capabilityAdvanced" (camelCase); the editions page shows lower-case. The parser compares case-sensitively after trim(),
  // so a genuine active licence from the License API would be classified UNKNOWN (fail-closed, but a paying customer would be denied). Fix: compare caps.trim().toLowerCase().
  // it.fails: passes while the defect exists; when the parser is fixed this test FAILS and must be converted to a normal `it`.
  it('accepts camelCase capabilityAdvanced / capabilityStandard as documented by the License API page', () => {
    expect(cls({ active: true, capabilitySet: 'capabilityAdvanced' }).state).toBe('LICENSED');
    expect(cls({ active: true, capabilitySet: 'capabilityStandard' }).state).toBe('LICENSED');
  });
});
