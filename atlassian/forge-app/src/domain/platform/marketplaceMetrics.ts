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

export const SOURCE_KINDS = ['MARKETPLACE_API', 'MARKETPLACE_EXPORT', 'OWNER_ENTERED'] as const;
export interface MetricsSource { readonly kind: (typeof SOURCE_KINDS)[number]; readonly reference: string }

export interface MarketplaceMetrics {
  readonly platform: PlatformId;
  readonly marketplace: string;
  /** The moment the figures describe. */
  readonly asOfUtc: string;
  /** When the figures were actually collected/entered (source attribution + freshness basis). */
  readonly observedAtUtc: string;
  /** Where the figures came from. Never fabricated: OWNER_ENTERED must name who/what recorded it in `reference`. */
  readonly source: MetricsSource;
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
  if (typeof o.observedAtUtc !== 'string' || parseUtcIso(o.observedAtUtc) === null) return fail('METRICS_OBSERVEDAT_INVALID');
  const src = o.source as Partial<MetricsSource> | null | undefined;
  if (typeof src !== 'object' || src === null || !SOURCE_KINDS.includes(src.kind as never) || typeof src.reference !== 'string' || !/^[\x20-\x7e]{1,200}$/.test(src.reference)) return fail('METRICS_SOURCE_INVALID');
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

// ---- Isolated, non-production command-centre view model (XP23): pure projection, no collector, no UI, not wired to any resolver. ----------------------------

export const TARGETS = { genuineActiveInstalls: 4000, ratingOutOf5: 4.7, reviewCount: 145 } as const;
export type TargetStatus = 'MET' | 'NOT_MET' | 'UNKNOWN';
export interface CommandCentreView {
  readonly rows: readonly MarketplaceMetrics[];
  readonly rollup: MetricsRollup;
  /** Rating across marketplaces is the review-weighted mean; UNKNOWN unless every marketplace has a known rating and a known review count. */
  readonly ratingOutOf5: Known<number>;
  readonly targets: { readonly genuineActiveInstalls: TargetStatus; readonly ratingOutOf5: TargetStatus; readonly reviewCount: TargetStatus };
  readonly invalid: readonly { readonly index: number; readonly errors: readonly string[] }[];
}

const status = (k: Known<number>, target: number): TargetStatus => (k.state === 'UNKNOWN' ? 'UNKNOWN' : k.value >= target ? 'MET' : 'NOT_MET');

/** Invalid records are listed and EXCLUDED from rows, and any exclusion makes every total UNKNOWN (never a total over a silently dropped marketplace). */
export function buildCommandCentreView(input: readonly unknown[]): CommandCentreView {
  const rows: MarketplaceMetrics[] = [];
  const invalid: { index: number; errors: string[] }[] = [];
  input.forEach((m, index) => { const v = validateMarketplaceMetrics(m); if (v.ok) rows.push(v.value); else invalid.push({ index, errors: v.errors }); });
  const r = rollup(rows);
  const blocked = invalid.length > 0;
  const rollupSafe: MetricsRollup = blocked ? { genuineActiveInstalls: UNKNOWN, reviewCount: UNKNOWN, payingOrganisations: UNKNOWN, marketplaces: rows.length } : r;
  let rating: Known<number> = UNKNOWN;
  if (!blocked && rows.length > 0 && rows.every((x) => x.ratingOutOf5.state === 'KNOWN' && x.reviewCount.state === 'KNOWN')) {
    const tot = rows.reduce((a, x) => a + (x.reviewCount as { value: number }).value, 0);
    if (tot > 0) rating = known(rows.reduce((a, x) => a + (x.ratingOutOf5 as { value: number }).value * (x.reviewCount as { value: number }).value, 0) / tot);
  }
  return { rows, rollup: rollupSafe, ratingOutOf5: rating, invalid, targets: { genuineActiveInstalls: status(rollupSafe.genuineActiveInstalls, TARGETS.genuineActiveInstalls), ratingOutOf5: status(rating, TARGETS.ratingOutOf5), reviewCount: status(rollupSafe.reviewCount, TARGETS.reviewCount) } };
}

// ---- XP23 history (isolated, pure): append-only time series per marketplace. No storage, no collector. ----------------------------------------------------
const keyOf = (m: MarketplaceMetrics): string => `${m.platform}/${m.marketplace}`;

/** Append one validated observation. Rejects invalid records, exact-duplicate timestamps and out-of-order (older) observations for the same marketplace; never mutates the input. */
export function appendMetricsHistory(history: readonly MarketplaceMetrics[], record: unknown): Validation<readonly MarketplaceMetrics[]> {
  const v = validateMarketplaceMetrics(record);
  if (!v.ok) return { ok: false, errors: v.errors };
  const t = parseUtcIso(v.value.asOfUtc) as number;
  for (const h of history) {
    if (keyOf(h) !== keyOf(v.value)) continue;
    const ht = parseUtcIso(h.asOfUtc) as number;
    if (ht === t) return fail('METRICS_HISTORY_DUPLICATE');
    if (ht > t) return fail('METRICS_HISTORY_OUT_OF_ORDER');
  }
  return { ok: true, value: [...history, v.value] };
}

/** Latest observation per marketplace (input for buildCommandCentreView). */
export function latestPerMarketplace(history: readonly MarketplaceMetrics[]): readonly MarketplaceMetrics[] {
  const best = new Map<string, MarketplaceMetrics>();
  for (const h of history) {
    const cur = best.get(keyOf(h));
    if (!cur || (parseUtcIso(h.asOfUtc) as number) > (parseUtcIso(cur.asOfUtc) as number)) best.set(keyOf(h), h);
  }
  return [...best.values()];
}

export type Freshness = 'FRESH' | 'STALE' | 'UNKNOWN';
/** Pure freshness of one observation relative to an injected clock. Future-dated or unparsable observations are UNKNOWN, never FRESH. */
export function freshness(m: MarketplaceMetrics, nowUtc: string, maxAgeMs: number): Freshness {
  const now = parseUtcIso(nowUtc), obs = parseUtcIso(m.observedAtUtc);
  if (now === null || obs === null || obs > now || !(maxAgeMs > 0)) return 'UNKNOWN';
  return now - obs <= maxAgeMs ? 'FRESH' : 'STALE';
}
