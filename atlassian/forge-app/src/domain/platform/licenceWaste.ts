/**
 * WS6 (XP20/XP22) platform-neutral licence-waste calculator. FIXTURE CONTRACT ONLY: no platform support is claimed.
 *
 * Reuses the owner-priced model of the existing licence review (`parseLicenceRequest`, `formatMinor`, `MAX_COUNT`, `POTENTIAL_LABEL`, `PRICE_NOT_ENTERED`): a price exists ONLY when the
 * administrator supplies one per product; nothing is stored or invented, no default price table exists, and a result is POTENTIAL and UNVERIFIED arithmetic, never a saving or a quote.
 *
 * Waste classes (counts, never people): UNASSIGNED units (enabled minus consumed, when both are known) and INACTIVE holders (a licence holder with no activity inside the threshold).
 * Honest edges: a blank activity date means "no activity inside the report window", which proves inactivity only if the window is at least as long as the threshold (otherwise UNKNOWN);
 * a holder whose products are not known is counted `unattributedHolders` and never assigned to a product; consumed above enabled is reported as over-consumption, never as negative waste.
 */
import { parseUtcIso } from '../enterprise/canonical';
import { MAX_COUNT, POTENTIAL_LABEL, PRICE_NOT_ENTERED, formatMinor, parseLicenceRequest, type Period } from '../enterprise/finance/licenceReview';
import type { PlatformActorRef } from './contracts';

export interface LicenceProduct { readonly id: string; readonly label: string | null; readonly enabledUnits: number | null; readonly consumedUnits: number | null }
export interface LicenceHolder {
  readonly principal: PlatformActorRef;
  /** Products held; null = not known (never guessed). */
  readonly productIds: readonly string[] | null;
  /** Latest activity as UTC ISO; null = no activity inside the report window (only meaningful when `activityKnown`). */
  readonly lastActivityUtc: string | null;
  /** false = the activity source has no row for this holder: inactivity is UNKNOWN, never assumed. */
  readonly activityKnown: boolean;
}
export interface PriceEntry { readonly amount: string; readonly currency: string; readonly period: Period }
export interface WasteInput {
  readonly products: readonly LicenceProduct[];
  readonly holders: readonly LicenceHolder[];
  /** Days covered by the activity source (for example 7/30/90/180 for a usage report). */
  readonly activityWindowDays: number;
  readonly inactiveThresholdDays: number;
  readonly asOfUtc: string;
  /** Owner-entered price per product id. Absent = no price = no cost figure. */
  readonly prices?: Readonly<Record<string, PriceEntry>>;
}
export const MAX_PRODUCTS = 500;
export const MAX_HOLDERS = 1_000_000;

export interface ProductWaste {
  readonly id: string; readonly label: string | null;
  readonly enabledUnits: number | null; readonly consumedUnits: number | null;
  readonly unassignedUnits: number | null; readonly overConsumedUnits: number | null;
  /** Holders proven inactive on this product. A LOWER_BOUND means some holders could not be judged or attributed and may add to it. */
  readonly inactiveHolders: number; readonly inactiveBasis: 'EXACT' | 'LOWER_BOUND';
  readonly cost: null | { readonly currency: string; readonly period: Period; readonly unassignedMinor: string | null; readonly inactiveMinor: string; readonly label: typeof POTENTIAL_LABEL };
}
export interface WasteResult {
  readonly ok: true;
  readonly products: readonly ProductWaste[];
  readonly holdersRead: number; readonly unattributedHolders: number; readonly holdersInactiveUnknown: number;
  /** Per currency+period totals of POTENTIAL cost (decimal strings); only products with an owner-entered price contribute. */
  readonly totals: Readonly<Record<string, { readonly unassignedMinor: string; readonly inactiveMinor: string; readonly label: typeof POTENTIAL_LABEL }>>;
  readonly priceNote: string | null;
  readonly unknown: readonly { readonly datum: string; readonly reason: string }[];
}
export type WasteOutcome = WasteResult | { readonly ok: false; readonly reasons: readonly string[] };

export const WASTE_DISCLAIMER = 'This is arithmetic on the prices you entered and counts read from the supplied data. It is not a saving, not a quote and not a billing figure. Discounts, bundles, contract terms, and whether any unit can actually be released are not known.';

const cnt = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_COUNT ? v : null);

