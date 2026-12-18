/**
 * Local extension of the shared KVS fake (tests/__mocks__/kvs-fake.ts is not modified here).
 *
 * The shared fake enumerates only keys written through kvs.set (or registered with track()), because that is all the code it was built for
 * saw. Suites that seed an in-memory store directly (as these suites seeded the legacy @forge/api storage mock) need kvs.query to enumerate
 * THAT store, with the real clause shape ({ condition: 'BEGINS_WITH', values: [prefix] }), a limit and an opaque cursor. This helper
 * keeps get/set/delete/batchDelete from createFakeKvs (so they stay backed by whatever store the suite installed) and replaces query only.
 */
import { createFakeKvs, type Backing } from './kvs-fake';

export interface ListedRow { key: string; value: unknown }

/** A kvs.query() builder over fixed rows: where(key, BEGINS_WITH clause) + limit + opaque cursor, as the platform paginates. */
export function queryBuilderOver(listing: () => ListedRow[] | Promise<ListedRow[]>, record?: Array<{ prefix: string; limit: number; after: string | undefined }>) {
  const st = { prefix: '', limit: 50, after: undefined as string | undefined };
  const b: any = {
    where: (_f: string, c: any) => { st.prefix = typeof c === 'string' ? c : String(c?.values?.[0] ?? ''); return b; },
    limit: (n: number) => { st.limit = n; return b; },
    cursor: (c: string) => { st.after = c; return b; },
    getMany: async () => {
      record?.push({ ...st });
      const all = (await listing()).filter((r) => r.key.startsWith(st.prefix));
      const start = st.after === undefined ? 0 : Number(st.after);
      return { results: all.slice(start, start + st.limit), nextCursor: start + st.limit < all.length ? String(start + st.limit) : undefined };
    },
  };
  return b;
}

export function kvsModuleWithListing(backing: () => Backing, listing: () => ListedRow[] | Promise<ListedRow[]>) {
  const fake = createFakeKvs(backing);
  const queries: Array<{ prefix: string; limit: number; after: string | undefined }> = [];
  const kvs: any = {
    ...fake.kvs,
    query: () => queryBuilderOver(listing, queries),
  };
  return {
    kvs, default: kvs, queries,
    MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME', CREATED_AT: 'CREATED_AT', UPDATED_AT: 'UPDATED_AT' },
    WhereConditions: { beginsWith: (value: string) => ({ condition: 'BEGINS_WITH', values: [value] }) },
  };
}
