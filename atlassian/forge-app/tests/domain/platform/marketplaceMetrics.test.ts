import { describe, it, expect } from 'vitest';
import { freshness, appendMetricsHistory, latestPerMarketplace, known, UNKNOWN, rollup, buildCommandCentreView, validateMarketplaceMetrics, type MarketplaceMetrics } from '../../../src/domain/platform/marketplaceMetrics';

const base = (o: Partial<MarketplaceMetrics> = {}): MarketplaceMetrics => ({
  platform: 'JIRA_CLOUD', marketplace: 'atlassian', asOfUtc: '2026-12-16T00:00:00Z', observedAtUtc: '2026-12-16T01:00:00Z', source: { kind: 'MARKETPLACE_EXPORT', reference: 'export-2026-12-16' },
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

describe('XP23 history', () => {
  it('appends in order, rejects duplicate/out-of-order/invalid, never mutates', () => {
    const h0: MarketplaceMetrics[] = [];
    const a = appendMetricsHistory(h0, base());
    expect(a.ok && a.value.length).toBe(1);
    expect(h0.length).toBe(0);
    const h1 = (a as { value: readonly MarketplaceMetrics[] }).value;
    expect(appendMetricsHistory(h1, base()).errors).toContain('METRICS_HISTORY_DUPLICATE');
    expect(appendMetricsHistory(h1, base({ asOfUtc: '2026-12-15T00:00:00Z' })).errors).toContain('METRICS_HISTORY_OUT_OF_ORDER');
    expect(appendMetricsHistory(h1, { nope: 1 }).ok).toBe(false);
    expect(appendMetricsHistory(h1, base({ platform: 'GITHUB', marketplace: 'gh', asOfUtc: '2026-12-15T00:00:00Z' })).ok).toBe(true);
  });
  it('latest per marketplace feeds the view', () => {
    const h = [base({ asOfUtc: '2026-12-01T00:00:00Z', genuineActiveInstalls: known(1) }), base({ asOfUtc: '2026-12-10T00:00:00Z', genuineActiveInstalls: known(7) })];
    const l = latestPerMarketplace(h);
    expect(l.length).toBe(1);
    expect(l[0].genuineActiveInstalls).toEqual(known(7));
  });
});

describe('XP23 provenance and freshness', () => {
  it('requires source attribution and observation time', () => {
    expect(validateMarketplaceMetrics(base({ source: undefined as never })).errors).toContain('METRICS_SOURCE_INVALID');
    expect(validateMarketplaceMetrics(base({ source: { kind: 'GUESS', reference: 'x' } as never })).errors).toContain('METRICS_SOURCE_INVALID');
    expect(validateMarketplaceMetrics(base({ source: { kind: 'OWNER_ENTERED', reference: '' } })).errors).toContain('METRICS_SOURCE_INVALID');
    expect(validateMarketplaceMetrics(base({ observedAtUtc: 'nope' })).errors).toContain('METRICS_OBSERVEDAT_INVALID');
  });
  it('freshness is explicit and never FRESH for future or bad input', () => {
    const m = base();
    expect(freshness(m, '2026-12-16T02:00:00Z', 3_600_000 * 2)).toBe('FRESH');
    expect(freshness(m, '2026-12-20T00:00:00Z', 3_600_000)).toBe('STALE');
    expect(freshness(m, '2026-12-16T00:00:00Z', 3_600_000)).toBe('UNKNOWN');
    expect(freshness(m, 'bad', 3_600_000)).toBe('UNKNOWN');
    expect(freshness(m, '2026-12-16T02:00:00Z', 0)).toBe('UNKNOWN');
  });
});
