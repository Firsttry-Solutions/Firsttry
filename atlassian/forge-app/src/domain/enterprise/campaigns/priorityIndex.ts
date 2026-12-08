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
import { classifySeverity, isSeverity, UNKNOWN_SEVERITY } from '../severity';
import { KEY_FAMILIES } from '../storageKeys';
import type { ListIndexEntry } from '../remediationDiscovery/types';

export const PRIORITY_SHARD_SIZE = 25;
export const PRIORITY_SHARD_SCHEMA = 1 as const;

/** Exposure rank by item type (ordering hint only, never a risk claim). */
export const ITEM_EXPOSURE: Readonly<Record<string, number>> = Object.freeze({ PROJECT_PUBLIC_BROWSE: 4, PROJECT_ANY_LOGGED_IN_BROWSE: 3, SITE_ADMIN_GROUPS: 3, PROJECT_DIRECT_USER_GRANTS: 2, PROJECT_GROUP_GRANT: 1, PROJECT_ROLE_GRANT: 1 });
/**
 * R76c. Severity of grant-derived item types (a FINDING_ON_PROJECT item carries the stored evidence severity). CURRENT classification, aligned with the rule catalogue
 * (PUBLIC_PROJECT_ACCESS HIGH, ANY_LOGGED_IN_BROWSE MEDIUM; see docs/enterprise/SEVERITY_COVERAGE.md). It is STAMPED into every NEW item (`assessedSeverity`), so later edits of this table never change a stored item.
 * Remediation ORDER is a separate concern: (severity rank, exposure rank, finding id, item id); the exposure rank (ITEM_EXPOSURE) is the priority tiebreaker, severity is not overloaded.
 */
export const ITEM_TYPE_SEVERITY: Readonly<Record<string, string>> = Object.freeze({ PROJECT_PUBLIC_BROWSE: 'HIGH', PROJECT_ANY_LOGGED_IN_BROWSE: 'MEDIUM', SITE_ADMIN_GROUPS: 'HIGH' });
/** FROZEN. Items created before R76c carry no stored severity and keep the classification they were assessed with (ANY_LOGGED_IN was HIGH). Never edit. */
export const LEGACY_ITEM_TYPE_SEVERITY: Readonly<Record<string, string>> = Object.freeze({ PROJECT_PUBLIC_BROWSE: 'HIGH', PROJECT_ANY_LOGGED_IN_BROWSE: 'HIGH', SITE_ADMIN_GROUPS: 'HIGH' });
/** The severity to stamp on a NEW item of this type (undefined: the item type has no catalogue severity; FINDING_ON_PROJECT carries its own in evidenceSupport). */
export const assessedSeverityOfNewItem = (itemType: string): string | undefined => ITEM_TYPE_SEVERITY[itemType];

/** Finding identity of a review item: the finding id for FINDING_ON_PROJECT, otherwise the item key with ':' replaced by '.' (unique, ID-safe). */
export function findingIdOfItem(itemKey: string, itemType: string, support: { [k: string]: unknown }): string {
  if (itemType === 'FINDING_ON_PROJECT' && typeof support.findingId === 'string') return support.findingId;
  return itemKey.replace(/:/g, '.').slice(0, 64);
}

export interface PriorityItemFacts { readonly rootRecordId: string; readonly itemKey: string; readonly itemType: string; readonly projectId: string | null; readonly reviewable: boolean; readonly notReviewableReasons: readonly string[]; readonly evidenceSupport: { readonly [k: string]: unknown }; readonly assessedSeverity?: string }
export function priorityEntryOf(ip: PriorityItemFacts): ListIndexEntry {
  // stored finding severity, else the severity stamped on the item, else the FROZEN legacy table (pre-R76c items), else the legacy MEDIUM default (an ordering default, not an assessment).
  // A present but invalid value is the explicit UNKNOWN_SEVERITY marker (never INFO, never silently replaced).
  const stored = ip.evidenceSupport.severity !== undefined ? ip.evidenceSupport.severity : ip.assessedSeverity !== undefined ? ip.assessedSeverity : (LEGACY_ITEM_TYPE_SEVERITY[ip.itemType] ?? 'MEDIUM');
  const severity: string = classifySeverity(stored);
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
      if (!Array.isArray(r) || r.length !== 7 || r[0] !== expectedIds[i] || typeof r[1] !== 'string' || typeof r[2] !== 'string' || !(isSeverity(r[3]) || r[3] === UNKNOWN_SEVERITY) || !Number.isInteger(r[4]) || (r[5] !== 0 && r[5] !== 1) || !Array.isArray(r[6]) || !r[6].every((x) => typeof x === 'string')) return null;
      out.push({ reviewItemId: r[0], findingId: r[1], projectId: r[2], severity: r[3], exposure: r[4] as number, reviewable: r[5] === 1, notReviewableReasons: r[6] as string[] });
    }
    return out;
  } catch { return null; }
}
