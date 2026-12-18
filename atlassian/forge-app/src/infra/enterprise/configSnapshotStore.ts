/**
 * Durable store for verified configuration snapshots over the enterprise KvStore (R77, owner decision 3), plus the read-only source that adapts the saved `ft_collectExtendedDatasets_v1` results.
 * No Forge import: the KvStore is injected (forgeKvsAdapter in production, a fake in tests). FLAG DEFAULT OFF (`ENTERPRISE_SNAPSHOT_COLLECTOR` exact 'true'): with the flag off no key is read or written.
 * Storage family CONFIG_SNAPSHOT (prefix ft:gov:v1:csnp:, raw-evidence 90-day TTL on EVERY key, registered in the key, retention, erasure/export/cost and privacy-assessment registries). Keys are tenant-scoped:
 * `<prefix><first 16 hex of the tenant scope digest>:<snapshotId>:h` for the signed header, `...:m` for the payload MANIFEST and `...:c:<index>` for each payload CHUNK (a ref itself is never put into a key).
 * Every write is create-only (`failIfExists`): a snapshot id, a chunk, a manifest or a header is never overwritten. The header is the LAST write of a collection (see snapshotCollector.ts), so a header implies its manifest and chunks.
 * PAYLOADS ARE CHUNKED (snapshotPayloadChunks.ts, the shared chunk engine, at most 192 KiB per value, guarded here again before every write). Integrity on read (`readBack`, which `getPayload` uses): the header's own digest, the manifest digest
 * SEALED in the header, every chunk's byte length and sha256, the dataset hash, every item's descriptor digest, and finally the descriptor digest SEALED in the signed header per object. Anything that fails is reported (typed code) and never returned.
 * RETENTION: every key carries the raw-evidence 90-day TTL, and the store ALSO enforces it itself: `readBack` refuses a snapshot older than the ceiling (SNAPSHOT_BEYOND_RETENTION_CEILING) and `purgeExpired` deletes every key of such a snapshot
 * (a TTL that the platform did not honour is not retention). A tenant holds at most MAX_STORED_SNAPSHOTS snapshots (the collector refuses a further one with SNAPSHOT_STORE_QUOTA_REACHED instead of growing without bound).
 * QUOTA AND ORPHANS (R77 1e hardening): a collection first CLAIMS a quota slot (`...:q:<NN>`, create-only, snapshot id and start time only) with `reserveSlot`; the claim is atomic only as far as the platform's create-only (`failIfExists`) write is
 * (UNVERIFIED against real Forge storage, see docs 1e), so two concurrent collections cannot both take the last slot (the former list-then-write check admitted both). A failed collection calls `discard` (deletes its unpublished chunks and manifest, then its slot,
 * and NEVER a snapshot whose header exists). If the invocation dies instead, the slot is the durable intent record: `purgeExpired` (run first by every collection) reaps the unreferenced chunks and the slot of a snapshot that has no header once
 * SNAPSHOT_ORPHAN_GRACE_MS has passed (far above the 25 s invocation limit, so an in-flight collection is never reaped). Until then the orphan keeps its slot (it counts against the quota, never silently over it).
 * Stored data: configuration descriptors (ids, names, counts) only. No person data, no membership, no customer identifier: the collector quarantines any object that holds one before it reaches this store, and this store
 * re-checks every payload and header for person data on write and refuses it (defence in depth).
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { configSnapshotChunkKey, configSnapshotHeaderKey, configSnapshotIndexKey, configSnapshotIndexPrefix, configSnapshotKeyPrefix, configSnapshotManifestKey, configSnapshotSlotKey, configSnapshotSlotPrefix, extendedDatasetKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { byteLength, parseUtcIso } from '../../domain/enterprise/canonical';
import { CHUNK_BYTE_BUDGET } from '../../domain/enterprise/shardedEvidence';
import { KVS_VALUE_BUDGET_BYTES } from '../../domain/enterprise/valueBudget';
import { EXTENDED_DATASET_IDS, type ExtendedResult } from '../../domain/enterprise/inventory/extendedDatasets';
import { SNAPSHOT_MAX_AGE_CEILING_MS, parseRecord, snapshotDigestOf, snapshotPersonDataIn, type SnapshotBody, type SnapshotRecord, type SnapshotStorePort } from '../../domain/enterprise/writes/snapshotProvenance';
import { verifyPayloadChunks, type PayloadManifest, type VerifiedPayloads } from '../../domain/enterprise/writes/snapshotPayloadChunks';
import { SNAPSHOT_COLLECTOR_FLAG, sourceDatasetOfExtended, type SinkResult, type SnapshotSinkPort, type SnapshotSourcePort } from '../../domain/enterprise/writes/snapshotCollector';
import type { PortOutcome } from '../../domain/enterprise/writes/writePort';
import { isAlreadyExists } from '../kvlock';

const scope16 = (scope: string): string => scope.slice(0, 16);
const SNAP_ID = /^snap_[0-9a-f]{8,64}$/;   // the ONLY shape of a snapshot id that may reach a key (a bare `i` or `q` would alias the listing or quota key space)
const storedBytes = (v: unknown): number => { const j = JSON.stringify(v); return j === undefined ? Number.POSITIVE_INFINITY : byteLength(j); };   // the platform measures the SERIALISED value
const INDEX_SCHEMA = 'ft.configSnapshotIndex@1';
export const configSnapshotStoreEnabled = (env: Readonly<Record<string, string | undefined>>): boolean => env[SNAPSHOT_COLLECTOR_FLAG] === 'true';

export interface SnapshotListEntry { readonly snapshotId: string; readonly collectedAtUtc: string; readonly digest: string; readonly provenance: 'SIGNED' | 'UNSIGNED_COMPARISON_ONLY' }
export interface SnapshotListing { readonly status: 'OK' | 'ERROR' | 'DISABLED'; readonly entries: readonly SnapshotListEntry[]; readonly invalid: number; readonly truncated: boolean }
export const MAX_LISTED_SNAPSHOTS = 50;
/** Retention quota: stored snapshots per installation (every one costs up to SNAPSHOT_MAX_PAYLOAD_CHUNKS values). */
export const MAX_STORED_SNAPSHOTS = 30;
/** An unpublished snapshot (slot held, no header) is reaped only after this long: far above the 25 s Forge UI invocation limit (docs/enterprise/WRITE_CAPABILITY_CONFIG_RESTORE_R77.md 1e). */
export const SNAPSHOT_ORPHAN_GRACE_MS = 60 * 60 * 1000;
const SLOT_SCHEMA = 'ft.configSnapshotSlot@1';
export type SlotClaim = { readonly status: 'CLAIMED'; readonly slot: number } | { readonly status: 'QUOTA_REACHED'; readonly used: number } | { readonly status: 'ID_IN_USE' } | { readonly status: 'ERROR' };
export interface DiscardResult { readonly status: 'DISCARDED' | 'PUBLISHED_KEPT' | 'ERROR' | 'DISABLED'; readonly deletedKeys: number }
export type ReadBack = { readonly ok: true; readonly header: SnapshotRecord; readonly payloads: VerifiedPayloads } | { readonly ok: false; readonly code: string; readonly detail?: string };
export interface PurgeResult { readonly status: 'OK' | 'ERROR' | 'DISABLED'; readonly deletedSnapshots: number; readonly deletedKeys: number; readonly remaining: number; /** unpublished snapshots (no header, past the grace period) whose chunks, manifest and slot were reaped */ readonly orphanSnapshots: number; readonly orphanKeys: number }
export interface RotateOptions { /** keep at most this many listed snapshots (the newest ones) */ readonly keep: number; /** snapshots younger than this are never rotated out (recovery points stay selectable) */ readonly minAgeMs: number; /** never rotated out: e.g. the newest SIGNED snapshot */ readonly protectIds: ReadonlySet<string> }
export interface RotateResult { readonly status: 'OK' | 'ERROR' | 'DISABLED'; readonly rotated: number; readonly deletedKeys: number; readonly kept: number; /** snapshots over the target that could not be removed because they are protected or too young */ readonly protectedOverTarget: number }
export interface ConfigSnapshotStore extends SnapshotStorePort, SnapshotSinkPort {
  list(scope: string): Promise<SnapshotListing>;
  /** number of snapshots written by this store instance whose listing entry could not be written (they stay loadable by id) */ unlistedSnapshots(): number;
  /** Loads the header, manifest and EVERY chunk of one snapshot and verifies all of it (see the module comment). Never partial. With `deadlineMs` (on the injected clock) a read that cannot finish in time is refused SNAPSHOT_PAYLOAD_READ_DEADLINE, never returned half-read. */ readBack(scope: string, snapshotId: string, nowMs: number, deadlineMs?: number): Promise<ReadBack>;
  /** Deletes every key of every snapshot older than the retention ceiling, then reaps orphans (see the module comment). Idempotent, bounded. */ purgeExpired(scope: string, nowMs: number): Promise<PurgeResult>;
  /** ROTATION for repeated scheduled backups: removes the OLDEST listed snapshots beyond `keep`, never a protected one and never one younger than `minAgeMs`; deletes the same keys retention deletes (chunks, manifest, header, slot, listing entry). Idempotent. Quota is never silently exceeded: if nothing can be removed the caller still sees QUOTA_REACHED. */ rotate(scope: string, opts: RotateOptions, nowMs: number): Promise<RotateResult>;
  /** Atomically (create-only) claims one of MAX_STORED_SNAPSHOTS quota slots for `snapshotId` BEFORE any payload is written. */ reserveSlot(scope: string, snapshotId: string, nowMs: number): Promise<SlotClaim>;
  /** Rolls back an UNPUBLISHED collection: its chunks, manifest and slot. A snapshot whose header exists is never touched (PUBLISHED_KEPT). */ discard(scope: string, snapshotId: string): Promise<DiscardResult>;
}
/** `nowMs` is the injected clock (the call's); `getPayload` (the restore path's read) uses it for the retention check. Without a clock every snapshot reads as beyond retention (fail closed). */
export function createKvConfigSnapshotStore(kv: KvStore, enabled: boolean, clockMs: () => number = () => Number.MAX_SAFE_INTEGER): ConfigSnapshotStore {
  const ttl = ttlFor('CONFIG_SNAPSHOT'); let indexFailures = 0;
  const cache = new Map<string, ReadBack>();   // verified read-backs of THIS store instance (one invocation); a failure is never cached
  async function createOnly(key: string, value: unknown): Promise<SinkResult> {
    try { await kv.set(key, value, { ttl, failIfExists: true }); return 'CREATED'; } catch (e) { return isAlreadyExists(e) ? 'EXISTS' : 'ERROR'; }
  }
  const fail = (code: string, detail?: string): ReadBack => (detail === undefined ? { ok: false, code } : { ok: false, code, detail });

  async function readBack(scope: string, snapshotId: string, nowMs: number, deadlineMs?: number): Promise<ReadBack> {
    if (!enabled) return fail('SNAPSHOT_STORE_DISABLED');
    if (typeof snapshotId !== 'string' || !SNAP_ID.test(snapshotId)) return fail('SNAPSHOT_ID_INVALID');
    const ck = `${scope}:${snapshotId}`; const hit = cache.get(ck); if (hit && hit.ok) return expiredCheck(hit);
    let raw: unknown; try { raw = await kv.get(configSnapshotHeaderKey(scope16(scope), snapshotId)); } catch { return fail('SNAPSHOT_STORE_UNAVAILABLE', 'HEADER'); }
    if (raw === undefined || raw === null) return fail('SNAPSHOT_NOT_FOUND');
    const parsed = parseRecord(raw); if ('code' in parsed) return fail(parsed.code, parsed.detail);
    const header = parsed.rec;
    if (header.snapshotId !== snapshotId) return fail('SNAPSHOT_ID_MISMATCH');
    if (header.tenantScope !== scope) return fail('SNAPSHOT_CROSS_TENANT');
    { const { digest, signature, ...body } = header; void signature; if (snapshotDigestOf(body as SnapshotBody) !== digest) return fail('SNAPSHOT_DIGEST_MISMATCH', 'STORED_CONTENT'); }
    const at = parseUtcIso(header.collectedAtUtc) as number;
    if (nowMs - at > SNAPSHOT_MAX_AGE_CEILING_MS) return fail('SNAPSHOT_BEYOND_RETENTION_CEILING');   // retention is enforced here, not only by the platform TTL
    const sealed = header.payloadManifest; if (sealed === undefined) return fail('SNAPSHOT_PAYLOAD_MANIFEST_MISSING', 'HEADER_HAS_NO_PAYLOAD_MANIFEST');
    let manifest: unknown; try { manifest = await kv.get(configSnapshotManifestKey(scope16(scope), snapshotId)); } catch { return fail('SNAPSHOT_STORE_UNAVAILABLE', 'MANIFEST'); }
    const texts: (string | null)[] = [];
    try { for (let i = 0; i < sealed.chunkCount && i < 64; i += 1) { if (deadlineMs !== undefined && clockMs() >= deadlineMs) return fail('SNAPSHOT_PAYLOAD_READ_DEADLINE', `CHUNK_${i}_OF_${sealed.chunkCount}`); const v = await kv.get(configSnapshotChunkKey(scope16(scope), snapshotId, i)); texts.push(typeof v === 'string' ? v : v === undefined || v === null ? null : JSON.stringify(v)); } } catch { return fail('SNAPSHOT_STORE_UNAVAILABLE', 'CHUNK'); }
    const v = verifyPayloadChunks(header, manifest, texts); if ('code' in v) return fail(v.code, v.detail);
    const ok: ReadBack = { ok: true, header, payloads: v.payloads }; cache.set(ck, ok); return ok;
    function expiredCheck(r: Extract<ReadBack, { ok: true }>): ReadBack { return nowMs - (parseUtcIso(r.header.collectedAtUtc) as number) > SNAPSHOT_MAX_AGE_CEILING_MS ? fail('SNAPSHOT_BEYOND_RETENTION_CEILING') : r; }
  }

  async function keysUnder(prefix: string): Promise<string[]> { const out: string[] = []; let cursor: string | null = null; do { const pg = await kv.list(prefix, cursor, 50); out.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && out.length <= 500); return out; }

  type SlotRec = { readonly slot: number; readonly key: string; readonly snapshotId: string | null; readonly startedAt: number | null };
  /** Every quota slot of a scope with its parsed content (an unreadable value keeps the slot OCCUPIED with snapshotId null: fail closed, never deleted by guesswork). */
  async function loadSlots(s16: string): Promise<SlotRec[]> {
    const out: SlotRec[] = [];
    for (const key of await keysUnder(configSnapshotSlotPrefix(s16))) {
      const slot = Number(key.slice(configSnapshotSlotPrefix(s16).length)); if (!Number.isSafeInteger(slot)) continue;
      const v = await kv.get(key) as { schema?: unknown; snapshotId?: unknown; startedAtUtc?: unknown } | null | undefined;
      const id = v && v.schema === SLOT_SCHEMA && typeof v.snapshotId === 'string' && /^snap_[0-9a-f]{8,64}$/.test(v.snapshotId) ? v.snapshotId : null; const at = id !== null && typeof v?.startedAtUtc === 'string' ? parseUtcIso(v.startedAtUtc) : null;
      out.push({ slot, key, snapshotId: at === null ? null : id, startedAt: at });
    }
    return out;
  }
  /** Deletes every key of one snapshot (header, manifest, chunks); returns how many. Throws on a storage failure (the caller then keeps the slot so the next sweep retries). */
  async function deleteSnapshotKeys(s16: string, snapshotId: string): Promise<number> { let n = 0; for (const dk of await keysUnder(configSnapshotKeyPrefix(s16, snapshotId))) { await kv.delete(dk); n += 1; } return n; }

  return {
    async reserveSlot(scope, snapshotId, nowMs): Promise<SlotClaim> {
      if (!enabled || !/^snap_[0-9a-f]{8,64}$/.test(snapshotId)) return { status: 'ERROR' };
      try {
        const s16 = scope16(scope); const held = await loadSlots(s16);
        if (held.some((h) => h.snapshotId === snapshotId)) return { status: 'ID_IN_USE' };   // a retry or a concurrent run of the same request never takes a second slot
        const taken = new Set(held.map((h) => h.slot));
        for (let n = 0; n < MAX_STORED_SNAPSHOTS; n += 1) {
          if (taken.has(n)) continue;
          const r = await createOnly(configSnapshotSlotKey(s16, n), { schema: SLOT_SCHEMA, snapshotId, startedAtUtc: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z') });
          if (r === 'CREATED') return { status: 'CLAIMED', slot: n };
          if (r === 'ERROR') return { status: 'ERROR' };
          const other = await kv.get(configSnapshotSlotKey(s16, n)) as { snapshotId?: unknown } | null | undefined;   // lost the race for this slot: to whom?
          if (other && other.snapshotId === snapshotId) return { status: 'ID_IN_USE' };
        }
        return { status: 'QUOTA_REACHED', used: Math.min(MAX_STORED_SNAPSHOTS, new Set([...taken]).size) };
      } catch { return { status: 'ERROR' }; }
    },
    async discard(scope, snapshotId): Promise<DiscardResult> {
      if (!enabled) return { status: 'DISABLED', deletedKeys: 0 };
      if (typeof snapshotId !== 'string' || !SNAP_ID.test(snapshotId)) return { status: 'ERROR', deletedKeys: 0 };   // never a prefix delete for an id that is not a snapshot id
      let deleted = 0;
      try {
        const s16 = scope16(scope);
        const h = await kv.get(configSnapshotHeaderKey(s16, snapshotId)); if (h !== undefined && h !== null) return { status: 'PUBLISHED_KEPT', deletedKeys: 0 };   // a published snapshot (header exists) is never rolled back
        deleted += await deleteSnapshotKeys(s16, snapshotId);
        for (const sl of await loadSlots(s16)) if (sl.snapshotId === snapshotId) { await kv.delete(sl.key); deleted += 1; }   // the slot goes LAST: while any payload key may remain, the slot stays so the sweep can retry
        return { status: 'DISCARDED', deletedKeys: deleted };
      } catch { return { status: 'ERROR', deletedKeys: deleted }; }
    },
    async get(scope, snapshotId): Promise<PortOutcome<unknown>> {
      if (!enabled) return { status: 'FORBIDDEN' };
      if (typeof snapshotId !== 'string' || !SNAP_ID.test(snapshotId)) return { status: 'NOT_FOUND' };
      try { const v = await kv.get(configSnapshotHeaderKey(scope16(scope), snapshotId)); return v === undefined || v === null ? { status: 'NOT_FOUND' } : { status: 'OK', value: v }; } catch { return { status: 'ERROR', transient: true }; }
    },
    /** One object's descriptor, served ONLY from a fully verified read-back of the snapshot's whole payload set (a chunk that fails verification serves nothing). */
    async getPayload(scope, snapshotId, ref): Promise<PortOutcome<unknown>> {
      if (!enabled) return { status: 'FORBIDDEN' };
      const rb = await readBack(scope, snapshotId, clockMs());
      if ('code' in rb) return rb.code === 'SNAPSHOT_NOT_FOUND' || rb.code === 'SNAPSHOT_PAYLOAD_MANIFEST_MISSING' || rb.code === 'SNAPSHOT_PAYLOAD_CHUNK_MISSING' ? { status: 'NOT_FOUND' } : { status: 'ERROR', transient: rb.code === 'SNAPSHOT_STORE_UNAVAILABLE', detail: rb.code };
      return rb.payloads.byRef.has(ref) ? { status: 'OK', value: { ref, descriptor: rb.payloads.byRef.get(ref) } } : { status: 'NOT_FOUND' };
    },
    readBack,
    async putChunk(scope, snapshotId, index, text): Promise<SinkResult> {
      if (!enabled) return 'ERROR';
      if (typeof text !== 'string' || byteLength(text) > CHUNK_BYTE_BUDGET || storedBytes(text) > KVS_VALUE_BUDGET_BYTES) return 'ERROR';   // value guard: never above the chunk budget, and never a text whose SERIALISED (escaped) form exceeds the 240 KiB platform limit
      let key: string; try { key = configSnapshotChunkKey(scope16(scope), snapshotId, index); } catch { return 'ERROR'; }
      return createOnly(key, text);
    },
    async putManifest(scope, snapshotId, manifest: PayloadManifest): Promise<SinkResult> {
      if (!enabled) return 'ERROR';
      if (manifest.snapshotId !== snapshotId || manifest.tenantScope !== scope || snapshotPersonDataIn(manifest) || storedBytes(manifest) > KVS_VALUE_BUDGET_BYTES) return 'ERROR';
      let key: string; try { key = configSnapshotManifestKey(scope16(scope), snapshotId); } catch { return 'ERROR'; }
      return createOnly(key, manifest);
    },
    async putHeader(scope, snapshotId, record: SnapshotRecord): Promise<SinkResult> {
      if (!enabled) return 'ERROR';
      if (record.snapshotId !== snapshotId || record.tenantScope !== scope || snapshotPersonDataIn(record) || storedBytes(record) > KVS_VALUE_BUDGET_BYTES) return 'ERROR';
      let key: string; try { key = configSnapshotHeaderKey(scope16(scope), snapshotId); } catch { return 'ERROR'; }
      const r = await createOnly(key, record);
      if (r === 'CREATED') {   // listing entry AFTER the header; best effort: a snapshot whose entry is missing is still loadable by id, only unlisted
        try { await kv.set(configSnapshotIndexKey(scope16(scope), snapshotId), { schema: INDEX_SCHEMA, snapshotId, collectedAtUtc: record.collectedAtUtc, digest: record.digest, provenance: record.signature ? 'SIGNED' : 'UNSIGNED_COMPARISON_ONLY' }, { ttl, failIfExists: true }); } catch { indexFailures += 1; }   // counted and reported (`unlistedSnapshots`), never changes the outcome of a stored snapshot
      }
      return r;
    },
    unlistedSnapshots: () => indexFailures,
    async purgeExpired(scope, nowMs): Promise<PurgeResult> {
      if (!enabled) return { status: 'DISABLED', deletedSnapshots: 0, deletedKeys: 0, remaining: 0, orphanSnapshots: 0, orphanKeys: 0 };
      let deletedSnapshots = 0, deletedKeys = 0, orphanSnapshots = 0, orphanKeys = 0, remaining = 0;
      try {
        const s16 = scope16(scope); const keys = await keysUnder(configSnapshotIndexPrefix(s16)); const slots = await loadSlots(s16); const indexed = new Set<string>(); const released = new Set<number>();
        for (const k of keys.slice(0, 200)) {
          const e = await kv.get(k) as { schema?: unknown; snapshotId?: unknown; collectedAtUtc?: unknown } | null;
          if (!e || typeof e !== 'object' || e.schema !== INDEX_SCHEMA) { remaining += 1; continue; }   // FAIL CLOSED: an entry of an unknown or newer index schema is neither interpreted nor deleted (nor are the snapshot keys it names); it ages out with its own TTL
          const at = e && typeof e.collectedAtUtc === 'string' ? parseUtcIso(e.collectedAtUtc) : null; const id = e && typeof e.snapshotId === 'string' ? e.snapshotId : null;
          if (at === null || id === null || !/^snap_[0-9a-f]{8,64}$/.test(id)) { remaining += 1; continue; }   // unreadable entry: never deleted by guesswork (it ages out with its TTL)
          if (nowMs - at <= SNAPSHOT_MAX_AGE_CEILING_MS) { remaining += 1; indexed.add(id); continue; }
          deletedKeys += await deleteSnapshotKeys(s16, id);
          for (const sl of slots) if (sl.snapshotId === id) { await kv.delete(sl.key); released.add(sl.slot); deletedKeys += 1; }   // the expired snapshot's quota slot is released with it
          await kv.delete(k); deletedKeys += 1; deletedSnapshots += 1;
        }
        // ORPHANS: a slot held for longer than the grace period by a snapshot that has no header was interrupted (or failed without a clean rollback). Its chunks and manifest were never published (the header is the last write): reap them, then the slot.
        for (const sl of slots) {
          if (sl.snapshotId === null || sl.startedAt === null || nowMs - sl.startedAt <= SNAPSHOT_ORPHAN_GRACE_MS || indexed.has(sl.snapshotId) || released.has(sl.slot)) continue;
          const h = await kv.get(configSnapshotHeaderKey(s16, sl.snapshotId)); if (h !== undefined && h !== null) continue;   // published (its listing entry is only missing or expired): keep
          const n = await deleteSnapshotKeys(s16, sl.snapshotId); await kv.delete(sl.key); orphanKeys += n + 1; orphanSnapshots += 1;
        }
        return { status: 'OK', deletedSnapshots, deletedKeys, remaining, orphanSnapshots, orphanKeys };
      } catch { return { status: 'ERROR', deletedSnapshots, deletedKeys, remaining: 0, orphanSnapshots, orphanKeys }; }
    },
    async rotate(scope, opts, nowMs): Promise<RotateResult> {
      if (!enabled) return { status: 'DISABLED', rotated: 0, deletedKeys: 0, kept: 0, protectedOverTarget: 0 };
      if (!Number.isInteger(opts.keep) || opts.keep < 1 || opts.keep > MAX_STORED_SNAPSHOTS || !Number.isFinite(opts.minAgeMs) || opts.minAgeMs < 0) return { status: 'ERROR', rotated: 0, deletedKeys: 0, kept: 0, protectedOverTarget: 0 };
      try {
        const s16 = scope16(scope); const keys = await keysUnder(configSnapshotIndexPrefix(s16)); if (keys.length > 200) return { status: 'ERROR', rotated: 0, deletedKeys: 0, kept: 0, protectedOverTarget: 0 };
        const slots = await loadSlots(s16); const rows: { key: string; id: string; at: number }[] = []; let unreadable = 0;
        for (const k of keys) {
          const e = await kv.get(k) as { schema?: unknown; snapshotId?: unknown; collectedAtUtc?: unknown } | null; const at = e && typeof e.collectedAtUtc === 'string' ? parseUtcIso(e.collectedAtUtc) : null; const id = e && typeof e.snapshotId === 'string' ? e.snapshotId : null;
          if (!e || e.schema !== INDEX_SCHEMA || at === null || id === null || !/^snap_[0-9a-f]{8,64}$/.test(id)) { unreadable += 1; continue; }   // never rotated out by guesswork; it still counts
          rows.push({ key: k, id, at });
        }
        rows.sort((a, b) => (a.at === b.at ? (a.id < b.id ? -1 : 1) : a.at - b.at));   // oldest first
        let total = rows.length + unreadable; let rotated = 0, deletedKeys = 0;
        const newestId = rows.length > 0 ? rows[rows.length - 1].id : null;   // the newest recovery point is never rotated out, whatever the caller protects
        for (const r of rows) {
          if (total <= opts.keep) break;
          if (r.id === newestId || opts.protectIds.has(r.id) || nowMs - r.at < opts.minAgeMs) continue;
          deletedKeys += await deleteSnapshotKeys(s16, r.id);
          for (const sl of slots) if (sl.snapshotId === r.id) { await kv.delete(sl.key); deletedKeys += 1; }
          await kv.delete(r.key); deletedKeys += 1; rotated += 1; total -= 1;
        }
        return { status: 'OK', rotated, deletedKeys, kept: total, protectedOverTarget: Math.max(0, total - opts.keep) };
      } catch { return { status: 'ERROR', rotated: 0, deletedKeys: 0, kept: 0, protectedOverTarget: 0 }; }
    },
    async list(scope): Promise<SnapshotListing> {
      if (!enabled) return { status: 'DISABLED', entries: [], invalid: 0, truncated: false };
      let prefix: string; try { prefix = configSnapshotIndexPrefix(scope16(scope)); } catch { return { status: 'ERROR', entries: [], invalid: 0, truncated: false }; }   // a scope that is not a digest never becomes a key prefix
      const keys: string[] = []; let cursor: string | null = null;
      try { do { const pg = await kv.list(prefix, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && keys.length <= 200); } catch { return { status: 'ERROR', entries: [], invalid: 0, truncated: false }; }
      const entries: SnapshotListEntry[] = []; let invalid = 0;
      for (const k of keys.slice(0, 200)) {
        let v: unknown; try { v = await kv.get(k); } catch { return { status: 'ERROR', entries: [], invalid, truncated: false }; }
        const e = v as Partial<SnapshotListEntry & { schema: string }> | null;
        if (!e || typeof e !== 'object' || e.schema !== INDEX_SCHEMA || typeof e.snapshotId !== 'string' || !/^snap_[0-9a-f]{8,64}$/.test(e.snapshotId) || typeof e.collectedAtUtc !== 'string' || typeof e.digest !== 'string' || !/^[0-9a-f]{64}$/.test(e.digest) || (e.provenance !== 'SIGNED' && e.provenance !== 'UNSIGNED_COMPARISON_ONLY')) { invalid += 1; continue; }
        entries.push({ snapshotId: e.snapshotId, collectedAtUtc: e.collectedAtUtc, digest: e.digest, provenance: e.provenance });
      }
      entries.sort((a, b) => (a.collectedAtUtc === b.collectedAtUtc ? (a.snapshotId < b.snapshotId ? 1 : -1) : a.collectedAtUtc < b.collectedAtUtc ? 1 : -1));
      return { status: 'OK', entries: entries.slice(0, MAX_LISTED_SNAPSHOTS), invalid, truncated: keys.length > 200 || entries.length > MAX_LISTED_SNAPSHOTS };
    },
  };
}

/** Read-only source over the results `ft_collectExtendedDatasets_v1` already stored (one key per dataset, family EXTENDED_DATASET). Restore datasets are not produced there, so they read as NOT_FOUND (coverage UNKNOWN). */
export function createSavedExtendedDatasetsSource(kv: KvStore): SnapshotSourcePort {
  return {
    async readDataset(datasetId) {
      if (!(EXTENDED_DATASET_IDS as readonly string[]).includes(datasetId)) return { status: 'NOT_FOUND' };
      let v: unknown; try { v = await kv.get(extendedDatasetKey(datasetId)); } catch { return { status: 'ERROR', transient: true }; }
      const s = v as { schema?: unknown; collectedAtUtc?: unknown; result?: ExtendedResult } | null | undefined;
      if (!s || s.schema !== 'ft.extended-dataset@1' || typeof s.collectedAtUtc !== 'string' || !s.result || s.result.id !== datasetId) return { status: 'NOT_FOUND' };
      return sourceDatasetOfExtended(s.result, s.collectedAtUtc);
    },
  };
}
