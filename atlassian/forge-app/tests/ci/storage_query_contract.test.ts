/**
 * UNMOCKED query contract: listByPrefix drives the REAL @forge/storage DefaultQueryBuilder with the REAL startsWith condition and a
 * stub adapter, so the options actually sent to the storage backend are inspected. (A previous version used WhereConditions.beginsWith,
 * which the legacy store would send as BEGINS_WITH, a condition its ListOptions type does not allow.) Not a Forge call.
 */
import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'module';

// vitest.config.ts aliases '@forge/api' to a shared mock for every test. This file deliberately swaps the REAL SDK back in.
vi.mock('@forge/api', async () => {
  const { createRequire: cr } = await import('module');
  const real = cr(import.meta.url)('@forge/api');
  return { ...real, default: real.default };
});
import { listByPrefix } from '../../src/infra/list_by_prefix';

const req = createRequire(import.meta.url);
function require_path() { return req.resolve('@forge/storage').replace(/out[\\/]index\.js$/, 'out/query-api.js'); }
const api: any = req('@forge/api');
const { DefaultQueryBuilder } = req(require_path());

describe('listByPrefix against the real legacy query builder', () => {
  it('sends STARTS_WITH with a single value, limit 100, and follows nextCursor', async () => {
    const sent: any[] = [];
    const pages = [
      { results: [{ key: 'p:1', value: 1 }], nextCursor: 'c1' },
      { results: [{ key: 'p:2', value: 2 }] },
    ];
    const adapter = { list: async (opts: any) => { sent.push(JSON.parse(JSON.stringify(opts))); return pages[sent.length - 1]; } };
    const spy = vi.spyOn(api.storage, 'query').mockImplementation(() => new DefaultQueryBuilder(adapter));
    try {
      const out = await listByPrefix('p:');
      expect(out.map((r) => r.key)).toEqual(['p:1', 'p:2']);
    } finally { spy.mockRestore(); }
    expect(sent).toHaveLength(2);
    for (const o of sent) {
      expect(o.where).toEqual([{ field: 'key', condition: 'STARTS_WITH', value: 'p:' }]);
      expect(o.limit).toBe(100);
    }
    expect(sent[0].cursor).toBeUndefined();
    expect(sent[1].cursor).toBe('c1');
  });
  it('the condition helper used is the legacy startsWith, never the custom-entity BEGINS_WITH clause', () => {
    expect(JSON.stringify(api.startsWith('x'))).toContain('STARTS_WITH');
    expect(JSON.stringify(api.WhereConditions.beginsWith('x'))).toContain('BEGINS_WITH');
  });
});
