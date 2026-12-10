import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = { key: string; value: unknown };
let rows: Row[] = [];
let failAt = -1;
let calls = 0;
// listByPrefix enumerates with kvs.query(); this in-memory double implements the same where / limit / cursor / getMany contract the legacy
// storage.query() double did (the clause is now the KVS BEGINS_WITH clause: { condition, values: [prefix] }).
vi.mock('@forge/kvs', () => ({
  kvs: {
    query: () => {
      const st: any = { prefix: '', limit: 100, cursor: 0 };
      const b: any = {
        where: (_f: string, cond: { condition: string; values: string[] }) => { st.prefix = cond.values[0]; return b; },
        limit: (n: number) => { st.limit = n; return b; },
        cursor: (c: string) => { st.cursor = Number(c); return b; },
        getMany: async () => {
          if (calls++ === failAt) throw new Error('page failed');
          const all = rows.filter((r) => r.key.startsWith(st.prefix));
          const slice = all.slice(st.cursor, st.cursor + st.limit);
          const next = st.cursor + st.limit < all.length ? String(st.cursor + st.limit) : undefined;
          return { results: slice, nextCursor: next };
        },
      };
      return b;
    },
  },
  WhereConditions: { beginsWith: (p: string) => ({ condition: 'BEGINS_WITH', values: [p] }) },
}));
import { listByPrefix } from '../../src/infra/list_by_prefix';

beforeEach(() => { rows = []; failAt = -1; calls = 0; });

describe('listByPrefix (KVS query-builder enumeration)', () => {
  it('returns only keys with the prefix and follows the cursor across pages', async () => {
    rows = Array.from({ length: 250 }, (_, i) => ({ key: `a:${i}`, value: i })).concat([{ key: 'b:1', value: 'x' }]);
    const out = await listByPrefix('a:');
    expect(out).toHaveLength(250);
    expect(out.every((r) => r.key.startsWith('a:'))).toBe(true);
    expect(calls).toBe(3);
  });
  it('an empty prefix match returns an empty list', async () => { expect(await listByPrefix('zzz:')).toEqual([]); });
  it('a failing page propagates the error (never a silent partial or empty result)', async () => {
    rows = Array.from({ length: 250 }, (_, i) => ({ key: `a:${i}`, value: i }));
    failAt = 1;
    await expect(listByPrefix('a:')).rejects.toThrow(/page failed/);
  });
});
