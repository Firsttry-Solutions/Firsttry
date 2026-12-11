/**
 * CampaignKv adapter (R66 Integration C): the storage interface of the campaign service over the enterprise `KvStore` port (Forge KVS through `forgeKvsAdapter`, or the
 * scale-harness FakeKvs behind the same adapter). It imports nothing from Forge.
 *
 *  - RECORD keys (campaign status versions, review item revisions, templates, audit records) are CREATE-ONLY: `set` with failIfExists (Forge `keyPolicy FAIL_IF_EXISTS`,
 *    an atomic conditional create). A duplicate is `false`, never an overwrite; any other failure (rate limit, platform kill, permission) PROPAGATES unchanged.
 *  - HEAD pointers need compare-and-set, which plain KVS keys do not offer (conditional writes exist only for Custom Entities, and the manifest declares no entity for
 *    heads). A head is therefore a SUCCESSOR-SLOT chain of create-only keys `<headKey>:h:<10-digit n>`: the head value is the value of the highest slot, and
 *    `compareAndSet(expected -> next)` is "slot n is the latest AND holds `expected`, then create slot n+1 create-only". Of any number of concurrent writers exactly one creates
 *    slot n+1; the others get `false` and re-read. Slots are never overwritten or deleted (append-only, no silent mutation) and every slot lives under the LINEAGE_HEAD
 *    family prefix, so the pure deletion planner (installation scope) enumerates them. The latest slot is found by prefix listing, then confirmed forward with strict
 *    point reads (a stale listing can only make a CAS fail, never succeed wrongly).
 *  - Every key gets the TTL class of its family (campaign families: AUDIT_PERIOD_MAX_365D). Head slots expire in creation order, so the newest outlives the older ones.
 *  - `listKeys` over the campaign head prefix returns LOGICAL head keys (one per campaign), offset-paginated (`cursor = "o:<n>"`), scan-bounded (explicit error, no silent truncation).
 *    Any other prefix is paged straight through with the platform cursor.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { LIST_PAGE_SIZE } from '../../domain/enterprise/kvPort';
import type { CampaignKv } from '../../domain/enterprise/campaigns/service';
import { KEY_FAMILIES, KVS_KEY_MAX_LENGTH, familyForKey, ttlOrNull } from '../../domain/enterprise/storageKeys';
import { isAlreadyExists } from '../kvlock';

const SLOT_SEP = ':h:';
const MAX_LIST_PAGES = 200;
const MAX_FORWARD_PROBES = 10_000;
const pad = (n: number): string => String(n).padStart(10, '0');
const slotKey = (head: string, n: number): string => {
  const k = `${head}${SLOT_SEP}${pad(n)}`;
  if (k.length > KVS_KEY_MAX_LENGTH) throw new Error('CAMPAIGN_KV_KEY_TOO_LONG');
  return k;
};
const slotIndex = (physical: string, head: string): number | null => {
  const p = `${head}${SLOT_SEP}`;
  if (!physical.startsWith(p)) return null;
  const tail = physical.slice(p.length);
  return /^\d{10}$/.test(tail) ? Number(tail) : null;
};
const isHeadKey = (key: string): boolean => familyForKey(key) === 'LINEAGE_HEAD';
const asString = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new Error('CAMPAIGN_KV_VALUE_NOT_A_STRING');
  return v;
};

export function createCampaignKv(kv: KvStore): CampaignKv {
  const ttlFor = (key: string): { unit: 'DAYS'; value: number } => {
    const f = familyForKey(key);
    if (f === null) throw new Error('CAMPAIGN_KV_KEY_NOT_IN_A_GOVERNANCE_FAMILY');
    const t = ttlOrNull(f);
    if (t === null) throw new Error('CAMPAIGN_KV_FAMILY_HAS_NO_TTL');
    return t;
  };
  /** Create-only write. true = created, false = the key already existed. */
  async function createOnly(key: string, value: string): Promise<boolean> {
    try {
      await kv.set(key, value, { ttl: ttlFor(key), failIfExists: true });
      return true;
    } catch (e) {
      if (isAlreadyExists(e)) return false;
      throw e;
    }
  }
  /** Highest present slot of a head: listing first, then strict point reads forward (a listing may lag) and backward (a listed key may be a ghost or expired). */
  async function latest(head: string): Promise<{ n: number; value: string } | null> {
    const prefix = `${head}${SLOT_SEP}`;
    let listedMax = 0; let cursor: string | null = null;
    for (let page = 0; ; page++) {
      if (page >= MAX_LIST_PAGES) throw new Error('CAMPAIGN_KV_HEAD_SCAN_BUDGET_EXCEEDED');
      const p = await kv.list(prefix, cursor, LIST_PAGE_SIZE);
      for (const k of p.keys) { const n = slotIndex(k, head); if (n !== null && n > listedMax) listedMax = n; }
      cursor = p.nextCursor;
      if (!cursor) break;
    }
    let best: { n: number; value: string } | null = null;
    for (let n = listedMax; n >= 1 && best === null; n--) {
      const v = asString(await kv.get(slotKey(head, n)));
      if (v !== null) best = { n, value: v };
      else if (listedMax - n > 3) break;     // a run of absent listed slots: stop walking back (expired or ghost); the head is then unknown
    }
    if (best === null && listedMax === 0) { const v = asString(await kv.get(slotKey(head, 1))); if (v !== null) best = { n: 1, value: v }; }
    if (best === null) return null;
    for (let i = 0; i < MAX_FORWARD_PROBES; i++) {
      const v = asString(await kv.get(slotKey(head, best.n + 1)));
      if (v === null) return best;
      best = { n: best.n + 1, value: v };
    }
    throw new Error('CAMPAIGN_KV_HEAD_CHAIN_TOO_LONG');
  }

  async function logicalHeads(prefix: string, cursor: string | null, limit: number): Promise<{ keys: string[]; next: string | null }> {
    const m = cursor === null ? null : /^o:(\d{1,9})$/.exec(cursor);
    if (cursor !== null && !m) throw new Error('CAMPAIGN_KV_CURSOR_INVALID');
    const offset = m ? Number(m[1]) : 0;
    const distinct: string[] = []; let platform: string | null = null; let last = '';
    for (let page = 0; ; page++) {
      if (page >= MAX_LIST_PAGES) throw new Error('CAMPAIGN_KV_LIST_SCAN_BUDGET_EXCEEDED');
      const p = await kv.list(prefix, platform, LIST_PAGE_SIZE);
      for (const k of p.keys) {
        const at = k.lastIndexOf(SLOT_SEP);
        if (at < 0) continue;
        const head = k.slice(0, at);
        if (head !== last) { distinct.push(head); last = head; }
      }
      platform = p.nextCursor;
      if (!platform || distinct.length > offset + limit) break;
    }
    const keys = distinct.slice(offset, offset + limit);
    const more = distinct.length > offset + limit;
    return { keys, next: more ? `o:${offset + limit}` : null };
  }

  return {
    async get(key) {
      if (isHeadKey(key)) { const l = await latest(key); return l === null ? null : l.value; }
      return asString(await kv.get(key));
    },
    async createIfAbsent(key, value) {
      return createOnly(isHeadKey(key) ? slotKey(key, 1) : key, value);
    },
    async compareAndSet(key, expected, next) {
      if (!isHeadKey(key)) throw new Error('CAMPAIGN_KV_CAS_ONLY_FOR_HEAD_KEYS');
      const cur = await latest(key);
      if (expected === null) { if (cur !== null) return false; return createOnly(slotKey(key, 1), next); }
      if (cur === null || cur.value !== expected) return false;
      return createOnly(slotKey(key, cur.n + 1), next);
    },
    async listKeys(prefix, cursor, limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('CAMPAIGN_KV_LIMIT_INVALID');
      if (prefix.startsWith(KEY_FAMILIES.LINEAGE_HEAD.prefix)) return logicalHeads(prefix, cursor, limit);
      const p = await kv.list(prefix, cursor, Math.min(limit, LIST_PAGE_SIZE));
      return { keys: p.keys, next: p.nextCursor };
    },
  };
}
