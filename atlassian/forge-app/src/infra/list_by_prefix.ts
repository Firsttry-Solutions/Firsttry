/**
 * List stored records by key prefix using the SUPPORTED Forge storage API.
 *
 * The installed @forge/api storage exposes get/set/delete/query()/entity (no `list`). The way to enumerate keys is the legacy
 * query builder with the legacy condition: storage.query().where('key', startsWith(prefix)).limit(n).cursor(c).getMany().
 * (WhereConditions.beginsWith is the CUSTOM-ENTITY / @forge/kvs clause: the legacy store sends it as BEGINS_WITH, which its
 * ListOptions type does not allow; only startsWith -> STARTS_WITH is valid.)
 * A `storage.list({prefix})` async iterator is used only when a runtime provides one (test doubles); on real Forge it does not exist.
 *
 * Any error propagates (callers decide whether to fail closed). Pagination is followed until the cursor is exhausted.
 */
import * as forgeApi from '@forge/api';

export interface KvItem { key: string; value: unknown }
const PAGE = 100;

export async function listByPrefix(prefix: string): Promise<KvItem[]> {
  const store: any = (forgeApi as any).storage;
  if (!store) throw new Error('FT_STORAGE_UNAVAILABLE: @forge/api storage is not available in this runtime');
  const out: KvItem[] = [];
  if (typeof store.list === 'function') {
    for await (const item of store.list({ prefix })) out.push(item);
    return out;
  }
  if (typeof store.query !== 'function') throw new Error('FT_STORAGE_QUERY_UNAVAILABLE: storage.query is not available');
  const starts = (forgeApi as any).startsWith;
  if (typeof starts !== 'function') throw new Error('FT_STORAGE_QUERY_UNAVAILABLE: startsWith is not available');
  let cursor: string | undefined;
  for (let guard = 0; guard < 10_000; guard++) {
    let q = store.query().where('key', starts(prefix)).limit(PAGE);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page?.results ?? []) out.push({ key: r.key, value: r.value });
    cursor = page?.nextCursor;
    if (!cursor) return out;
  }
  throw new Error('FT_STORAGE_LIST_RUNAWAY: pagination did not terminate');
}
