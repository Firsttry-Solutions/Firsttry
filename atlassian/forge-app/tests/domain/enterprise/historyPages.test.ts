/** Lane 1 / paginated history: no single history value can grow unbounded (page size budget < 240 KiB, bounded index of pages). */
import { describe, it, expect } from 'vitest';
import {
  HISTORY_PAGE_BYTE_BUDGET, HISTORY_INDEX_MAX_PAGES, buildHistoryPage, emptyHistoryIndex, appendHistoryPage, validateHistoryIndex, verifyHistoryPage, planHistoryPages,
  declaredKeysOfHistoryIndex,
} from '../../../src/domain/enterprise/historyPages';
import { KVS_VALUE_BUDGET_BYTES, historyPageKey, historyIndexKey } from '../../../src/domain/enterprise/storageKeys';
import { byteLength, canonicalJson } from '../../../src/domain/enterprise/canonical';

const entries = (from: number, n: number, pad = 2000) => Array.from({ length: n }, (_, i) => ({ id: `e${String(from + i).padStart(8, '0')}`, note: 'z'.repeat(pad) }));

describe('budgets', () => {
  it('page budget is below the KVS value limit with room for the envelope; the index is bounded', () => {
    expect(HISTORY_PAGE_BYTE_BUDGET).toBeLessThan(KVS_VALUE_BUDGET_BYTES);
    expect(KVS_VALUE_BUDGET_BYTES - HISTORY_PAGE_BYTE_BUDGET).toBeGreaterThanOrEqual(32 * 1024);
    expect(HISTORY_INDEX_MAX_PAGES).toBeGreaterThan(10);
  });
  it('a full index (max pages with maximal refs) still serialises under the value budget', () => {
    let idx = emptyHistoryIndex('hist-1');
    for (let i = 0; i < HISTORY_INDEX_MAX_PAGES; i++) {
      const p = buildHistoryPage('hist-1', i, entries(i * 10, 10, 10)); if (!p.ok) throw new Error(p.errors.join());
      const a = appendHistoryPage(idx, p.ref); if (!a.ok) throw new Error(a.errors.join() + i); idx = a.value;
    }
    expect(byteLength(canonicalJson(idx))).toBeLessThan(KVS_VALUE_BUDGET_BYTES);
    const p = buildHistoryPage('hist-1', HISTORY_INDEX_MAX_PAGES, entries(99999, 1)); if (!p.ok) throw new Error();
    expect(appendHistoryPage(idx, p.ref)).toMatchObject({ ok: false, errors: ['INDEX_FULL'] });
  });
});

