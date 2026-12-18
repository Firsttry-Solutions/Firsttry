/**
 * Campaign priority index (R76): an INCREMENTALLY MAINTAINED, create-only sidecar of the ordering facts of every review item of a campaign, so the remediation list can order and paginate a
 * campaign without reading every item record (about 2 storage reads per item before this index).
 *
 * WRITE PATH: `materializeItems` (the only place review items are created) writes one shard per FULL 25-item aligned chunk, in the same call that creates those items. Item records are immutable in the
 * fields the index holds (a later revision only changes `seq` and `assignment`), so the index never goes stale. Shards are create-only and deterministic (same items => same bytes).
 * READ PATH: the index is used ONLY for a campaign whose MANIFEST (`cpx:<campaign>:manifest`, written LAST, after every shard was verified) is valid for this campaign, item set hash and item count. Inside such
 * a campaign `parseShard` still accepts a shard only when it is for this campaign, this item set hash and EXACTLY the expected ids in order; a chunk that fails falls back to its item records. A campaign
 * without a valid manifest (created before the index, partially backfilled, interrupted) is read entirely from the item records: never a partial index, never a mixed ordering. The index is a cache of
 * ordering facts, never evidence: the page's rows are always hydrated from the real item records. No customer setting exists or is needed.
 *
 * BACKFILL / REPAIR (R76c): `reconcileCampaignIndex` is the one idempotent routine (called by the materialiser for a fresh campaign and by the pump step for older ones). It is READ-ONLY on every evidence
 * and item record; it reads each expected shard by its deterministic key (never by listing: listings are eventually consistent), rebuilds a missing / corrupt / mismatching shard from the item records,
 * and writes the manifest last. Re-running on a sealed campaign writes nothing.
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
export const priorityManifestKey = (campaignId: string): string => {
  if (!/^cmp_[0-9a-f]{32}$/.test(campaignId)) throw new Error('KEY_PART_INVALID');
  return `${KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix}${campaignId}:manifest`;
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
  return verifyShard(text, campaignId, itemSetHash, chunk, expectedIds)?.entries ?? null;
}
/** As `parseShard`, with the shard's own integrity hash (bound into the manifest digest). */
export type ShardOutcome = { ok: true; entries: ListIndexEntry[]; hash: string } | { ok: false; code: 'SHARD_ABSENT' | 'SHARD_UNPARSEABLE' | 'SHARD_INVALID' };
/** Structured form: why a shard is not usable (absent / unparseable / does not match its campaign, item set, chunk or hash). */
export function verifyShardOutcome(text: string | null, campaignId: string, itemSetHash: string, chunk: number, expectedIds: readonly string[]): ShardOutcome {
  if (text === null) return { ok: false, code: 'SHARD_ABSENT' };
  try {
    const o = JSON.parse(text) as { v?: unknown; c?: unknown; s?: unknown; k?: unknown; e?: unknown; h?: unknown };
    if (!o || o.v !== PRIORITY_SHARD_SCHEMA || o.c !== campaignId || o.s !== itemSetHash || o.k !== chunk || !Array.isArray(o.e) || o.e.length !== expectedIds.length || typeof o.h !== 'string') return { ok: false, code: 'SHARD_INVALID' };
    if (sha256Hex(canonicalJson({ v: o.v, c: o.c, s: o.s, k: o.k, e: o.e })) !== o.h) return { ok: false, code: 'SHARD_INVALID' };
    const out: ListIndexEntry[] = [];
    for (let i = 0; i < expectedIds.length; i++) {
      const r = o.e[i] as unknown[];
      if (!Array.isArray(r) || r.length !== 7 || r[0] !== expectedIds[i] || typeof r[1] !== 'string' || typeof r[2] !== 'string' || !(isSeverity(r[3]) || r[3] === UNKNOWN_SEVERITY) || !Number.isInteger(r[4]) || (r[5] !== 0 && r[5] !== 1) || !Array.isArray(r[6]) || !r[6].every((x) => typeof x === 'string')) return { ok: false, code: 'SHARD_INVALID' };
      out.push({ reviewItemId: r[0], findingId: r[1], projectId: r[2], severity: r[3], exposure: r[4] as number, reviewable: r[5] === 1, notReviewableReasons: r[6] as string[] });
    }
    return { ok: true, entries: out, hash: o.h };
  } catch { return { ok: false, code: 'SHARD_UNPARSEABLE' }; }
}
export function verifyShard(text: string | null, campaignId: string, itemSetHash: string, chunk: number, expectedIds: readonly string[]): { entries: ListIndexEntry[]; hash: string } | null {
  const o = verifyShardOutcome(text, campaignId, itemSetHash, chunk, expectedIds);
  return o.ok ? { entries: o.entries, hash: o.hash } : null;
}

