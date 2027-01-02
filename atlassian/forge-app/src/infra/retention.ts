/**
 * Snapshot retention (product policy, not a legal-compliance claim).
 *  - Snapshot payloads, the latest-snapshot pointers and the history index are written with a 90-day time-to-live (Forge KVS TTL).
 *  - Atlassian deletes expired data asynchronously (documented: up to 48 hours), so every read goes through readLive(), which refuses
 *    a record whose expiry has passed, and refuses a snapshot whose id (an epoch timestamp) is older than the retention period even
 *    when the record carries no expiry (records written before this policy existed).
 *  - The history index never lists more than HISTORY_MAX entries or entries older than the retention period.
 * No scheduled job is used: expired legacy records are purged opportunistically at the end of a successful collection.
 */
import { kvs, MetadataField, WhereConditions } from '@forge/kvs';
import { evidenceRawMs, evidenceRawTtl } from '../domain/enterprise/evidenceTtl';
import { errorFields, safeToken } from '../shared/safeLog';

export const RETENTION_DAYS = 90;
export const HISTORY_MAX = 100;
export const SNAPSHOT_KEY_PREFIX = 'ft:snapshot:governance:';
const SNAPSHOT_KEY_RE = /^ft:snapshot:governance:(\d+)$/;
const DAY_MS = 86_400_000;
export const RETENTION_MS = RETENTION_DAYS * DAY_MS;
export const RETENTION_TTL = { unit: 'DAYS' as const, value: RETENTION_DAYS };
/** R77: the ENFORCED window (the customer's setting, default = the constants above). */
export const retentionMs = (): number => evidenceRawMs();
export const retentionTtl = (): { unit: 'DAYS'; value: number } => evidenceRawTtl();

/** Creation time encoded in a governance snapshot key, or null for any other key. */
export function snapshotCreatedMs(key: string): number | null {
  const m = SNAPSHOT_KEY_RE.exec(key);
  if (!m) return null;
  const ms = Number(m[1]);
  return Number.isSafeInteger(ms) ? ms : null;
}

export function isPastRetention(createdMs: number, nowMs: number = Date.now()): boolean {
  return nowMs - createdMs >= retentionMs();
}

/** Write a value that expires 90 days after this write. */
export async function setWithRetention<T>(key: string, value: T): Promise<void> {
  await kvs.set(key, value, { ttl: retentionTtl() });
}

/**
 * Write several records as ONE atomic transaction (all committed or none), each expiring 90 days after this write. Used so a snapshot and
 * the pointers and history index that make it reachable can never be persisted separately.
 */
export async function commitWithRetention(items: Array<[string, unknown]>): Promise<void> {
  if (items.length === 0 || items.length > 25) throw new Error('commitWithRetention: 1 to 25 records per transaction');
  let tx = kvs.transact();
  for (const [key, value] of items) tx = tx.set(key, value, undefined, { ttl: retentionTtl() });
  await tx.execute();
}

/** Read a value, returning undefined when it is expired (even if Atlassian has not physically deleted it yet). */
export async function readLive<T = any>(key: string, nowMs: number = Date.now()): Promise<T | undefined> {
  const r = await kvs.get<T>(key, { metadataFields: [MetadataField.EXPIRE_TIME] });
  if (!r) return undefined;
  if (typeof r.expireTime === 'string') {
    const t = Date.parse(r.expireTime);
    if (Number.isFinite(t) && t <= nowMs) return undefined;
  }
  const created = snapshotCreatedMs(key);
  if (created !== null && isPastRetention(created, nowMs)) return undefined;
  return r.value;
}

/** History entries still inside the retention period, newest first, at most HISTORY_MAX. */
export function liveHistory(entries: unknown, nowMs: number = Date.now()): any[] {
  if (!Array.isArray(entries)) return [];
  return entries
    .filter((e) => {
      const created = typeof e?.snapshotId === 'string' ? snapshotCreatedMs(e.snapshotId) : null;
      return created === null || !isPastRetention(created, nowMs);
    })
    .slice(0, HISTORY_MAX);
}

export type PurgeOutcome = { status: 'OK'; removed: number } | { status: 'FAILED'; removed: number; code: string };

/** Delete snapshot payloads that are past retention (records written before TTLs existed). Never throws: a failed purge is a typed FAILED outcome carrying the partial count and the error class. */
export async function purgeExpiredSnapshotsOutcome(nowMs: number = Date.now()): Promise<PurgeOutcome> {
  let removed = 0;
  try {
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      let q = kvs.query().where('key', WhereConditions.beginsWith(SNAPSHOT_KEY_PREFIX)).limit(50);
      if (cursor) q = q.cursor(cursor);
      const res = await q.getMany<unknown>();
      for (const row of res.results) {
        const created = snapshotCreatedMs(row.key);
        if (created !== null && isPastRetention(created, nowMs)) { await kvs.delete(row.key); removed++; }
      }
      cursor = res.nextCursor;
      if (!cursor) break;
    }
  } catch (e: any) {
    const code = errorFields(e).errorClass || 'PURGE_FAILED';
    console.error('[FT_RETENTION_PURGE_FAILED]', JSON.stringify({ reason: safeToken(code, 'none'), removed }));
    return { status: 'FAILED', removed, code };
  }
  return { status: 'OK', removed };
}

/** Count-only wrapper kept for legacy callers/tests. Returns how many were removed. Never throws. */
export async function purgeExpiredSnapshots(nowMs: number = Date.now()): Promise<number> {
  return (await purgeExpiredSnapshotsOutcome(nowMs)).removed;
}
