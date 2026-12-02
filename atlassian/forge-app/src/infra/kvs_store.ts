/**
 * Supported-API storage adapter over the official @forge/kvs package (UNPUBLISHED DEVELOPMENT BRANCH; not wired into the app).
 *
 * Documented contract (https://developer.atlassian.com/platform/forge/storage-reference/kvs-api/ , read 2026-12-02):
 *   - kvs.set(key, value, { ttl: { unit: 'SECONDS'|'MINUTES'|'HOURS'|'DAYS', value } }); the maximum TTL is one year from the write.
 *   - Physical deletion after expiry is asynchronous and "may take up to 48 hours"; reads may still return expired data in that
 *     window. Strict expiry therefore requires requesting EXPIRE_TIME and ignoring values whose expireTime is in the past.
 *   - kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(n).cursor(c).getMany() enumerates by prefix.
 *   - Requires the storage:app scope (already declared).
 * The legacy @forge/api storage.set has NO options (a ttl argument is ignored), which is why native expiry does not happen today.
 *
 * NOT verified on Forge (no access). Open points are listed in docs/release/R18_KVS_TTL_DESIGN.md.
 */
import { kvs, MetadataField, WhereConditions } from '@forge/kvs';

export const MAX_TTL_DAYS = 365;
const PAGE = 100;

export interface KvItem { key: string; value: unknown; expireTime?: string }

export function ttlFromDays(days: number): { unit: 'DAYS'; value: number } {
  if (!Number.isInteger(days) || days < 1 || days > MAX_TTL_DAYS) {
    throw new Error(`KVS_TTL_INVALID: ${String(days)} days is outside 1..${MAX_TTL_DAYS} (platform maximum is one year)`);
  }
  return { unit: 'DAYS', value: days };
}

/** Strictly parsed ISO expiry; an unparseable expireTime is treated as EXPIRED (fail closed for reads). */
export function isExpired(expireTime: unknown, nowMs: number): boolean {
  if (expireTime === undefined || expireTime === null) return false; // no TTL set on this key
  if (typeof expireTime !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/.test(expireTime)) return true;
  const t = Date.parse(expireTime);
  return !Number.isFinite(t) || t <= nowMs;
}

/** Write with a native expiry of `retentionDays` (validated, at most one year). */
export async function setWithRetention(key: string, value: unknown, retentionDays: number): Promise<void> {
  await kvs.set(key, value as never, { ttl: ttlFromDays(retentionDays) });
}

/** Read a value, ignoring it if its expiry has passed (the platform may still return it for up to 48 hours). */
export async function getUnexpired(key: string, nowMs: number): Promise<unknown | undefined> {
  const r: any = await kvs.get(key, { metadataFields: [MetadataField.EXPIRE_TIME] });
  if (r === undefined || r === null) return undefined;
  // With metadata requested the response carries { value, expireTime }; without it the bare value is returned.
  const wrapped = typeof r === 'object' && !Array.isArray(r) && 'value' in r && ('expireTime' in r || 'key' in r);
  const value = wrapped ? r.value : r;
  const expireTime = wrapped ? r.expireTime : undefined;
  return isExpired(expireTime, nowMs) ? undefined : value;
}

/** Enumerate by prefix with cursor pagination, dropping expired records. Any error propagates (callers fail closed). */
export async function listUnexpiredByPrefix(prefix: string, nowMs: number): Promise<KvItem[]> {
  const out: KvItem[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 10_000; guard++) {
    let q: any = (kvs as any).query({ metadataFields: [MetadataField.EXPIRE_TIME] }).where('key', WhereConditions.beginsWith(prefix)).limit(PAGE);
    if (cursor) q = q.cursor(cursor);
    const page: any = await q.getMany();
    for (const r of page?.results ?? []) if (!isExpired(r.expireTime, nowMs)) out.push({ key: r.key, value: r.value, expireTime: r.expireTime });
    cursor = page?.nextCursor;
    if (!cursor) return out;
  }
  throw new Error('KVS_LIST_RUNAWAY: pagination did not terminate');
}