// ---- manifest (the verified-complete marker, written last) --------------------------------------------------------------------------------------------

export const PRIORITY_MANIFEST_SCHEMA = 1 as const;
/** Digest over the ordered item ids and the ordered shard hashes: any later shard or item-set change makes the manifest not match. */
export const indexDigest = (itemRecordIds: readonly string[], shardHashes: readonly string[]): string => sha256Hex(canonicalJson({ i: itemRecordIds, h: shardHashes }));
export function buildManifest(campaignId: string, itemSetHash: string, itemRecordIds: readonly string[], shardHashes: readonly string[]): string {
  const body = { v: PRIORITY_MANIFEST_SCHEMA, c: campaignId, s: itemSetHash, n: itemRecordIds.length, k: shardHashes.length, d: indexDigest(itemRecordIds, shardHashes) };
  return canonicalJson({ ...body, h: sha256Hex(canonicalJson(body)) });
}
/** The manifest digest when `text` is a valid manifest for exactly this campaign, item set and item count, else null. */
export function parseManifest(text: string | null, campaignId: string, itemSetHash: string, itemCount: number): string | null {
  if (text === null) return null;
  try {
    const o = JSON.parse(text) as { v?: unknown; c?: unknown; s?: unknown; n?: unknown; k?: unknown; d?: unknown; h?: unknown };
    if (!o || o.v !== PRIORITY_MANIFEST_SCHEMA || o.c !== campaignId || o.s !== itemSetHash || o.n !== itemCount || o.k !== Math.ceil(itemCount / PRIORITY_SHARD_SIZE) || typeof o.d !== 'string' || typeof o.h !== 'string') return null;
    return sha256Hex(canonicalJson({ v: o.v, c: o.c, s: o.s, n: o.n, k: o.k, d: o.d })) === o.h ? o.d : null;
  } catch { return null; }
}

// ---- reconcile: verify, backfill, repair, seal ---------------------------------------------------------------------------------------------------------

export interface IndexPorts {
  /** Direct key read (never a listing). */
  read(key: string): Promise<string | null>;
  /** CREATE: only when absent (false = it existed). OVERWRITE: replace a present but invalid derived record (a cache, never evidence). */
  write(key: string, text: string, mode: 'CREATE' | 'OVERWRITE'): Promise<boolean>;
  /** The ordering facts of one item from its record (read-only), or null when the record is missing. A corrupt record throws. */
  entryOf(itemRecordId: string): Promise<ListIndexEntry | null>;
  /** Asked immediately before every write; false stops the run (deletion in progress). */
  mayWrite(): Promise<boolean>;
}
export interface ReconcileBudget { /** Shards that may be (re)built from item records in this call (0 = verify and seal only). */ builds: number; /** Shard reads (verification) allowed. */ reads: number; /** Overwrite of a present invalid record allowed (false for the create-only materialiser path). */ overwrite: boolean }
export type ReconcileStatus = 'SEALED' | 'ALREADY_SEALED' | 'BUDGET' | 'STOPPED' | 'NOT_BUILDABLE' | 'NEEDS_REPAIR';
export interface ReconcileResult { status: ReconcileStatus; detail: string | null; readShards: number; builtShards: number; writtenKeys: number }
export interface IndexTarget { readonly campaignId: string; readonly itemSetHash: string; readonly itemRecordIds: readonly string[] }

