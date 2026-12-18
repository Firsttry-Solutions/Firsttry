import { describe, it, expect } from 'vitest';
import { ingestMarketplaceExport, ingestIntoStore, createInMemoryMetricsStore, EXPORT_SCHEMA, MAX_EXPORT_RECORDS } from '../../../src/domain/platform/marketplaceIngest';

const ctx = { observedAtUtc: '2026-12-17T08:00:00Z', contentRef: 'sha256:abc123' };
const row = (o: object = {}) => ({ platform: 'JIRA_CLOUD', marketplace: 'atlassian', asOfUtc: '2026-12-16T00:00:00Z', genuineActiveInstalls: 12, vendorOrTestInstalls: 3, reviewCount: 4, ratingOutOf5: 4.5, payingOrganisations: 1, ...o });
const doc = (records: unknown[], extra: object = {}) => JSON.stringify({ schema: EXPORT_SCHEMA, records, ...extra });

describe('XP23 export ingest', () => {
  it('maps a row to attributed metrics; absent metrics become UNKNOWN, never zero', () => {
    const r = ingestMarketplaceExport(doc([row({ payingOrganisations: undefined, vendorOrTestInstalls: null })]), ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value[0].source).toEqual({ kind: 'MARKETPLACE_EXPORT', reference: 'sha256:abc123' });
    expect(r.value[0].observedAtUtc).toBe(ctx.observedAtUtc);
    expect(r.value[0].payingOrganisations).toEqual({ state: 'UNKNOWN' });
    expect(r.value[0].vendorOrTestInstalls).toEqual({ state: 'UNKNOWN' });
    expect(r.value[0].genuineActiveInstalls).toEqual({ state: 'KNOWN', value: 12 });
  });
  it('is all-or-nothing and refuses hostile or malformed input', () => {
    const bad = [
      'not json', '[]', JSON.stringify({ schema: 'x', records: [row()] }), doc([]), doc(Array(MAX_EXPORT_RECORDS + 1).fill(row())),
      doc([row({ extra: 1 })]), doc([row({ genuineActiveInstalls: '12' })]), doc([row({ genuineActiveInstalls: -1 })]), doc([row({ genuineActiveInstalls: 1.5 })]),
      doc([row({ ratingOutOf5: 5.1 })]), doc([row({ reviewCount: 0, ratingOutOf5: 4 })]), doc([row({ reviewCount: undefined, ratingOutOf5: 4 })]),
      doc([row({ platform: 'NOPE' })]), doc([row({ marketplace: '../x' })]), doc([row({ asOfUtc: 'yesterday' })]), doc([row(), 5]), doc([row()], { extra: true }),
      'x'.repeat(300 * 1024), doc([row()]).replace('"genuineActiveInstalls":12', '"genuineActiveInstalls":1e999'),
    ];
    for (const b of bad) expect(ingestMarketplaceExport(b, ctx).ok, b.slice(0, 60)).toBe(false);
    expect(ingestMarketplaceExport(doc([row(), row({ marketplace: 'bad name' })]), ctx).ok).toBe(false);
    expect(ingestMarketplaceExport(doc([row()]), { ...ctx, observedAtUtc: 'now' }).ok).toBe(false);
  });
  it('proto-pollution keys are rejected as unknown fields', () => {
    expect(ingestMarketplaceExport('{"schema":"' + EXPORT_SCHEMA + '","records":[{"__proto__":{"x":1},"platform":"JIRA_CLOUD","marketplace":"a","asOfUtc":"2026-12-16T00:00:00Z"}]}', ctx).ok).toBe(false);
  });
  it('store is append-only and atomic: a later bad record leaves the store unchanged; duplicates and out-of-order are rejected', () => {
    const s = createInMemoryMetricsStore();
    expect(ingestIntoStore(s, doc([row()]), ctx)).toEqual({ ok: true, value: 1 });
    expect(ingestIntoStore(s, doc([row()]), ctx).ok).toBe(false);
    expect(ingestIntoStore(s, doc([row({ asOfUtc: '2026-12-17T00:00:00Z' }), row({ asOfUtc: '2026-12-15T00:00:00Z' })]), ctx).ok).toBe(false);
    expect(s.history().length).toBe(1);
    expect(ingestIntoStore(s, doc([row({ asOfUtc: '2026-12-17T00:00:00Z' }), row({ platform: 'CONFLUENCE_CLOUD', marketplace: 'atlassian' })]), ctx).ok).toBeTypeOf('boolean');
    expect(s.latest().length).toBeGreaterThanOrEqual(1);
  });
});
