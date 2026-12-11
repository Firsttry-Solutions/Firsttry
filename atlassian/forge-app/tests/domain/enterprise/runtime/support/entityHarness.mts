/**
 * Harness-backed ftjob entity port for the runtime tests. The harness FakeKvs has NO entity query, so this file adds one WITHOUT editing the harness: it reads the
 * harness's entity map through a cast (read-only) and answers `entity.query().index(name).where(equalTo(phase)).sort().limit().cursor().getMany()` ordered by
 * the second range attribute (`updatedAt`). The query semantics are an ASSUMPTION of the double (hosted behaviour UNVERIFIED). Requested harness change: first-class entity query.
 */
import { FakeKvs, Filter, FilterConditions, WhereConditions, createWorld, customSpec, type World } from '../../../../support/scale/index.mts';
import { EntityJobStore, forgeJobEntityPort, JOB_ENTITY_NAME, type JobEntityPort } from '../../../../../src/infra/enterprise/jobEntityStore';

export function kvsWithEntityQuery(fake: FakeKvs): any {
  const base = fake.kvs;
  return new Proxy(base, {
    get(t, prop) {
      if (prop !== 'entity') return t[prop];
      return (name: string) => {
        const api = t.entity(name);
        return {
          ...api,
          query: () => {
            let phase: unknown; let lim = 50; let after: string | undefined;
            const q: any = {
              index: () => q,
              where: (c: { values: unknown[] }) => { phase = c.values[0]; return q; },
              sort: () => q, limit: (n: number) => { lim = n; return q; }, cursor: (c: string) => { after = c; return q; },
              getMany: async () => {
                const map: Map<string, { json: string }> = (fake as any).entities.get(name) ?? new Map();
                const rows = [...map.entries()].map(([key, r]) => ({ key, value: JSON.parse(r.json) })).filter((r) => r.value.phase === phase)
                  .sort((a, b) => a.value.updatedAt - b.value.updatedAt || (a.key < b.key ? -1 : 1));
                const start = after === undefined ? 0 : rows.findIndex((r) => r.key === after) + 1;
                const page = rows.slice(start, start + lim);
                return { results: page, nextCursor: start + lim < rows.length ? page[page.length - 1].key : undefined };
              },
            };
            return q;
          },
        };
      };
    },
  });
}

export function harnessEntityPort(world: World): JobEntityPort {
  return forgeJobEntityPort({ kvs: kvsWithEntityQuery(world.kvs), Filter: Filter as any, FilterConditions: FilterConditions as any, WhereConditions: { equalTo: (v: any) => ({ condition: 'EQUAL_TO', values: [v] }) }, entityName: JOB_ENTITY_NAME });
}
export function makeEntityWorld(startMs?: number) {
  const world = createWorld({ tenant: customSpec('small', { name: 'rt', users: 60, projects: 10, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }), autoDrive: true, startMs });
  const store = new EntityJobStore(harnessEntityPort(world));
  return { world, store };
}
