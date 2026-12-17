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

// ---- durable store over an injected key-value port (hosted vendor store). Append-only, one series per marketplace, atomic per call. -------------------------
// DATA CLASS: vendor-side business metrics (counts, ratings, marketplace names, provenance). No customer, tenant or personal data, so it is NOT installation data and the customer delete-all tool
// neither owns nor touches it. It must never be instantiated in a customer installation (a test pins that nothing shipped imports this module). It is isolated per vendor scope (e.g. `vendor`,
// `test`, so test sites are never mixed into or counted with real figures). Retention, deletion and recovery are implemented below and exercised by tests; they are not just registry text.
export interface KvPort { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; delete(key: string): Promise<void> }
export const XP23_KEY_PREFIX = 'ft:xp23:' as const;
const SCOPE_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;
const parseTime = (v: string): number => Date.parse(v);

export interface DurableMetricsStore {
  appendAll(records: readonly unknown[]): Promise<Validation<number>>; history(): Promise<readonly MarketplaceMetrics[]>; latest(): Promise<readonly MarketplaceMetrics[]>;
  /** RETENTION: drop observations whose `asOfUtc` is older than `maxAgeMs` before `nowUtc`; the latest observation of every series is always kept. Returns the number removed. */
  retain(nowUtc: string, maxAgeMs: number): Promise<number>;
  /** DELETION: remove every series and the index of this scope; returns what was deleted and what a verification read still finds (must be 0). */
  purge(): Promise<{ readonly deleted: number; readonly remaining: number }>;
  /** RECOVERY: rebuild a lost/stale index from candidate series ids (`platform/marketplace`); only series that actually exist are indexed. History export = `history()`, restore = `appendAll()` on an empty scope. */
  rebuildIndex(candidates: readonly string[]): Promise<number>;
}

export function createDurableMetricsStore(kv: KvPort, scope: string): DurableMetricsStore {
  if (typeof scope !== 'string' || !SCOPE_RE.test(scope)) throw new Error('XP23_STORE_SCOPE_INVALID');
  const INDEX = `${XP23_KEY_PREFIX}${scope}:index`;
  const keyFor = (id: string): string => `${XP23_KEY_PREFIX}${scope}:series:${id}`;
  const idOf = (m: MarketplaceMetrics): string => `${m.platform}/${m.marketplace}`;
  const readIndex = async (): Promise<string[]> => { const v = await kv.get(INDEX); return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.startsWith(`${XP23_KEY_PREFIX}${scope}:series:`)) ? (v as string[]) : []; };
  const readSeries = async (key: string): Promise<readonly MarketplaceMetrics[]> => { const v = await kv.get(key); return Array.isArray(v) ? (v as MarketplaceMetrics[]) : []; };
  const history = async (): Promise<readonly MarketplaceMetrics[]> => { const out: MarketplaceMetrics[] = []; for (const k of await readIndex()) out.push(...(await readSeries(k))); return out; };
  return {
    history,
    latest: async () => latestPerMarketplace(await history()),
    async appendAll(records) {
      // Validate everything against an in-memory copy first; write only if every record is accepted (no partial batches). Series are written before the index so a crash leaves data recoverable via rebuildIndex.
      const keys = await readIndex();
      const staged = new Map<string, readonly MarketplaceMetrics[]>();
      for (const rec of records) {
        const probe = appendMetricsHistory([], rec);
        if (!probe.ok) return { ok: false, errors: probe.errors };
        const k = keyFor(idOf(probe.value[0]));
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
    async retain(nowUtc, maxAgeMs) {
      const now = parseTime(nowUtc);
      if (!Number.isFinite(now) || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) throw new Error('XP23_RETENTION_ARGS_INVALID');
      let removed = 0;
      for (const k of await readIndex()) {
        const series = await readSeries(k);
        if (series.length === 0) continue;
        const newest = series.reduce((a, b) => (parseTime(b.asOfUtc) > parseTime(a.asOfUtc) ? b : a));
        const kept = series.filter((m) => m === newest || now - parseTime(m.asOfUtc) <= maxAgeMs);
        if (kept.length !== series.length) { await kv.set(k, kept); removed += series.length - kept.length; }
      }
      return removed;
    },
    async purge() {
      const keys = await readIndex(); let deleted = 0;
      for (const k of keys) { await kv.delete(k); deleted++; }
      await kv.delete(INDEX);
      let remaining = (await kv.get(INDEX)) === undefined ? 0 : 1;
      for (const k of keys) if ((await kv.get(k)) !== undefined) remaining++;
      return { deleted, remaining };
    },
    async rebuildIndex(candidates) {
      const found: string[] = [];
      for (const id of candidates) { if (typeof id !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(id)) continue; const v = await kv.get(keyFor(id)); if (Array.isArray(v) && v.length > 0) found.push(keyFor(id)); }
      await kv.set(INDEX, [...new Set(found)]);
      return found.length;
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

// ---- static report (Option C owner-run pipeline): the same rendered view as escaped, script-free, style-free HTML. Pure; the caller supplies the clock. --------
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export function renderStaticReportHtml(view: RenderedCommandCentre, generatedAtUtc: string): string {
  const head = ['platform', 'marketplace', 'as of (UTC)', 'freshness', 'source', 'genuine active installs', 'reviews', 'rating', 'paying orgs'];
  const rows = view.rows.map((r) => [r.platform, r.marketplace, r.asOfUtc, r.freshness, r.source, r.genuineActiveInstalls, r.reviewCount, r.rating, r.payingOrganisations]);
  const tr = (cells: readonly string[], tag: 'th' | 'td'): string => `<tr>${cells.map((c) => `<${tag}>${esc(c)}</${tag}>`).join('')}</tr>`;
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><title>FirstTry marketplace command centre</title></head><body>',
    '<h1>FirstTry marketplace command centre</h1>', `<p>Generated ${esc(generatedAtUtc)}. Unknown figures are shown as UNKNOWN, never zero. Vendor and test installs are not counted as genuine.</p>`,
    `<p>${esc(view.totals)}</p>`, `<p>Targets: ${esc(view.targets)}</p>`,
    `<table border="1">${tr(head, 'th')}${rows.map((r) => tr(r, 'td')).join('')}</table>`,
    view.warnings.length ? `<h2>Warnings</h2><ul>${view.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '', '</body></html>',
  ].join('\n');
}
