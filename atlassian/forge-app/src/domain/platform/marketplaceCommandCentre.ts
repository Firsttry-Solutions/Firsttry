/**
 * XP23 (local slice): collector, durable store and command-centre rendering over the existing neutral schema, collector contract and ingest. Pure + injected ports only:
 * no network, no clock, no credential, no Forge SDK import. The hosted deployment (approved Option B) injects its own fetchPage / KvPort; nothing here assumes a host.
 */
import { type Validation } from '../enterprise/canonical';
import { collectOffsetPages, type CollectorErrorKind, type FetchPage } from './marketplaceCollectorContract';
import { ingestRows } from './marketplaceIngest';
import { appendMetricsHistory, buildCommandCentreView, freshness, latestPerMarketplace, type Freshness, type Known, type MarketplaceMetrics } from './marketplaceMetrics';

// ---- collector: pages of export-shaped rows -> validated observations. A failed or partial collection is an explicit error, never zero data. ----------------
export type CollectResult = { readonly ok: true; readonly records: readonly MarketplaceMetrics[]; readonly pages: number } | { readonly ok: false; readonly kind: CollectorErrorKind | 'VALIDATION'; readonly errors?: readonly string[] };

export async function collectMarketplaceMetrics(fetchPage: FetchPage<unknown>, ctx: { readonly observedAtUtc: string; readonly contentRef: string; readonly maxPages: number }): Promise<CollectResult> {
  const r = await collectOffsetPages(fetchPage, { maxPages: ctx.maxPages });
  if ('kind' in r) return { ok: false, kind: r.kind };
  const v = ingestRows(r.items, { observedAtUtc: ctx.observedAtUtc, contentRef: ctx.contentRef, sourceKind: 'MARKETPLACE_API' });
  return v.ok ? { ok: true, records: v.value, pages: r.pages } : { ok: false, kind: 'VALIDATION', errors: v.errors };
}

// ---- durable store over an injected key-value port (Forge storage, or the hosted store). Append-only, one series per marketplace, atomic per call. ----------
export interface KvPort { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
const INDEX = 'ft:xp23:index';
const seriesKey = (m: MarketplaceMetrics): string => `ft:xp23:series:${m.platform}/${m.marketplace}`;

export interface DurableMetricsStore { appendAll(records: readonly unknown[]): Promise<Validation<number>>; history(): Promise<readonly MarketplaceMetrics[]>; latest(): Promise<readonly MarketplaceMetrics[]> }

export function createDurableMetricsStore(kv: KvPort): DurableMetricsStore {
  const readIndex = async (): Promise<string[]> => { const v = await kv.get(INDEX); return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : []; };
  const readSeries = async (key: string): Promise<readonly MarketplaceMetrics[]> => { const v = await kv.get(key); return Array.isArray(v) ? (v as MarketplaceMetrics[]) : []; };
  const history = async (): Promise<readonly MarketplaceMetrics[]> => { const out: MarketplaceMetrics[] = []; for (const k of await readIndex()) out.push(...(await readSeries(k))); return out; };
  return {
    history,
    latest: async () => latestPerMarketplace(await history()),
    async appendAll(records) {
      // Validate everything against an in-memory copy first; write only if every record is accepted (no partial batches).
      const keys = await readIndex();
      const staged = new Map<string, readonly MarketplaceMetrics[]>();
      for (const rec of records) {
        const probe = appendMetricsHistory([], rec);
        if (!probe.ok) return { ok: false, errors: probe.errors };
        const k = seriesKey(probe.value[0]);
        const cur = staged.get(k) ?? (await readSeries(k));
        const next = appendMetricsHistory(cur, rec);
        if (!next.ok) return { ok: false, errors: next.errors };
        staged.set(k, next.value);
      }
      for (const [k, v] of staged) await kv.set(k, v);
      const merged = [...new Set([...keys, ...staged.keys()])];
      if (merged.length !== keys.length) await kv.set(INDEX, merged);
      return { ok: true, value: records.length };
    },
  };
}

// ---- command-centre rendering: plain text (no markup, so nothing to inject); freshness per row; UNKNOWN stays UNKNOWN. -------------------------------------
const show = (k: Known<number>, digits = 0): string => (k.state === 'UNKNOWN' ? 'UNKNOWN' : k.value.toFixed(digits));
export interface CommandCentreRow { readonly platform: string; readonly marketplace: string; readonly asOfUtc: string; readonly freshness: Freshness; readonly source: string; readonly genuineActiveInstalls: string; readonly reviewCount: string; readonly rating: string; readonly payingOrganisations: string }
export interface RenderedCommandCentre { readonly rows: readonly CommandCentreRow[]; readonly totals: string; readonly targets: string; readonly warnings: readonly string[] }

export function renderCommandCentre(latest: readonly unknown[], nowUtc: string, maxAgeMs: number): RenderedCommandCentre {
  const view = buildCommandCentreView(latest);
  const rows = view.rows.map((m) => ({
    platform: m.platform, marketplace: m.marketplace, asOfUtc: m.asOfUtc, freshness: freshness(m, nowUtc, maxAgeMs), source: `${m.source.kind}:${m.source.reference}`,
    genuineActiveInstalls: show(m.genuineActiveInstalls), reviewCount: show(m.reviewCount), rating: show(m.ratingOutOf5, 2), payingOrganisations: show(m.payingOrganisations),
  }));
  const warnings = [
    ...view.invalid.map((i) => `record ${i.index} excluded (${i.errors.join(',')}); all totals UNKNOWN`),
    ...rows.filter((r) => r.freshness !== 'FRESH').map((r) => `${r.platform}/${r.marketplace} is ${r.freshness}`),
  ];
  return {
    rows,
    totals: `genuine installs ${show(view.rollup.genuineActiveInstalls)} | reviews ${show(view.rollup.reviewCount)} | rating ${show(view.ratingOutOf5, 2)} | paying orgs ${show(view.rollup.payingOrganisations)} | marketplaces ${view.rollup.marketplaces}`,
    targets: `installs ${view.targets.genuineActiveInstalls} | rating ${view.targets.ratingOutOf5} | reviews ${view.targets.reviewCount}`,
    warnings,
  };
}
