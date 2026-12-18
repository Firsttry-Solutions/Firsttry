import { describe, it, expect } from 'vitest';
import { collectMarketplaceMetrics, createDurableMetricsStore, renderCommandCentre, type KvPort } from '../../../src/domain/platform/marketplaceCommandCentre';

const ctx = { observedAtUtc: '2026-12-17T08:00:00Z', contentRef: 'run-1', maxPages: 3 };
const row = (o: object = {}) => ({ platform: 'JIRA_CLOUD', marketplace: 'atlassian', asOfUtc: '2026-12-16T00:00:00Z', genuineActiveInstalls: 12, vendorOrTestInstalls: 3, reviewCount: 4, ratingOutOf5: 4.5, payingOrganisations: 1, ...o });
const kv = (): KvPort & { m: Map<string, unknown>; writes: number } => { const m = new Map<string, unknown>(); const o = { m, writes: 0, get: async (k: string) => m.get(k), set: async (k: string, v: unknown) => { o.writes++; m.set(k, JSON.parse(JSON.stringify(v))); }, delete: async (k: string) => { m.delete(k); } }; return o; };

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
    const a = createDurableMetricsStore(k, 'vendor');
    expect((await a.appendAll([rec(), rec({ marketplace: 'other' })])).ok).toBe(true);
    expect((await a.appendAll([rec({ asOfUtc: '2026-12-17T00:00:00Z' })])).ok).toBe(true);
    const b = createDurableMetricsStore(k, 'vendor');
    expect((await b.history()).length).toBe(3);
    expect((await b.latest()).length).toBe(2);
  });
  it('is atomic: a rejected record in a batch writes nothing; duplicates and older observations are refused', async () => {
    const k = kv();
    const s = createDurableMetricsStore(k, 'vendor');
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
    const k = kv(); k.m.set('ft:xp23:vendor:index', 'garbage');
    expect(await createDurableMetricsStore(k, 'vendor').history()).toEqual([]);
  });
});

describe('XP23 store: isolation, retention, deletion, recovery (actual behaviour)', () => {
  it('rejects an invalid or missing scope', () => { for (const bad of ['', 'ab', 'Vendor', 'a/b', 'x'.repeat(41), undefined as unknown as string]) expect(() => createDurableMetricsStore(kv(), bad)).toThrow('XP23_STORE_SCOPE_INVALID'); });
  it('isolates scopes sharing one kv: a test scope never appears in, or affects, the vendor scope; keys are prefixed ft:xp23:<scope>:', async () => {
    const k = kv(); const v = createDurableMetricsStore(k, 'vendor'); const t = createDurableMetricsStore(k, 'test');
    await v.appendAll([rec()]); await t.appendAll([rec({ marketplace: 'testsite' })]);
    expect((await v.history()).map((m) => m.marketplace)).toEqual(['atlassian']); expect((await t.history()).map((m) => m.marketplace)).toEqual(['testsite']);
    expect([...k.m.keys()].every((x) => x.startsWith('ft:xp23:vendor:') || x.startsWith('ft:xp23:test:'))).toBe(true);
    expect((await t.purge()).remaining).toBe(0); expect((await v.history()).length).toBe(1);
  });
  it('retention drops observations older than the window but always keeps the newest of each series', async () => {
    const k = kv(); const s = createDurableMetricsStore(k, 'vendor');
    await s.appendAll([rec({ asOfUtc: '2026-01-01T00:00:00Z' }), rec({ asOfUtc: '2026-06-01T00:00:00Z' }), rec({ asOfUtc: '2026-12-16T00:00:00Z' }), rec({ marketplace: 'old', asOfUtc: '2025-01-01T00:00:00Z' })]);
    const day = 86_400_000; expect(await s.retain('2026-12-17T00:00:00Z', 30 * day)).toBe(2);
    expect((await s.history()).map((m) => `${m.marketplace}@${m.asOfUtc.slice(0, 10)}`).sort()).toEqual(['atlassian@2026-12-16', 'old@2025-01-01']);
    expect(await s.retain('2026-12-17T00:00:00Z', 30 * day)).toBe(0);
    await expect(s.retain('not-a-date', 1)).rejects.toThrow('XP23_RETENTION_ARGS_INVALID'); await expect(s.retain('2026-12-17T00:00:00Z', -1)).rejects.toThrow();
  });
  it('purge deletes every series and the index and verifies by reading back', async () => {
    const k = kv(); const s = createDurableMetricsStore(k, 'vendor'); await s.appendAll([rec(), rec({ marketplace: 'o' })]);
    expect(await s.purge()).toEqual({ deleted: 2, remaining: 0 }); expect(k.m.size).toBe(0); expect(await s.history()).toEqual([]);
  });
  it('recovery: a lost index is rebuilt from candidate series (only existing, valid ids); export + restore round-trips into an empty scope', async () => {
    const k = kv(); const s = createDurableMetricsStore(k, 'vendor'); await s.appendAll([rec(), rec({ marketplace: 'other' })]);
    const exported = await s.history(); k.m.delete('ft:xp23:vendor:index'); expect(await s.history()).toEqual([]);
    expect(await s.rebuildIndex(['JIRA_CLOUD/atlassian', 'JIRA_CLOUD/other', 'JIRA_CLOUD/missing', '../bad'])).toBe(2); expect((await s.history()).length).toBe(2);
    const k2 = kv(); const s2 = createDurableMetricsStore(k2, 'vendor'); expect((await s2.appendAll(exported)).ok).toBe(true); expect(await s2.history()).toEqual(exported);
  });
  it('no shipped runtime module imports the XP23 store (it is vendor-side, never part of a customer installation)', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs'); const { join } = await import('node:path');
    const SRC = join(__dirname, '../../../src'); const hits: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { if (n === 'node_modules') continue; const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(n) && !p.includes('/domain/platform/marketplace') && /marketplace(CommandCentre|Ingest|Metrics|CollectorContract)/.test(readFileSync(p, 'utf8'))) hits.push(p); } };
    walk(SRC); expect(hits).toEqual([]);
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