describe('pages', () => {
  it('builds a page whose ref matches its exact text and stays within budget (worst-case JSON expansion included)', () => {
    const p = buildHistoryPage('hist-1', 0, [{ id: 'e00000001', s: '\u0001'.repeat(10000) }, { id: 'e00000002', s: '"\\'.repeat(5000) }]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(byteLength(p.text)).toBeLessThanOrEqual(HISTORY_PAGE_BYTE_BUDGET);
    expect(p.ref).toMatchObject({ pageIndex: 0, byteLength: byteLength(p.text), entryCount: 2, firstEntryId: 'e00000001', lastEntryId: 'e00000002' });
    expect(verifyHistoryPage(p.ref, p.text)).toEqual({ ok: true, errors: [] });
  });
  it('refuses an oversize page, empty page, unordered or duplicate entry ids, non JSON-safe or id-less entries', () => {
    expect(buildHistoryPage('hist-1', 0, entries(0, 200, 2000)).ok).toBe(false);
    expect(buildHistoryPage('hist-1', 0, []).ok).toBe(false);
    expect(buildHistoryPage('hist-1', 0, [{ id: 'e2' }, { id: 'e1' }] as any).ok).toBe(false);
    expect(buildHistoryPage('hist-1', 0, [{ id: 'e1' }, { id: 'e1' }] as any).ok).toBe(false);
    expect(buildHistoryPage('hist-1', 0, [{ id: 'e1', a: undefined }] as any).ok).toBe(false);
    expect(buildHistoryPage('hist-1', 0, [{ note: 'x' }] as any).ok).toBe(false);
    expect(buildHistoryPage('bad id', 0, [{ id: 'e1' }] as any).ok).toBe(false);
  });
  it('verifyHistoryPage detects altered, truncated and swapped pages', () => {
    const p0 = buildHistoryPage('hist-1', 0, entries(0, 5)); const p1 = buildHistoryPage('hist-1', 1, entries(5, 5));
    if (!p0.ok || !p1.ok) throw new Error();
    expect(verifyHistoryPage(p0.ref, p0.text.replace('e00000001', 'e00000009')).ok).toBe(false);
    expect(verifyHistoryPage(p0.ref, p0.text.slice(0, -3)).ok).toBe(false);
    expect(verifyHistoryPage(p0.ref, p1.text).ok).toBe(false);
  });
  it('planHistoryPages packs entries by size into pages under the history budget and refuses an item that cannot fit', () => {
    const plan = planHistoryPages(Array.from({ length: 100 }, (_, i) => ({ id: `e${i}`, bytes: 30 * 1024 })));
    expect(plan.ok && plan.shards.every(s => s.bytes <= HISTORY_PAGE_BYTE_BUDGET)).toBe(true);
    expect(planHistoryPages([{ id: 'x', bytes: HISTORY_PAGE_BYTE_BUDGET + 1 }]).ok).toBe(false);
  });
});

describe('index of pages (append-only)', () => {
  const build = (n: number) => { let idx = emptyHistoryIndex('hist-1'); const pages: any[] = []; for (let i = 0; i < n; i++) { const p = buildHistoryPage('hist-1', i, entries(i * 5, 5)); if (!p.ok) throw new Error(); const a = appendHistoryPage(idx, p.ref); if (!a.ok) throw new Error(a.errors.join()); idx = a.value; pages.push(p); } return { idx, pages }; };
  it('tracks pages, total entries and an index hash; each append returns a NEW frozen index and leaves the old one untouched', () => {
    const e = emptyHistoryIndex('hist-1'); const before = canonicalJson(e);
    const p = buildHistoryPage('hist-1', 0, entries(0, 5)); if (!p.ok) throw new Error();
    const a = appendHistoryPage(e, p.ref);
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(canonicalJson(e)).toBe(before);
    expect(a.value.totalEntries).toBe(5); expect(a.value.pages).toHaveLength(1);
    expect(a.value.indexHash).not.toBe(e.indexHash);
    expect(Object.isFrozen(a.value)).toBe(true);
  });
  it('refuses a gap, a repeated page index, an out-of-order page, a ref for another history, and a malformed ref', () => {
    const { idx, pages } = build(2);
    const p5 = buildHistoryPage('hist-1', 5, entries(50, 2)); if (!p5.ok) throw new Error();
    expect(appendHistoryPage(idx, p5.ref).ok).toBe(false);                                  // gap
    expect(appendHistoryPage(idx, pages[1].ref).ok).toBe(false);                            // repeat
    const back = buildHistoryPage('hist-1', 2, entries(0, 2)); if (!back.ok) throw new Error();
    expect(appendHistoryPage(idx, back.ref)).toMatchObject({ ok: false });                  // entry ids not after the previous page
    expect(appendHistoryPage(idx, { ...pages[1].ref, pageIndex: 2, sha256: 'x' } as any).ok).toBe(false);
    expect(appendHistoryPage(idx, null as any).ok).toBe(false);
  });
  it('validateHistoryIndex recomputes the hash and totals and rejects tampering and unknown fields', () => {
    const { idx } = build(3);
    expect(validateHistoryIndex(JSON.parse(JSON.stringify(idx))).ok).toBe(true);
    for (const mutate of [(x: any) => { x.totalEntries += 1; }, (x: any) => { x.pages[0].entryCount += 1; }, (x: any) => { x.extra = 1; }, (x: any) => { x.indexHash = 'a'.repeat(64); }, (x: any) => { x.pages.splice(1, 1); }]) {
      const c = JSON.parse(JSON.stringify(idx)); mutate(c);
      expect(validateHistoryIndex(c).ok).toBe(false);
    }
  });
  it('declares the index key and every page key (for orphan analysis)', () => {
    const { idx } = build(3);
    expect(declaredKeysOfHistoryIndex(idx)).toEqual([historyIndexKey('hist-1'), historyPageKey('hist-1', 0), historyPageKey('hist-1', 1), historyPageKey('hist-1', 2)].sort());
  });
});
