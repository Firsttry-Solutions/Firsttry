/**
 * XP23 (local slice): owner-authorised marketplace export ingest + store port. Pure: no I/O, no clock, no egress, no credential.
 * Reusable as-is by the approved hosted architecture (Option B): the hosted collector produces the same export document and the hosted store implements MetricsStore.
 * Honesty (R68): a missing metric is UNKNOWN, never zero; vendor/test installs are never merged into genuine; source is always MARKETPLACE_EXPORT with the caller-supplied content reference.
 */
import { fail, parseUtcIso, type Validation } from '../enterprise/canonical';
import { appendMetricsHistory, latestPerMarketplace, known, UNKNOWN, validateMarketplaceMetrics, type Known, type MarketplaceMetrics, type MetricsSource } from './marketplaceMetrics';

export const EXPORT_SCHEMA = 'firsttry-marketplace-export/1';
export const MAX_EXPORT_BYTES = 256 * 1024;
export const MAX_EXPORT_RECORDS = 50;
const ROW_KEYS = ['platform', 'marketplace', 'asOfUtc', 'genuineActiveInstalls', 'vendorOrTestInstalls', 'reviewCount', 'ratingOutOf5', 'payingOrganisations'];
const METRIC_KEYS = ['genuineActiveInstalls', 'vendorOrTestInstalls', 'reviewCount', 'ratingOutOf5', 'payingOrganisations'] as const;

const toKnown = (v: unknown): Known<number> | null => (v === undefined || v === null ? UNKNOWN : typeof v === 'number' && Number.isFinite(v) ? known(v) : null);

/** Parse one export document. observedAtUtc and contentRef are supplied by the caller (clock and hash stay outside the pure layer). All-or-nothing: any bad row rejects the document. */
export function ingestMarketplaceExport(text: string, ctx: { readonly observedAtUtc: string; readonly contentRef: string; readonly sourceKind?: MetricsSource['kind'] }): Validation<readonly MarketplaceMetrics[]> {
  if (typeof text !== 'string' || text.length > MAX_EXPORT_BYTES) return fail('EXPORT_TOO_LARGE');
  if (parseUtcIso(ctx.observedAtUtc) === null) return fail('EXPORT_OBSERVEDAT_INVALID');
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return fail('EXPORT_NOT_JSON'); }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return fail('EXPORT_NOT_OBJECT');
  const d = doc as Record<string, unknown>;
  if (Object.keys(d).sort().join() !== ['records', 'schema'].join() || d.schema !== EXPORT_SCHEMA || !Array.isArray(d.records)) return fail('EXPORT_SCHEMA_INVALID');
  return ingestRows(d.records, ctx);
}

/** Row mapping shared by the file ingest and the live collector. All-or-nothing. */
export function ingestRows(rows: readonly unknown[], ctx: { readonly observedAtUtc: string; readonly contentRef: string; readonly sourceKind?: MetricsSource['kind'] }): Validation<readonly MarketplaceMetrics[]> {
  if (parseUtcIso(ctx.observedAtUtc) === null) return fail('EXPORT_OBSERVEDAT_INVALID');
  if (rows.length === 0 || rows.length > MAX_EXPORT_RECORDS) return fail('EXPORT_RECORD_COUNT_INVALID');
  const out: MarketplaceMetrics[] = [];
  for (const raw of rows) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('EXPORT_ROW_NOT_OBJECT');
    const r = raw as Record<string, unknown>;
    if (Object.keys(r).some((k) => !ROW_KEYS.includes(k))) return fail('EXPORT_ROW_UNKNOWN_FIELD');
    const m: Record<string, unknown> = { platform: r.platform, marketplace: r.marketplace, asOfUtc: r.asOfUtc, observedAtUtc: ctx.observedAtUtc, source: { kind: ctx.sourceKind ?? 'MARKETPLACE_EXPORT', reference: ctx.contentRef } };
    for (const k of METRIC_KEYS) { const kv = toKnown(r[k]); if (kv === null) return fail('EXPORT_METRIC_NOT_NUMBER'); m[k] = kv; }
    const v = validateMarketplaceMetrics(m);
    if (!v.ok) return { ok: false, errors: v.errors };
    out.push(v.value);
  }
  return { ok: true, value: out };
}

/** Storage port: the in-memory implementation below and the hosted store (Option B) satisfy the same contract. Append-only; no update or delete. */
export interface MetricsStore { append(record: unknown): Validation<null>; history(): readonly MarketplaceMetrics[]; latest(): readonly MarketplaceMetrics[] }

export function createInMemoryMetricsStore(): MetricsStore {
  let h: readonly MarketplaceMetrics[] = [];
  return {
    append(record) { const r = appendMetricsHistory(h, record); if (!r.ok) return { ok: false, errors: r.errors }; h = r.value; return { ok: true, value: null }; },
    history: () => h,
    latest: () => latestPerMarketplace(h),
  };
}

/** Ingest then append atomically: if any record is rejected by the store, the store is left unchanged. */
export function ingestIntoStore(store: MetricsStore, text: string, ctx: { readonly observedAtUtc: string; readonly contentRef: string }): Validation<number> {
  const r = ingestMarketplaceExport(text, ctx);
  if (!r.ok) return { ok: false, errors: r.errors };
  const probe = createInMemoryMetricsStore();
  for (const h of store.history()) probe.append(h);
  for (const rec of r.value) { const a = probe.append(rec); if (!a.ok) return { ok: false, errors: a.errors }; }
  for (const rec of r.value) store.append(rec);
  return { ok: true, value: r.value.length };
}
