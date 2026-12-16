import { describe, it, expect } from 'vitest';
import { known, UNKNOWN, rollup, validateMarketplaceMetrics, type MarketplaceMetrics } from '../../../src/domain/platform/marketplaceMetrics';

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
});
