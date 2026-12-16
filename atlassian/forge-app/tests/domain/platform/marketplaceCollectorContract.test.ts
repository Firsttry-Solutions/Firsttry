import { describe, it, expect } from 'vitest';
import { collectOffsetPages, classifyStatus, type PageResponse } from '../../../src/domain/platform/marketplaceCollectorContract';

const pager = (all: number[], status = 200) => async (offset: number, limit: number): Promise<PageResponse<number>> => ({ status, items: all.slice(offset, offset + limit) });

describe('XP23 collector contract', () => {
  it('collects all pages with the limit clamped to 50 and stops on a short page', async () => {
    const all = Array.from({ length: 120 }, (_, i) => i);
    const calls: number[] = [];
    const r = await collectOffsetPages(async (o, l) => { calls.push(l); return pager(all)(o, l); }, { limit: 500, maxPages: 10 });
    expect(r).toMatchObject({ ok: true, pages: 3 });
    expect(r.ok && r.items.length).toBe(120);
    expect(Math.max(...calls)).toBe(50);
  });
  it('maps statuses to explicit kinds and never to an empty success', async () => {
    expect(classifyStatus(401)).toBe('AUTH');
    expect(classifyStatus(403)).toBe('FORBIDDEN');
    expect(classifyStatus(410)).toBe('FORBIDDEN');
    expect(classifyStatus(429)).toBe('RATE_LIMIT');
    expect(classifyStatus(503)).toBe('NETWORK');
    expect(classifyStatus(404)).toBe('SCHEMA');
    for (const status of [401, 403, 429, 500, 404]) {
      const r = await collectOffsetPages(async () => ({ status, items: [] }), { maxPages: 3 });
      expect(r.ok).toBe(false);
    }
  });
  it('rate limit carries the retry delay; a thrown fetch is NETWORK with pages already read', async () => {
    const r = await collectOffsetPages(async () => ({ status: 429, retryAfterSeconds: 2 }), { maxPages: 3 });
    expect(r).toMatchObject({ ok: false, kind: 'RATE_LIMIT', retryAfterMs: 2000 });
    let n = 0;
    const t = await collectOffsetPages(async () => { if (n++ === 1) throw new Error('boom'); return { status: 200, items: Array.from({ length: 50 }, (_, i) => i + n * 100) }; }, { maxPages: 5 });
    expect(t).toMatchObject({ ok: false, kind: 'NETWORK', pagesRead: 1 });
  });
  it('a mid-stream failure never returns partial data as complete', async () => {
    let n = 0;
    const r = await collectOffsetPages(async (o, l) => (n++ === 1 ? { status: 500 } : pager(Array.from({ length: 200 }, (_, i) => i))(o, l)), { maxPages: 5 });
    expect(r.ok).toBe(false);
    expect((r as { items?: unknown }).items).toBeUndefined();
  });
  it('refuses oversize pages, missing items, repeated records and unbounded paging', async () => {
    expect((await collectOffsetPages(async () => ({ status: 200, items: Array.from({ length: 51 }, (_, i) => i) }), { maxPages: 2 })).ok).toBe(false);
    expect(await collectOffsetPages(async () => ({ status: 200 }), { maxPages: 2 })).toMatchObject({ ok: false, kind: 'SCHEMA' });
    expect(await collectOffsetPages(async () => ({ status: 200, items: Array.from({ length: 50 }, (_, i) => i) }), { maxPages: 2, keyOf: String })).toMatchObject({ ok: false, kind: 'DUPLICATE_PAGE' });
    expect(await collectOffsetPages(async (o) => ({ status: 200, items: Array.from({ length: 50 }, (_, i) => o + i) }), { maxPages: 2 })).toMatchObject({ ok: false, kind: 'PAGINATION_LIMIT' });
  });
});