export async function reconcileCampaignIndex(ports: IndexPorts, t: IndexTarget, b: ReconcileBudget): Promise<ReconcileResult> {
  const r: ReconcileResult = { status: 'SEALED', detail: null, readShards: 0, builtShards: 0, writtenKeys: 0 };
  const ids = t.itemRecordIds; const chunks = Math.ceil(ids.length / PRIORITY_SHARD_SIZE);
  if (ids.length === 0) { r.status = 'NOT_BUILDABLE'; r.detail = 'NO_ITEMS'; return r; }
  if (new Set(ids).size !== ids.length) { r.status = 'NOT_BUILDABLE'; r.detail = 'DUPLICATE_ITEM_IDS'; return r; }
  const hashes: string[] = []; let rebuilt = 0;
  for (let k = 0; k < chunks; k++) {
    const want = ids.slice(k * PRIORITY_SHARD_SIZE, (k + 1) * PRIORITY_SHARD_SIZE); const key = priorityShardKey(t.campaignId, k);
    if (r.readShards >= b.reads) { r.status = 'BUDGET'; r.detail = 'READ_BUDGET'; return r; }
    const text = await ports.read(key); r.readShards++;
    const ok = verifyShard(text, t.campaignId, t.itemSetHash, k, want);
    if (ok) { hashes.push(ok.hash); continue; }
    // missing or invalid: rebuilt from the item records, never trusted
    if (text !== null && !b.overwrite) { r.status = 'NEEDS_REPAIR'; r.detail = 'SHARD_INVALID'; return r; }
    if (r.builtShards >= b.builds) { r.status = b.builds === 0 ? 'NEEDS_REPAIR' : 'BUDGET'; r.detail = b.builds === 0 ? 'SHARD_ABSENT' : 'BUILD_BUDGET'; return r; }
    const entries: ListIndexEntry[] = [];
    for (const id of want) { const e = await ports.entryOf(id); if (e === null) { r.status = 'NOT_BUILDABLE'; r.detail = 'ITEM_RECORD_MISSING'; return r; } if (e.reviewItemId !== id) { r.status = 'NOT_BUILDABLE'; r.detail = 'ITEM_ID_MISMATCH'; return r; } entries.push(e); }
    const built = buildShard(t.campaignId, t.itemSetHash, k, entries);
    if (!(await ports.mayWrite())) { r.status = 'STOPPED'; r.detail = 'WRITE_NOT_ALLOWED'; return r; }
    const created = await ports.write(key, built, text === null ? 'CREATE' : 'OVERWRITE'); r.builtShards++; if (created) r.writtenKeys++;
    if (!created) {   // a concurrent writer created it first: it must verify (same deterministic bytes), else repair on the next run
      const again = verifyShard(await ports.read(key), t.campaignId, t.itemSetHash, k, want);
      if (!again) { r.status = 'NEEDS_REPAIR'; r.detail = 'SHARD_RACE'; return r; }
      hashes.push(again.hash); continue;
    }
    hashes.push(verifyShard(built, t.campaignId, t.itemSetHash, k, want)!.hash); rebuilt++;
  }
  const mKey = priorityManifestKey(t.campaignId); const mText = await ports.read(mKey);
  const digest = indexDigest(ids, hashes);
  if (mText !== null && parseManifest(mText, t.campaignId, t.itemSetHash, ids.length) === digest) { r.status = rebuilt === 0 ? 'ALREADY_SEALED' : 'SEALED'; return r; }
  if (mText !== null && !b.overwrite) { r.status = 'NEEDS_REPAIR'; r.detail = 'MANIFEST_INVALID'; return r; }
  if (!(await ports.mayWrite())) { r.status = 'STOPPED'; r.detail = 'WRITE_NOT_ALLOWED'; return r; }
  if (await ports.write(mKey, buildManifest(t.campaignId, t.itemSetHash, ids, hashes), mText === null ? 'CREATE' : 'OVERWRITE')) r.writtenKeys++;
  r.status = 'SEALED'; return r;
}
