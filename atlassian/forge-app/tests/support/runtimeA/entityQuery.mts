/** Adds `entity(name).query().index().where().sort().limit().cursor().getMany()` to the harness kvs API (the harness FakeKvs has no entity query). Reads the FakeKvs entity maps; test-only. */
export function withEntityQuery(fake: any): any {
  const api = fake.kvs;
  return new Proxy(api, {
    get(t, prop) {
      if (prop !== 'entity') return t[prop];
      return (name: string) => {
        const base = t.entity(name);
        return {
          ...base,
          query: () => {
            let where: any; let limit = 10; let cursor: string | undefined;
            const q: any = {
              index: () => q, where: (c: any) => { where = c; return q; }, sort: () => q, limit: (n: number) => { limit = n; return q; }, cursor: (c: string) => { cursor = c; return q; },
              getMany: async () => {
                const m: Map<string, { json: string }> = (fake as any).entities.get(name) ?? new Map();
                let rows = [...m.entries()].map(([key, r]) => ({ key, value: JSON.parse(r.json) })).filter((r) => typeof r.value.phase === 'string' || typeof r.value.family === 'string').sort((a, b) => (a.key < b.key ? -1 : 1));
                if (where?.condition === 'EQUAL_TO') rows = rows.filter((r) => (r.value.phase ?? r.value.family) === where.values[0]);
                const view = (fake as any).queryView as ((scope: string, keys: string[]) => string[]) | null;
                if (view) { const listed = new Set(view(`entity:${name}`, rows.map((r) => r.key))); rows = [...rows.filter((r) => listed.has(r.key)), ...[...listed].filter((k) => !rows.some((r) => r.key === k)).map((key) => ({ key, value: { phase: 'GHOST', family: 'GHOST' } as any }))].sort((a, b) => (a.key < b.key ? -1 : 1)); }
                const start = cursor === undefined ? 0 : rows.findIndex((r) => r.key > cursor!) === -1 ? rows.length : rows.findIndex((r) => r.key > cursor!);
                const page = rows.slice(start, start + limit);
                return { results: page, nextCursor: start + limit < rows.length ? page[page.length - 1].key : undefined };
              },
            };
            return q;
          },
        };
      };
    },
  });
}
