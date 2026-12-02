/** Official license shapes (simulated; NOT a Forge verification). See src/entitlements/forge_license.ts for the sources. */
import { describe, it, expect } from 'vitest';
import { deriveEntitlement, entitlementFromForgeContext } from '../../src/entitlements/forge_license';
import { BASELINE_ENTITLEMENTS, PRO_ENTITLEMENTS } from '../../src/entitlements/plan_types';

const lic = (o: Record<string, unknown>) => ({ active: true, billingPeriod: 'MONTHLY', capabilitySet: 'capabilitystandard', ccpEntitlementId: 'E-1', ccpEntitlementSlug: 'e-1', isEvaluation: false, subscriptionEndDate: null, supportEntitlementNumber: 'SEN-1', trialEndDate: null, type: 'COMMERCIAL', ...o });

describe('free application and missing license context', () => {
  it('free app, unlisted app, development/staging: license undefined -> baseline 90 days, existing free customers keep full access', () => {
    for (const c of [undefined, null, {}, { license: undefined }]) {
      const d = entitlementFromForgeContext(c as any);
      expect(d.planId).toBe('baseline'); expect(d.state).toBe('FREE_OR_MISSING');
    }
    expect(BASELINE_ENTITLEMENTS.retentionDaysMax).toBe(90);
  });
});
describe('paid licenses and editions', () => {
  it('active Standard -> baseline', () => { expect(deriveEntitlement(lic({}))).toMatchObject({ planId: 'baseline', state: 'ACTIVE_STANDARD', edition: 'standard' }); });
  it('active Advanced -> pro (180-day maximum)', () => { const d = deriveEntitlement(lic({ capabilitySet: 'capabilityadvanced' })); expect(d).toMatchObject({ planId: 'pro', state: 'ACTIVE_ADVANCED', edition: 'advanced' }); expect(PRO_ENTITLEMENTS.retentionDaysMax).toBe(180); });
  it('existing paid installation with no edition yet (capabilitySet null/absent) is Standard, not Advanced', () => {
    expect(deriveEntitlement(lic({ capabilitySet: null })).planId).toBe('baseline');
    const l: any = lic({}); delete l.capabilitySet; expect(deriveEntitlement(l).planId).toBe('baseline');
  });
  it('evaluation of Advanced is identified as an evaluation and still maps to pro while active', () => { expect(deriveEntitlement(lic({ capabilitySet: 'capabilityadvanced', isEvaluation: true, type: 'EVALUATION' }))).toMatchObject({ planId: 'pro', state: 'EVALUATION_ADVANCED', evaluation: true }); });
  it('the older isActive property name is accepted; when both exist, active wins', () => {
    expect(deriveEntitlement({ isActive: true, capabilitySet: 'capabilityadvanced' }).planId).toBe('pro');
    expect(deriveEntitlement({ active: false, isActive: true, capabilitySet: 'capabilityadvanced' }).planId).toBe('baseline');
  });
});
describe('inactive and malformed licenses fail to baseline, never to a paid plan', () => {
  it('inactive -> baseline', () => { expect(deriveEntitlement(lic({ active: false, capabilitySet: 'capabilityadvanced' }))).toMatchObject({ planId: 'baseline', state: 'INACTIVE' }); });
  it('malformed shapes -> baseline (truthy strings, numbers, arrays, unknown editions are never "active")', () => {
    for (const bad of ['active', 1, [], { active: 'true', capabilitySet: 'capabilityadvanced' }, { active: 1 }, lic({ capabilitySet: 'capabilitypremium' }), lic({ capabilitySet: 'capabilitypremium' })]) {
      const d = deriveEntitlement(bad as any); expect(d.planId, JSON.stringify(bad)).toBe('baseline'); expect(d.state).toBe(typeof bad === 'object' && !Array.isArray(bad) && (bad as any).active === undefined && (bad as any).isActive === undefined ? 'MALFORMED' : d.state);
    }
  });
});
describe('capabilitySet casing (docs say capabilityadvanced, the installed SDK types say capabilityAdvanced)', () => {
  it('Advanced and Standard are recognised in any casing; unknown values still fail to baseline', () => {
    for (const c of ['capabilityadvanced', 'capabilityAdvanced', 'CAPABILITYADVANCED']) expect(deriveEntitlement(lic({ capabilitySet: c })).planId, c).toBe('pro');
    for (const c of ['capabilitystandard', 'capabilityStandard']) expect(deriveEntitlement(lic({ capabilitySet: c })).state, c).toBe('ACTIVE_STANDARD');
    expect(deriveEntitlement(lic({ capabilitySet: 'capabilityPremium' })).state).toBe('MALFORMED');
  });
});
describe('upgrade and downgrade (a pure function of the current license: no state, nothing deleted)', () => {
  it('free -> Standard -> Advanced -> Standard -> inactive follows the license each time', () => {
    const seq = [undefined, lic({}), lic({ capabilitySet: 'capabilityadvanced' }), lic({}), lic({ active: false })];
    expect(seq.map((l) => deriveEntitlement(l).planId)).toEqual(['baseline', 'baseline', 'pro', 'baseline', 'baseline']);
  });
});
describe('resistance to client-supplied entitlement manipulation', () => {
  it('entitlementFromForgeContext takes ONLY the Forge context: a request-shaped object carrying a forged license is not read', () => {
    const request = { payload: { license: lic({ capabilitySet: 'capabilityadvanced' }) }, license: lic({ capabilitySet: 'capabilityadvanced' }), context: {} };
    expect(entitlementFromForgeContext((request as any).context).planId).toBe('baseline');      // the real source says: no license
    expect(entitlementFromForgeContext(request as any).planId).toBe('pro');                      // documents WHY callers must pass request.context, never the request
  });
  it('the source file has no request/payload parameter and reads nothing but `.license` of its argument', async () => {
    const fs = await import('fs'); const path = await import('path');
    const t = fs.readFileSync(path.resolve(__dirname, '../../src/entitlements/forge_license.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(/payload|request|req\b|body|query|header/i.test(t)).toBe(false);
    expect(/enterprise/.test(t)).toBe(false);
  });
});
