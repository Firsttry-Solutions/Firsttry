/**
 * R76 installation-scoped coordination and cache for the licence fallback.
 *  - RefreshCoordinator: a SECOND logical lease in the existing `ftlock` Custom Entity (the lease protocol of infra/kvlock.ts: create-if-absent, logical expiry, takeover by ONE conditional
 *    transaction), record id `licrefresh`. Reserving = acquiring it for one 5-minute interval; it is deliberately never released (it is the shared cooldown); a 429 extends it to
 *    Retry-After through a conditional transaction. A crashed holder leaves a record that simply expires. It never touches the `scan` lease (collection/deletion mutual exclusion).
 *    The record holds a random owner token, a generation, two timestamps and the purpose label: no identifier, no licence data. It lives in the entity until uninstall (it is not an evidence
 *    family; delete-all does not enumerate ftlock, see privacy DE-16).
 *  - Cache: the KvStore family LICENCE_CACHE, strictly validated on read (a poisoned or malformed entry is a miss) and re-minimised so extra keys never survive.
 */
import { acquireLock, extendLock } from '../kvlock';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { licenceCacheKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { readLicenseSnapshot } from '../../domain/enterprise/entitlement';
import { minimiseLicence, type CacheEntry, type LicenceCacheStore, type RefreshCoordinator } from './licenseApiAdapter';

export const LICENCE_LEASE_ID = 'licrefresh';
const LEASE = { id: LICENCE_LEASE_ID } as const;

export function createLicenceRefreshCoordinator(): RefreshCoordinator {
  return {
    async reserve(nowMs, windowMs) {
      const l = await acquireLock('licence-refresh', nowMs, { ...LEASE, leaseMs: windowMs });
      return l.acquired ? { ok: true, token: l.owner } : { ok: false };
    },
    async extend(token, untilMs) { await extendLock(token, untilMs, LEASE); },
  };
}

export function createLicenceCacheStore(kv: KvStore): LicenceCacheStore {
  return {
    async get(): Promise<CacheEntry | undefined> {
      const v = (await kv.get(licenceCacheKey())) as { fetchedAtMs?: unknown; outcome?: unknown; raw?: unknown } | undefined;
      if (v === undefined || v === null || typeof v !== 'object' || typeof v.fetchedAtMs !== 'number' || !Number.isFinite(v.fetchedAtMs)) return undefined;
      if (v.outcome === 'NOT_FOUND') return { fetchedAtMs: v.fetchedAtMs, outcome: 'NOT_FOUND', raw: undefined };
      if (v.outcome !== 'OK' || v.raw === null || typeof v.raw !== 'object' || readLicenseSnapshot(v.raw).malformed) return undefined;
      return { fetchedAtMs: v.fetchedAtMs, outcome: 'OK', raw: minimiseLicence(v.raw) };
    },
    async set(e: CacheEntry): Promise<void> {
      await kv.set(licenceCacheKey(), { fetchedAtMs: e.fetchedAtMs, outcome: e.outcome, ...(e.raw !== undefined ? { raw: minimiseLicence(e.raw) } : {}) }, { ttl: ttlFor('LICENCE_CACHE') });
    },
  };
}
