/** Hostile cases for the stored-value safeguards (pure): exact limit, one byte over, multi-byte UTF-8, history bound at 399/400 entries. */
import { describe, it, expect } from 'vitest';
import { MAX_VALUE_BYTES, KVS_VALUE_LIMIT_BYTES, INDEX_BUDGET_BYTES, jsonBytes, firstOversize, boundHistoryIndex } from '../../src/infra/valueLimits';

const ofBytes = (target: number, ch = 'x', chBytes = 1) => { const overhead = jsonBytes({ a: '' }); const n = Math.floor((target - overhead) / chBytes); const pad = target - overhead - n * chBytes; return { a: ch.repeat(n) + 'x'.repeat(pad) }; };

describe('firstOversize', () => {
  it('limits: 240 KiB platform limit, 4 KiB margin, 200 KiB index budget', () => {
    expect(KVS_VALUE_LIMIT_BYTES).toBe(245760); expect(MAX_VALUE_BYTES).toBe(245760 - 4096); expect(INDEX_BUDGET_BYTES).toBe(204800);
  });
  it('exactly at the limit is stored; one byte over is refused', () => {
    const at = ofBytes(MAX_VALUE_BYTES); expect(jsonBytes(at)).toBe(MAX_VALUE_BYTES);
    expect(firstOversize([['v', at]])).toBeNull();
    const over = ofBytes(MAX_VALUE_BYTES + 1); expect(jsonBytes(over)).toBe(MAX_VALUE_BYTES + 1);
    expect(firstOversize([['v', over]])).toEqual({ value: 'v', bytes: MAX_VALUE_BYTES + 1, limitBytes: MAX_VALUE_BYTES });
  });
  it('size is UTF-8 bytes, not characters: a value under the limit in characters but over in bytes is refused (2-, 3- and 4-byte characters)', () => {
    for (const [ch, b] of [['é', 2], ['€', 3], ['😀', 4]] as Array<[string, number]>) {
      const chars = Math.floor(MAX_VALUE_BYTES / b) + 1;                       // fewer characters than the byte limit, more bytes than it
      const v = { a: ch.repeat(chars) };
      expect(JSON.stringify(v).length).toBeLessThan(MAX_VALUE_BYTES + 100);
      expect(jsonBytes(v), ch).toBeGreaterThan(MAX_VALUE_BYTES);
      expect(firstOversize([['v', v]])?.value, ch).toBe('v');
      const exact = ofBytes(MAX_VALUE_BYTES, ch, b); expect(jsonBytes(exact), ch).toBe(MAX_VALUE_BYTES); expect(firstOversize([['v', exact]]), ch).toBeNull();
    }
  });
  it('reports the first oversized value by name', () => expect(firstOversize([['snapshot', {}], ['history index', ofBytes(MAX_VALUE_BYTES + 5)]])?.value).toBe('history index'));
});

describe('boundHistoryIndex', () => {
  const entry = (i: number) => ({ snapshotId: `ft:snapshot:governance:${1000 + i}`, pad: 'p'.repeat(100) });
  const list = (n: number) => Array.from({ length: n }, (_, i) => entry(i));
  const budget = jsonBytes({ schemaVersion: 1, entries: list(399) });                   // exactly 399 entries fit
  it('399 entries at the budget: returned exactly as before (no flags, nothing dropped)', () => {
    const r = boundHistoryIndex(list(399), 0, budget);
    expect(r).toEqual({ schemaVersion: 1, entries: list(399) }); expect(r.historyTruncated).toBeUndefined();
  });
  it('400 entries: oldest dropped until it fits, newest kept, flagged, oldest retained marked predecessorTrimmed, within budget', () => {
    const r = boundHistoryIndex(list(400), 0, budget);
    expect(jsonBytes(r)).toBeLessThanOrEqual(budget);
    expect(r.historyTruncated).toBe(true); expect(r.entriesDropped).toBeGreaterThanOrEqual(1);
    expect(r.entries[0]).toEqual(entry(0)); expect(r.entries.length + (r.entriesDropped as number)).toBe(400);
    expect(r.entries[r.entries.length - 1].predecessorTrimmed).toBe(true);
    expect(r.entries.slice(0, -1).every((e: any) => e.predecessorTrimmed === undefined)).toBe(true);
  });
  it('the dropped count accumulates across collections', () => expect(boundHistoryIndex(list(400), 7, budget).entriesDropped).toBeGreaterThanOrEqual(8));
  it('a single entry larger than the budget is kept (the caller refuses it by size)', () => expect(boundHistoryIndex([{ big: 'x'.repeat(500) }], 0, 100).entries.length).toBe(1));
  it('does not mutate the input entries', () => { const l = list(400); boundHistoryIndex(l, 0, budget); expect(l.every(e => (e as any).predecessorTrimmed === undefined)).toBe(true); });
});
