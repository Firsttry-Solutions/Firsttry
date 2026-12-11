/**
 * List stored records by key prefix using the SUPPORTED Forge KVS API (@forge/kvs).
 *
 * kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(n).cursor(c).getMany() addresses the same stored records as the
 * legacy storage.query().where('key', startsWith(prefix)): the legacy `startsWith` clause is `WhereConditions.beginsWith` in KVS.
 *
 * Any error propagates (callers decide whether to fail closed). Pagination is followed until the cursor is exhausted.
 */
import { kvs, WhereConditions } from '@forge/kvs';

export interface KvItem { key: string; value: unknown }
const PAGE = 100;

export async function listByPrefix(prefix: string): Promise<KvItem[]> {
  const out: KvItem[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 10_000; guard++) {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(PAGE);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany<unknown>();
    for (const r of page?.results ?? []) out.push({ key: r.key, value: r.value });
    cursor = page?.nextCursor;
    if (!cursor) return out;
  }
  throw new Error('FT_STORAGE_LIST_RUNAWAY: pagination did not terminate');
}
