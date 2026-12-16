/**
 * XP23 (local slice): neutral per-marketplace metrics schema. Pure domain, no I/O, no clock. NOT the command centre (gated on owner approval) and no collector.
 *
 * Honesty rules (R68): an unknown metric is UNKNOWN, never zero and never invented; vendor/test installs are never counted as genuine; a rating is only meaningful
 * with its review count; a total is only produced when every contributing marketplace is known.
 */
import { fail, parseUtcIso, type Validation } from '../enterprise/canonical';
import { PLATFORM_IDS, type PlatformId } from './contracts';

export type Known<T> = { readonly state: 'KNOWN'; readonly value: T } | { readonly state: 'UNKNOWN' };
export const known = <T>(value: T): Known<T> => ({ state: 'KNOWN', value });
export const UNKNOWN: Known<never> = { state: 'UNKNOWN' };

export interface MarketplaceMetrics {
  readonly platform: PlatformId;
  readonly marketplace: string;
  readonly asOfUtc: string;
  readonly genuineActiveInstalls: Known<number>;
  readonly vendorOrTestInstalls: Known<number>;
  readonly reviewCount: Known<number>;
  readonly ratingOutOf5: Known<number>;
  readonly payingOrganisations: Known<number>;
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
const knownOk = (k: unknown, pred: (n: number) => boolean): boolean => {
  if (typeof k !== 'object' || k === null) return false;
  const o = k as { state?: unknown; value?: unknown };
  if (o.state === 'UNKNOWN') return Object.keys(o).length === 1;
  return o.state === 'KNOWN' && Object.keys(o).length === 2 && typeof o.value === 'number' && pred(o.value);
};

export function validateMarketplaceMetrics(m: unknown): Validation<MarketplaceMetrics> {
  if (typeof m !== 'object' || m === null) return fail('METRICS_NOT_OBJECT');
  const o = m as Record<string, unknown>;
  if (!PLATFORM_IDS.includes(o.platform as PlatformId)) return fail('METRICS_PLATFORM_INVALID');
  if (typeof o.marketplace !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(o.marketplace)) return fail('METRICS_MARKETPLACE_INVALID');
  if (typeof o.asOfUtc !== 'string' || parseUtcIso(o.asOfUtc) === null) return fail('METRICS_ASOF_INVALID');
  for (const k of ['genuineActiveInstalls', 'vendorOrTestInstalls', 'reviewCount', 'payingOrganisations'] as const) if (!knownOk(o[k], isCount)) return fail(`METRICS_${k}_INVALID`);
  if (!knownOk(o.ratingOutOf5, (n) => n >= 0 && n <= 5)) return fail('METRICS_ratingOutOf5_INVALID');
  const rating = o.ratingOutOf5 as Known<number>, reviews = o.reviewCount as Known<number>;
  if (rating.state === 'KNOWN' && reviews.state === 'UNKNOWN') return fail('METRICS_RATING_WITHOUT_REVIEW_COUNT');
  if (rating.state === 'KNOWN' && reviews.state === 'KNOWN' && reviews.value === 0) return fail('METRICS_RATING_WITH_ZERO_REVIEWS');
  return { ok: true, value: m as MarketplaceMetrics };
}

export interface MetricsRollup {
  readonly genuineActiveInstalls: Known<number>;
  readonly reviewCount: Known<number>;
  readonly payingOrganisations: Known<number>;
  readonly marketplaces: number;
}

const sum = (xs: readonly Known<number>[]): Known<number> => (xs.length === 0 || xs.some((x) => x.state === 'UNKNOWN') ? UNKNOWN : known(xs.reduce((a, x) => a + (x as { value: number }).value, 0)));

/** Cross-marketplace totals. Any UNKNOWN input makes that total UNKNOWN (never a partial sum presented as the total). Vendor/test installs are not an input. */
export function rollup(list: readonly MarketplaceMetrics[]): MetricsRollup {
  return { genuineActiveInstalls: sum(list.map((m) => m.genuineActiveInstalls)), reviewCount: sum(list.map((m) => m.reviewCount)), payingOrganisations: sum(list.map((m) => m.payingOrganisations)), marketplaces: list.length };
}
