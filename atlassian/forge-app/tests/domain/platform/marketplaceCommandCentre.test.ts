import { describe, it, expect } from 'vitest';
import { collectMarketplaceMetrics, createDurableMetricsStore, renderCommandCentre, type KvPort } from '../../../src/domain/platform/marketplaceCommandCentre';

const ctx = { observedAtUtc: '2026-12-17T08:00:00Z', contentRef: 'run-1', maxPages: 3 };
const row = (o: object = {}) => ({ platform: 'JIRA_CLOUD', marketplace: 'atlassian', asOfUtc: '2026-12-16T00:00:00Z', genuineActiveInstalls: 12, vendorOrTestInstalls: 3, reviewCount: 4, ratingOutOf5: 4.5, payingOrganisations: 1, ...o });
const kv = (): KvPort & { m: Map<string, unknown>; writes: number } => { const m = new Map<string, unknown>(); const o = { m, writes: 0, get: async (k: string) => m.get(k), set: async (k: string, v: unknown) => { o.writes++; m.set(k, JSON.parse(JSON.stringify(v))); } }; return o; };

const rec = (o: object = {}) => ({ ...row(), observedAtUtc: '2026-12-17T07:00:00Z', source: { kind: 'MARKETPLACE_API', reference: 'run-1' }, genuineActiveInstalls: { state: 'KNOWN', value: 12 }, vendorOrTestInstalls: { state: 'KNOWN', value: 3 }, reviewCount: { state: 'KNOWN', value: 4 }, ratingOutOf5: { state: 'KNOWN', value: 4.5 }, payingOrganisations: { state: 'UNKNOWN' }, ...o });

describe('XP23 collector', () => {
  it('collects pages into attributed API observations', async () => {
    const r = await collectMarketplaceMetrics(async () => ({ status: 200, items: [row()], hasMore: false }), ctx);
    expect(r.ok && r.records[0].source).toEqual({ kind: 'MARKETPLACE_API', reference: 'run-1' });
  });
  it('failure is an explicit error kind, never empty or zero data', async () => {
    for (const [status, kind] of [[401, 'AUTH'], [403, 'FORBIDDEN'], [429, 'RATE_LIMIT'], [503, 'NETWORK']] as const) {
      const r = await collectMarketplaceMetrics(async () => ({ status }), ctx);
      expect(r).toEqual(expect.objectContaining({ ok: false, kind }));
    }
    expect(await collectMarketplaceMetrics(async () => { throw new Error('boom'); }, ctx)).toEqual(expect.objectContaining({ ok: false, kind: 'NETWORK' }));
    expect(await collectMarketplaceMetrics(async () => ({ status: 200, items: [row({ ratingOutOf5: 9 })], hasMore: false }), ctx)).toEqual(expect.objectContaining({ ok: false, kind: 'VALIDATION' }));
    expect(await collectMarketplaceMetrics(async () => ({ status: 200, items: [], hasMore: false }), ctx)).toEqual(expect.objectContaining({ ok: false, kind: 'VALIDATION' }));
  });
});

describe('XP23 durable store', () => {
  it('persists append-only series and survives a new store instance on the same kv', async () => {
    const k = kv();
    const a = createDurableMetricsStore(k);
    expect((await a.appendAll([rec(), rec({ marketplace: 'other' })])).ok).toBe(true);
    expect((await a.appendAll([rec({ asOfUtc: '2026-12-17T00:00:00Z' })])).ok).toBe(true);
    const b = createDurableMetricsStore(k);
    expect((await b.history()).length).toBe(3);
    expect((await b.latest()).length).toBe(2);
  });
  it('is atomic: a rejected record in a batch writes nothing; duplicates and older observations are refused', async () => {
    const k = kv();
    const s = createDurableMetricsStore(k);
    await s.appendAll([rec()]);
    const before = k.writes;
    const r = await s.appendAll([{ nope: 1 }]);
    expect(r.ok).toBe(false);
    expect(k.writes).toBe(before);
    expect((await s.history()).length).toBe(1);
    const w = k.writes;
    expect((await s.appendAll([rec(), rec({ asOfUtc: '2026-12-17T00:00:00Z' })])).ok).toBe(false);
    expect((await s.appendAll([rec({ asOfUtc: '2026-12-10T00:00:00Z' })])).ok).toBe(false);
    expect(k.writes).toBe(w);
  });
  it('ignores corrupt stored values instead of throwing or inventing data', async () => {
    const k = kv(); k.m.set('ft:xp23:index', 'garbage');
    expect(await createDurableMetricsStore(k).history()).toEqual([]);
  });
});

describe('XP23 command-centre rendering', () => {
  it('shows UNKNOWN as UNKNOWN, freshness per row, and target status', () => {
    const r = renderCommandCentre([rec()], '2026-12-17T08:00:00Z', 24 * 3600e3);
    expect(r.rows[0]).toEqual(expect.objectContaining({ freshness: 'FRESH', payingOrganisations: 'UNKNOWN', rating: '4.50', genuineActiveInstalls: '12' }));
    expect(r.totals).toContain('paying orgs UNKNOWN');
    expect(r.targets).toContain('installs NOT_MET');
    expect(r.warnings).toEqual([]);
  });
  it('stale rows warn; an invalid record is excluded and every total becomes UNKNOWN', () => {
    const r = renderCommandCentre([rec(), { bad: 1 }], '2026-12-20T08:00:00Z', 3600e3);
    expect(r.warnings.some((w) => w.includes('STALE'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('all totals UNKNOWN'))).toBe(true);
    expect(r.totals).toContain('genuine installs UNKNOWN');
  });
});
