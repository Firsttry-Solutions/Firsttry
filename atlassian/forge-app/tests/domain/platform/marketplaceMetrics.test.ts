import { describe, it, expect } from 'vitest';
import { known, UNKNOWN, rollup, buildCommandCentreView, validateMarketplaceMetrics, type MarketplaceMetrics } from '../../../src/domain/platform/marketplaceMetrics';

const base = (o: Partial<MarketplaceMetrics> = {}): MarketplaceMetrics => ({
  platform: 'JIRA_CLOUD', marketplace: 'atlassian', asOfUtc: '2026-12-16T00:00:00Z',
  genuineActiveInstalls: known(10), vendorOrTestInstalls: known(2), reviewCount: known(3), ratingOutOf5: known(4.5), payingOrganisations: known(1), ...o,
});

describe('XP23 neutral marketplace metrics', () => {
  it('accepts a complete record and an all-UNKNOWN record', () => {
    expect(validateMarketplaceMetrics(base()).ok).toBe(true);
    expect(validateMarketplaceMetrics(base({ genuineActiveInstalls: UNKNOWN, vendorOrTestInstalls: UNKNOWN, reviewCount: UNKNOWN, ratingOutOf5: UNKNOWN, payingOrganisations: UNKNOWN })).ok).toBe(true);
  });
  it('rejects invented zero-like or malformed values', () => {
    for (const bad of [{ genuineActiveInstalls: known(-1) }, { genuineActiveInstalls: known(1.5) }, { ratingOutOf5: known(5.1) }, { platform: 'X' }, { marketplace: 'a b' }, { asOfUtc: 'nope' }, { reviewCount: { state: 'UNKNOWN', value: 0 } }, { payingOrganisations: 3 }])
      expect(validateMarketplaceMetrics(base(bad as never)).ok).toBe(false);
  });
  it('a rating needs a known non-zero review count', () => {
    expect(validateMarketplaceMetrics(base({ reviewCount: UNKNOWN })).errors).toContain('METRICS_RATING_WITHOUT_REVIEW_COUNT');
    expect(validateMarketplaceMetrics(base({ reviewCount: known(0) })).errors).toContain('METRICS_RATING_WITH_ZERO_REVIEWS');
  });
  it('rollup sums only when all known; vendor/test installs never counted; empty is UNKNOWN', () => {
    const r = rollup([base(), base({ platform: 'GITHUB', marketplace: 'gh', genuineActiveInstalls: known(5), vendorOrTestInstalls: known(99) })]);
    expect(r.genuineActiveInstalls).toEqual(known(15));
    expect(rollup([base(), base({ genuineActiveInstalls: UNKNOWN })]).genuineActiveInstalls).toEqual(UNKNOWN);
    expect(rollup([]).genuineActiveInstalls).toEqual(UNKNOWN);
  });
  it('command-centre view: targets UNKNOWN by default, weighted rating, invalid record blocks every total', () => {
    const empty = buildCommandCentreView([]);
    expect(empty.targets).toEqual({ genuineActiveInstalls: 'UNKNOWN', ratingOutOf5: 'UNKNOWN', reviewCount: 'UNKNOWN' });
    const v = buildCommandCentreView([base({ genuineActiveInstalls: known(4000), reviewCount: known(100), ratingOutOf5: known(5) }), base({ platform: 'GITHUB', marketplace: 'gh', genuineActiveInstalls: known(1), reviewCount: known(50), ratingOutOf5: known(4) })]);
    expect(v.rollup.genuineActiveInstalls).toEqual(known(4001));
    expect(v.targets).toEqual({ genuineActiveInstalls: 'MET', ratingOutOf5: 'NOT_MET', reviewCount: 'MET' });
    expect(v.ratingOutOf5.state === 'KNOWN' && Math.abs(v.ratingOutOf5.value - (500 + 200) / 150) < 1e-9).toBe(true);
    const bad = buildCommandCentreView([base(), { nope: 1 }]);
    expect(bad.invalid.length).toBe(1);
    expect(bad.rollup.genuineActiveInstalls).toEqual(UNKNOWN);
    expect(bad.targets.genuineActiveInstalls).toBe('UNKNOWN');
  });
});
