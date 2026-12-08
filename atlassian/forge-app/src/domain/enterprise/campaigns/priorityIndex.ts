/**
 * Campaign priority index (R76): an INCREMENTALLY MAINTAINED, create-only sidecar of the ordering facts of every review item of a campaign, so the remediation list can order and paginate a
 * campaign without reading every item record (about 2 storage reads per item before this index).
 *
 * WRITE PATH: `materializeItems` (the only place review items are created) writes one shard per FULL 25-item aligned chunk, in the same call that creates those items. Item records are immutable in the
 * fields the index holds (a later revision only changes `seq` and `assignment`), so the index never goes stale. Shards are create-only and deterministic (same items => same bytes).
 * READ PATH: `parseShard` accepts a shard only when it is for this campaign, this item set hash and EXACTLY the expected ids in order; anything else (absent, corrupt, mismatched, a campaign created
 * before this index existed) is treated as "no index for that chunk" and the reader falls back to the item records. The index is a cache of ordering facts, never evidence: the page's rows are
 * always hydrated from the real item records. No customer setting exists or is needed.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import { KEY_FAMILIES } from '../storageKeys';
import type { ListIndexEntry } from '../remediationDiscovery/types';

export const PRIORITY_SHARD_SIZE = 25;
export const PRIORITY_SHARD_SCHEMA = 1 as const;

/** Exposure rank by item type (ordering hint only, never a risk claim). */
export const ITEM_EXPOSURE: Readonly<Record<string, number>> = Object.freeze({ PROJECT_PUBLIC_BROWSE: 4, PROJECT_ANY_LOGGED_IN_BROWSE: 3, SITE_ADMIN_GROUPS: 3, PROJECT_DIRECT_USER_GRANTS: 2, PROJECT_GROUP_GRANT: 1, PROJECT_ROLE_GRANT: 1 });
/** Severity hint for grant-derived item types that carry no stored severity (a FINDING_ON_PROJECT item carries the stored evidence severity). */
export const ITEM_TYPE_SEVERITY: Readonly<Record<string, string>> = Object.freeze({ PROJECT_PUBLIC_BROWSE: 'HIGH', PROJECT_ANY_LOGGED_IN_BROWSE: 'HIGH', SITE_ADMIN_GROUPS: 'HIGH' });

/** Finding identity of a review item: the finding id for FINDING_ON_PROJECT, otherwise the item key with ':' replaced by '.' (unique, ID-safe). */
export function findingIdOfItem(itemKey: string, itemType: string, support: { [k: string]: unknown }): string {
  if (itemType === 'FINDING_ON_PROJECT' && typeof support.findingId === 'string') return support.findingId;
  return itemKey.replace(/:/g, '.').slice(0, 64);
}

export interface PriorityItemFacts { readonly rootRecordId: string; readonly itemKey: string; readonly itemType: string; readonly projectId: string | null; readonly reviewable: boolean; readonly notReviewableReasons: readonly string[]; readonly evidenceSupport: { readonly [k: string]: unknown } }
export function priorityEntryOf(ip: PriorityItemFacts): ListIndexEntry {
  const severity = typeof ip.evidenceSupport.severity === 'string' ? ip.evidenceSupport.severity : ITEM_TYPE_SEVERITY[ip.itemType] ?? 'MEDIUM';
  return { reviewItemId: ip.rootRecordId, findingId: findingIdOfItem(ip.itemKey, ip.itemType, ip.evidenceSupport), projectId: ip.projectId ?? 'SITE', severity, exposure: ITEM_EXPOSURE[ip.itemType] ?? 0, reviewable: ip.reviewable, notReviewableReasons: [...ip.notReviewableReasons] };
}

export const priorityShardKey = (campaignId: string, chunk: number): string => {
  if (!/^cmp_[0-9a-f]{32}$/.test(campaignId) || !Number.isInteger(chunk) || chunk < 0 || chunk > 99_999) throw new Error('KEY_PART_INVALID');
  return `${KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix}${campaignId}:${String(chunk).padStart(5, '0')}`;
};
export const chunkOfIndex = (i: number): number => Math.floor(i / PRIORITY_SHARD_SIZE);

type Row = [string, string, string, string, number, 0 | 1, string[]];
export function buildShard(campaignId: string, itemSetHash: string, chunk: number, entries: readonly ListIndexEntry[]): string {
  const e: Row[] = entries.map((x) => [x.reviewItemId, x.findingId, x.projectId, x.severity, x.exposure, x.reviewable ? 1 : 0, [...x.notReviewableReasons]]);
  const body = { v: PRIORITY_SHARD_SCHEMA, c: campaignId, s: itemSetHash, k: chunk, e };
  return canonicalJson({ ...body, h: sha256Hex(canonicalJson(body)) });
}
/** The entries of a shard, or null when the shard is not exactly the expected one (never a partial or guessed result). */
export function parseShard(text: string | null, campaignId: string, itemSetHash: string, chunk: number, expectedIds: readonly string[]): ListIndexEntry[] | null {
  if (text === null) return null;
  try {
    const o = JSON.parse(text) as { v?: unknown; c?: unknown; s?: unknown; k?: unknown; e?: unknown; h?: unknown };
    if (!o || o.v !== PRIORITY_SHARD_SCHEMA || o.c !== campaignId || o.s !== itemSetHash || o.k !== chunk || !Array.isArray(o.e) || o.e.length !== expectedIds.length || typeof o.h !== 'string') return null;
    if (sha256Hex(canonicalJson({ v: o.v, c: o.c, s: o.s, k: o.k, e: o.e })) !== o.h) return null;
    const out: ListIndexEntry[] = [];
    for (let i = 0; i < expectedIds.length; i++) {
      const r = o.e[i] as unknown[];
      if (!Array.isArray(r) || r.length !== 7 || r[0] !== expectedIds[i] || typeof r[1] !== 'string' || typeof r[2] !== 'string' || typeof r[3] !== 'string' || !Number.isInteger(r[4]) || (r[5] !== 0 && r[5] !== 1) || !Array.isArray(r[6]) || !r[6].every((x) => typeof x === 'string')) return null;
      out.push({ reviewItemId: r[0], findingId: r[1], projectId: r[2], severity: r[3], exposure: r[4] as number, reviewable: r[5] === 1, notReviewableReasons: r[6] as string[] });
    }
    return out;
  } catch { return null; }
}
