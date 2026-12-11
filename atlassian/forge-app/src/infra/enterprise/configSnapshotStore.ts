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
 * Stored data: configuration descriptors (ids, names, counts) only. No person data, no membership, no customer identifier: the collector quarantines any object that holds one before it reaches this store, and this store
 * re-checks every payload and header for person data on write and refuses it (defence in depth).
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { configSnapshotChunkKey, configSnapshotHeaderKey, configSnapshotIndexKey, configSnapshotIndexPrefix, configSnapshotKeyPrefix, configSnapshotManifestKey, extendedDatasetKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { byteLength, parseUtcIso } from '../../domain/enterprise/canonical';
import { CHUNK_BYTE_BUDGET } from '../../domain/enterprise/shardedEvidence';
import { EXTENDED_DATASET_IDS, type ExtendedResult } from '../../domain/enterprise/inventory/extendedDatasets';
import { SNAPSHOT_MAX_AGE_CEILING_MS, parseRecord, snapshotDigestOf, snapshotPersonDataIn, type SnapshotBody, type SnapshotRecord, type SnapshotStorePort } from '../../domain/enterprise/writes/snapshotProvenance';
import { verifyPayloadChunks, type PayloadManifest, type VerifiedPayloads } from '../../domain/enterprise/writes/snapshotPayloadChunks';
import { SNAPSHOT_COLLECTOR_FLAG, sourceDatasetOfExtended, type SinkResult, type SnapshotSinkPort, type SnapshotSourcePort } from '../../domain/enterprise/writes/snapshotCollector';
import type { PortOutcome } from '../../domain/enterprise/writes/writePort';
import { isAlreadyExists } from '../kvlock';

const scope16 = (scope: string): string => scope.slice(0, 16);
const INDEX_SCHEMA = 'ft.configSnapshotIndex@1';
export const configSnapshotStoreEnabled = (env: Readonly<Record<string, string | undefined>>): boolean => env[SNAPSHOT_COLLECTOR_FLAG] === 'true';

export interface SnapshotListEntry { readonly snapshotId: string; readonly collectedAtUtc: string; readonly digest: string; readonly provenance: 'SIGNED' | 'UNSIGNED_COMPARISON_ONLY' }
export interface SnapshotListing { readonly status: 'OK' | 'ERROR' | 'DISABLED'; readonly entries: readonly SnapshotListEntry[]; readonly invalid: number; readonly truncated: boolean }
export const MAX_LISTED_SNAPSHOTS = 50;
/** Retention quota: stored snapshots per installation (every one costs up to SNAPSHOT_MAX_PAYLOAD_CHUNKS values). */
export const MAX_STORED_SNAPSHOTS = 30;
export type ReadBack = { readonly ok: true; readonly header: SnapshotRecord; readonly payloads: VerifiedPayloads } | { readonly ok: false; readonly code: string; readonly detail?: string };
export interface PurgeResult { readonly status: 'OK' | 'ERROR' | 'DISABLED'; readonly deletedSnapshots: number; readonly deletedKeys: number; readonly remaining: number }
export interface ConfigSnapshotStore extends SnapshotStorePort, SnapshotSinkPort {
  list(scope: string): Promise<SnapshotListing>;
  /** number of snapshots written by this store instance whose listing entry could not be written (they stay loadable by id) */ unlistedSnapshots(): number;
  /** Loads the header, manifest and EVERY chunk of one snapshot and verifies all of it (see the module comment). Never partial. */ readBack(scope: string, snapshotId: string, nowMs: number): Promise<ReadBack>;
  /** Deletes every key of every snapshot older than the retention ceiling. Idempotent, bounded. */ purgeExpired(scope: string, nowMs: number): Promise<PurgeResult>;
}
/** `nowMs` is the injected clock (the call's); `getPayload` (the restore path's read) uses it for the retention check. Without a clock every snapshot reads as beyond retention (fail closed). */
export function createKvConfigSnapshotStore(kv: KvStore, enabled: boolean, nowMs: () => number = () => Number.MAX_SAFE_INTEGER): ConfigSnapshotStore {
  const ttl = ttlFor('CONFIG_SNAPSHOT'); let indexFailures = 0;
  const cache = new Map<string, ReadBack>();   // verified read-backs of THIS store instance (one invocation); a failure is never cached
  async function createOnly(key: string, value: unknown): Promise<SinkResult> {
    try { await kv.set(key, value, { ttl, failIfExists: true }); return 'CREATED'; } catch (e) { return isAlreadyExists(e) ? 'EXISTS' : 'ERROR'; }
  }
  const fail = (code: string, detail?: string): ReadBack => (detail === undefined ? { ok: false, code } : { ok: false, code, detail });

  async function readBack(scope: string, snapshotId: string, nowMs: number): Promise<ReadBack> {
    if (!enabled) return fail('SNAPSHOT_STORE_DISABLED');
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
    try { for (let i = 0; i < sealed.chunkCount && i < 64; i += 1) { const v = await kv.get(configSnapshotChunkKey(scope16(scope), snapshotId, i)); texts.push(typeof v === 'string' ? v : v === undefined || v === null ? null : JSON.stringify(v)); } } catch { return fail('SNAPSHOT_STORE_UNAVAILABLE', 'CHUNK'); }
    const v = verifyPayloadChunks(header, manifest, texts); if ('code' in v) return fail(v.code, v.detail);
    const ok: ReadBack = { ok: true, header, payloads: v.payloads }; cache.set(ck, ok); return ok;
    function expiredCheck(r: Extract<ReadBack, { ok: true }>): ReadBack { return nowMs - (parseUtcIso(r.header.collectedAtUtc) as number) > SNAPSHOT_MAX_AGE_CEILING_MS ? fail('SNAPSHOT_BEYOND_RETENTION_CEILING') : r; }
  }

  async function keysUnder(prefix: string): Promise<string[]> { const out: string[] = []; let cursor: string | null = null; do { const pg = await kv.list(prefix, cursor, 50); out.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && out.length <= 500); return out; }

  return {
    async get(scope, snapshotId): Promise<PortOutcome<unknown>> {
      if (!enabled) return { status: 'FORBIDDEN' };
      try { const v = await kv.get(configSnapshotHeaderKey(scope16(scope), snapshotId)); return v === undefined || v === null ? { status: 'NOT_FOUND' } : { status: 'OK', value: v }; } catch { return { status: 'ERROR', transient: true }; }
    },
    /** One object's descriptor, served ONLY from a fully verified read-back of the snapshot's whole payload set (a chunk that fails verification serves nothing). */
    async getPayload(scope, snapshotId, ref): Promise<PortOutcome<unknown>> {
      if (!enabled) return { status: 'FORBIDDEN' };
      const rb = await readBack(scope, snapshotId, nowMs());
      if ('code' in rb) return rb.code === 'SNAPSHOT_NOT_FOUND' || rb.code === 'SNAPSHOT_PAYLOAD_MANIFEST_MISSING' || rb.code === 'SNAPSHOT_PAYLOAD_CHUNK_MISSING' ? { status: 'NOT_FOUND' } : { status: 'ERROR', transient: rb.code === 'SNAPSHOT_STORE_UNAVAILABLE', detail: rb.code };
      return rb.payloads.byRef.has(ref) ? { status: 'OK', value: { ref, descriptor: rb.payloads.byRef.get(ref) } } : { status: 'NOT_FOUND' };
    },
    readBack,
    async putChunk(scope, snapshotId, index, text): Promise<SinkResult> {
      if (!enabled) return 'ERROR';
      if (typeof text !== 'string' || byteLength(text) > CHUNK_BYTE_BUDGET) return 'ERROR';   // value guard: never above the chunk budget (240 KiB platform limit)
      let key: string; try { key = configSnapshotChunkKey(scope16(scope), snapshotId, index); } catch { return 'ERROR'; }
      return createOnly(key, text);
    },
    async putManifest(scope, snapshotId, manifest: PayloadManifest): Promise<SinkResult> {
      if (!enabled) return 'ERROR';
      if (manifest.snapshotId !== snapshotId || manifest.tenantScope !== scope || snapshotPersonDataIn(manifest)) return 'ERROR';
      let key: string; try { key = configSnapshotManifestKey(scope16(scope), snapshotId); } catch { return 'ERROR'; }
      return createOnly(key, manifest);
    },
    async putHeader(scope, snapshotId, record: SnapshotRecord): Promise<SinkResult> {
      if (!enabled) return 'ERROR';
      if (record.snapshotId !== snapshotId || record.tenantScope !== scope || snapshotPersonDataIn(record)) return 'ERROR';
      let key: string; try { key = configSnapshotHeaderKey(scope16(scope), snapshotId); } catch { return 'ERROR'; }
      const r = await createOnly(key, record);
      if (r === 'CREATED') {   // listing entry AFTER the header; best effort: a snapshot whose entry is missing is still loadable by id, only unlisted
        try { await kv.set(configSnapshotIndexKey(scope16(scope), snapshotId), { schema: INDEX_SCHEMA, snapshotId, collectedAtUtc: record.collectedAtUtc, digest: record.digest, provenance: record.signature ? 'SIGNED' : 'UNSIGNED_COMPARISON_ONLY' }, { ttl, failIfExists: true }); } catch { indexFailures += 1; }   // counted and reported (`unlistedSnapshots`), never changes the outcome of a stored snapshot
      }
      return r;
    },
    unlistedSnapshots: () => indexFailures,
    async purgeExpired(scope, nowMs): Promise<PurgeResult> {
      if (!enabled) return { status: 'DISABLED', deletedSnapshots: 0, deletedKeys: 0, remaining: 0 };
      let deletedSnapshots = 0, deletedKeys = 0;
      try {
        const keys = await keysUnder(configSnapshotIndexPrefix(scope16(scope))); let remaining = 0;
        for (const k of keys.slice(0, 200)) {
          const e = await kv.get(k) as { snapshotId?: unknown; collectedAtUtc?: unknown } | null;
          const at = e && typeof e.collectedAtUtc === 'string' ? parseUtcIso(e.collectedAtUtc) : null; const id = e && typeof e.snapshotId === 'string' ? e.snapshotId : null;
          if (at === null || id === null || !/^snap_[0-9a-f]{8,64}$/.test(id)) { remaining += 1; continue; }   // unreadable entry: never deleted by guesswork (it ages out with its TTL)
          if (nowMs - at <= SNAPSHOT_MAX_AGE_CEILING_MS) { remaining += 1; continue; }
          for (const dk of await keysUnder(configSnapshotKeyPrefix(scope16(scope), id))) { await kv.delete(dk); deletedKeys += 1; }
          await kv.delete(k); deletedKeys += 1; deletedSnapshots += 1;
        }
        return { status: 'OK', deletedSnapshots, deletedKeys, remaining };
      } catch { return { status: 'ERROR', deletedSnapshots, deletedKeys, remaining: 0 }; }
    },
    async list(scope): Promise<SnapshotListing> {
      if (!enabled) return { status: 'DISABLED', entries: [], invalid: 0, truncated: false };
      const prefix = configSnapshotIndexPrefix(scope16(scope)); const keys: string[] = []; let cursor: string | null = null;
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