export function computeLicenceWaste(i: WasteInput): WasteOutcome {
  const bad: string[] = [];
  const asOf = parseUtcIso(i.asOfUtc);
  if (asOf === null) bad.push('AS_OF_INVALID');
  if (!Number.isSafeInteger(i.activityWindowDays) || i.activityWindowDays < 1 || i.activityWindowDays > 3650) bad.push('WINDOW_INVALID');
  if (!Number.isSafeInteger(i.inactiveThresholdDays) || i.inactiveThresholdDays < 1 || i.inactiveThresholdDays > 3650) bad.push('THRESHOLD_INVALID');
  if (!Array.isArray(i.products) || i.products.length > MAX_PRODUCTS) bad.push('PRODUCTS_INVALID');
  if (!Array.isArray(i.holders) || i.holders.length > MAX_HOLDERS) bad.push('HOLDERS_INVALID');
  const prices = new Map<string, { minor: bigint; currency: string; period: Period }>();
  if (i.prices !== undefined) {
    if (!i.prices || typeof i.prices !== 'object' || Array.isArray(i.prices)) bad.push('PRICES_INVALID');
    else for (const k of Object.keys(i.prices)) {
      const p = parseLicenceRequest({ price: i.prices[k] as unknown as Record<string, unknown> });
      if (!p.ok || !p.value.price) { bad.push('PRICE_INVALID'); continue; }
      prices.set(k, { minor: BigInt(p.value.price.amountMinor), currency: p.value.price.currency, period: p.value.price.period });
    }
  }
  if (bad.length) return { ok: false, reasons: [...new Set(bad)] };

  const known = new Set(i.products.map((p) => p.id));
  const windowProvesThreshold = i.activityWindowDays >= i.inactiveThresholdDays;
  const cutoff = (asOf as number) - i.inactiveThresholdDays * 86_400_000;
  const inactiveBy = new Map<string, number>(); const undecidedBy = new Map<string, number>(); let unattributed = 0; let unattributedMaybeInactive = 0; let unknownInactive = 0;
  for (const h of i.holders) {
    let inactive: boolean | null;
    if (!h.activityKnown) inactive = null;
    else if (h.lastActivityUtc === null) inactive = windowProvesThreshold ? true : null;
    else { const t = parseUtcIso(h.lastActivityUtc); inactive = t === null ? null : t <= cutoff; }
    if (inactive === null) unknownInactive++;
    if (!h.productIds) { unattributed++; if (inactive !== false) unattributedMaybeInactive++; continue; }
    if (inactive === false) continue;
    for (const pid of new Set(h.productIds)) if (known.has(pid)) { const m = inactive ? inactiveBy : undecidedBy; m.set(pid, (m.get(pid) ?? 0) + 1); }
  }

  const totals: Record<string, { unassignedMinor: bigint; inactiveMinor: bigint }> = {};
  const rows: ProductWaste[] = i.products.map((p) => {
    const en = cnt(p.enabledUnits), co = cnt(p.consumedUnits);
    const unassigned = en !== null && co !== null ? Math.max(0, en - co) : null;
    const over = en !== null && co !== null && co > en ? co - en : null;
    const inactive = inactiveBy.get(p.id) ?? 0; const exact = unattributedMaybeInactive === 0 && (undecidedBy.get(p.id) ?? 0) === 0;
    const pr = prices.get(p.id);
    let cost: ProductWaste['cost'] = null;
    if (pr) {
      const u = unassigned === null ? null : BigInt(unassigned) * pr.minor, a = BigInt(inactive) * pr.minor;
      cost = { currency: pr.currency, period: pr.period, unassignedMinor: u === null ? null : formatMinor(u), inactiveMinor: formatMinor(a), label: POTENTIAL_LABEL };
      const key = `${pr.currency}/${pr.period}`; const t = (totals[key] ??= { unassignedMinor: 0n, inactiveMinor: 0n });
      if (u !== null) t.unassignedMinor += u; t.inactiveMinor += a;
    }
    return { id: p.id, label: typeof p.label === 'string' && p.label.length <= 100 ? p.label : null, enabledUnits: en, consumedUnits: co, unassignedUnits: unassigned, overConsumedUnits: over, inactiveHolders: inactive, inactiveBasis: exact ? 'EXACT' : 'LOWER_BOUND', cost };
  });
  const unknown: { datum: string; reason: string }[] = [];
  if (unattributed > 0) unknown.push({ datum: 'holders', reason: `PRODUCTS_NOT_KNOWN_FOR_${unattributed}_HOLDERS` });
  if (unknownInactive > 0) unknown.push({ datum: 'inactivity', reason: windowProvesThreshold ? `ACTIVITY_UNKNOWN_OR_INVALID_FOR_${unknownInactive}_HOLDERS` : 'WINDOW_SHORTER_THAN_THRESHOLD' });
  for (const k of prices.keys()) if (!known.has(k)) unknown.push({ datum: 'price', reason: 'PRICE_FOR_UNKNOWN_PRODUCT_IGNORED' });
  const out: Record<string, { unassignedMinor: string; inactiveMinor: string; label: typeof POTENTIAL_LABEL }> = {};
  for (const [k, v] of Object.entries(totals)) out[k] = { unassignedMinor: formatMinor(v.unassignedMinor), inactiveMinor: formatMinor(v.inactiveMinor), label: POTENTIAL_LABEL };
  return { ok: true, products: rows, holdersRead: i.holders.length, unattributedHolders: unattributed, holdersInactiveUnknown: unknownInactive, totals: out, priceNote: prices.size === 0 ? PRICE_NOT_ENTERED : null, unknown };
}
