/**
 * Durable store for verified configuration snapshots over the enterprise KvStore (R77, owner decision 3), plus the read-only source that adapts the saved `ft_collectExtendedDatasets_v1` results.
 * No Forge import: the KvStore is injected (forgeKvsAdapter in production, a fake in tests). FLAG DEFAULT OFF (`ENTERPRISE_SNAPSHOT_COLLECTOR` exact 'true'): with the flag off no key is read or written.
 * Storage family CONFIG_SNAPSHOT (prefix ft:gov:v1:csnp:, raw-evidence 90-day TTL on EVERY key, registered in the key, retention, erasure/export/cost and privacy-assessment registries). Keys are tenant-scoped:
 * `<prefix><first 16 hex of the tenant scope digest>:<snapshotId>:h` for the signed header and `...:p:<32 hex digest of the ref>` for each payload (a ref itself is never put into a key).
 * Every write is create-only (`failIfExists`): a snapshot id, a payload or a header is never overwritten. A header is the LAST write of a collection (see snapshotCollector.ts), so a header implies its payloads.
 * Integrity on read: each payload is stored with the digest `descriptorDigestOf(scope, ref, descriptor)` computed at write time and RE-COMPUTED on read; a mismatch is reported as ERROR, never returned. The domain
 * (snapshotProvenance.ts `verifyPayloads`) then re-hashes the payload against the digest SEALED INTO the signed header, so a payload swapped together with its stored digest is still refused.
 * Stored data: configuration descriptors (ids, names, counts) only. No person data, no membership, no customer identifier: the collector quarantines any object that holds one before it reaches this store, and this store
 * re-checks every payload and header for person data on write and refuses it (defence in depth).
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { configSnapshotHeaderKey, configSnapshotIndexKey, configSnapshotIndexPrefix, configSnapshotPayloadKey, extendedDatasetKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { EXTENDED_DATASET_IDS, type ExtendedResult } from '../../domain/enterprise/inventory/extendedDatasets';
import { descriptorDigestOf, refKeyDigestOf, snapshotPersonDataIn, type SnapshotRecord, type SnapshotStorePort } from '../../domain/enterprise/writes/snapshotProvenance';
import { SNAPSHOT_COLLECTOR_FLAG, sourceDatasetOfExtended, type SinkResult, type SnapshotSinkPort, type SnapshotSourcePort } from '../../domain/enterprise/writes/snapshotCollector';
import type { PortOutcome } from '../../domain/enterprise/writes/writePort';
import { isAlreadyExists } from '../kvlock';

const scope16 = (scope: string): string => scope.slice(0, 16);
const PAYLOAD_SCHEMA = 'ft.configSnapshotPayload@1'; const INDEX_SCHEMA = 'ft.configSnapshotIndex@1';
interface StoredPayload { readonly schema: typeof PAYLOAD_SCHEMA; readonly ref: string; readonly descriptor: unknown; readonly descriptorDigest: string }
export const configSnapshotStoreEnabled = (env: Readonly<Record<string, string | undefined>>): boolean => env[SNAPSHOT_COLLECTOR_FLAG] === 'true';

export interface SnapshotListEntry { readonly snapshotId: string; readonly collectedAtUtc: string; readonly digest: string; readonly provenance: 'SIGNED' | 'UNSIGNED_COMPARISON_ONLY' }
export interface SnapshotListing { readonly status: 'OK' | 'ERROR' | 'DISABLED'; readonly entries: readonly SnapshotListEntry[]; readonly invalid: number; readonly truncated: boolean }
export const MAX_LISTED_SNAPSHOTS = 50;
export function createKvConfigSnapshotStore(kv: KvStore, enabled: boolean): SnapshotStorePort & SnapshotSinkPort & { list(scope: string): Promise<SnapshotListing>; /** number of snapshots written by this store instance whose listing entry could not be written (they stay loadable by id) */ unlistedSnapshots(): number } {
  const ttl = ttlFor('CONFIG_SNAPSHOT'); let indexFailures = 0;
  async function createOnly(key: string, value: unknown): Promise<SinkResult> {
    try { await kv.set(key, value, { ttl, failIfExists: true }); return 'CREATED'; } catch (e) { return isAlreadyExists(e) ? 'EXISTS' : 'ERROR'; }
  }
  return {
    async get(scope, snapshotId): Promise<PortOutcome<unknown>> {
      if (!enabled) return { status: 'FORBIDDEN' };
      try { const v = await kv.get(configSnapshotHeaderKey(scope16(scope), snapshotId)); return v === undefined || v === null ? { status: 'NOT_FOUND' } : { status: 'OK', value: v }; } catch { return { status: 'ERROR', transient: true }; }
    },
    async getPayload(scope, snapshotId, ref): Promise<PortOutcome<unknown>> {
      if (!enabled) return { status: 'FORBIDDEN' };
      let v: unknown; try { v = await kv.get(configSnapshotPayloadKey(scope16(scope), snapshotId, refKeyDigestOf(ref))); } catch { return { status: 'ERROR', transient: true }; }
      if (v === undefined || v === null) return { status: 'NOT_FOUND' };
      const p = v as Partial<StoredPayload>;
      if (typeof p !== 'object' || p.schema !== PAYLOAD_SCHEMA || p.ref !== ref || p.descriptor === undefined || typeof p.descriptorDigest !== 'string' || descriptorDigestOf(scope, ref, p.descriptor) !== p.descriptorDigest) return { status: 'ERROR', transient: false };   // corrupt or altered at rest: never returned
      return { status: 'OK', value: { ref: p.ref, descriptor: p.descriptor } };
    },
    async putPayload(scope, snapshotId, ref, payload): Promise<SinkResult> {
      if (!enabled) return 'ERROR';
      if (payload.ref !== ref || snapshotPersonDataIn(payload)) return 'ERROR';
      let key: string; try { key = configSnapshotPayloadKey(scope16(scope), snapshotId, refKeyDigestOf(ref)); } catch { return 'ERROR'; }
      return createOnly(key, { schema: PAYLOAD_SCHEMA, ref, descriptor: payload.descriptor, descriptorDigest: descriptorDigestOf(scope, ref, payload.descriptor) } satisfies StoredPayload);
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
