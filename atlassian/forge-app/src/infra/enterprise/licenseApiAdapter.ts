/**
 * R75 Forge License API adapter (NON-PRODUCTION preparation; nothing in the shipped handlers constructs it). It is DISABLED unless `enabled` is true, and `enabled` must mirror a manifest
 * that sets `app.licensing.enabled: true` (manifest.nonprod-licence.yml only). No @forge import: the caller injects `requestAtlassian` (e.g. `api.asApp().requestAtlassian`), which
 * is the Forge platform call to /forge/app/v1/license (no OAuth scope documented). The clock is injected; a persisted cache written under another clock reading older than now is
 * treated as expired when its age is negative (clock went backwards), never as fresh.
 *
 * Rules (official page, retrieved 2026-12-08): 1 request / 5 min / installation, 10 / min / tenant, honour Retry-After on 429, cache about hourly.
 */
import { readLicenseSnapshot } from '../../domain/enterprise/entitlement';
import type { LicenceFallbackPort, LicenceFallbackResult } from '../../domain/enterprise/licenceFallback';

export const LICENCE_PATH = '/forge/app/v1/license';
export const MAX_TTL_MS = 3_600_000;
export const MIN_REQUEST_INTERVAL_MS = 300_000;
export const MAX_RETRY_AFTER_MS = 3_600_000;
export const DEFAULT_STALE_WHILE_ERROR_MS = 1_800_000;

export interface LicenceResponseLike { readonly status: number; readonly headers?: { get(name: string): string | null }; json(): Promise<unknown> }
export type RequestAtlassianFn = (path: string, init: { method: 'GET'; headers: Record<string, string> }) => Promise<LicenceResponseLike>;
export interface CacheEntry { readonly fetchedAtMs: number; readonly outcome: 'OK' | 'NOT_FOUND' | 'NONE'; readonly raw: unknown | undefined; readonly nextAllowedAtMs: number }
export interface LicenceCacheStore { get(): Promise<CacheEntry | undefined>; set(e: CacheEntry): Promise<void> }
export interface LicenseApiAdapterConfig {
  /** Must be false unless the deployed manifest sets licensing.enabled. Default false. */
  readonly enabled: boolean;
  readonly requestAtlassian: RequestAtlassianFn;
  readonly clock: { nowMs(): number };
  readonly cache: LicenceCacheStore;
  readonly ttlMs?: number;
  readonly staleWhileErrorMs?: number;
  /** Optional own app id (self-query): when set, a result entry for any other appId is rejected. */
  readonly expectedAppId?: string;
}

const r = (outcome: LicenceFallbackResult['outcome'], reason: string, raw?: unknown, extra: Partial<LicenceFallbackResult> = {}): LicenceFallbackResult =>
  ({ source: 'FALLBACK_API', outcome, raw, fromCache: false, stale: false, reason, ...extra });

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Map a 200 body to a normalised outcome. Only `data == {}` and error.type NOT_FOUND mean "no licence"; everything else unclean is ERROR. */
export function interpretLicenceBody(body: unknown, expectedAppId?: string): { outcome: 'OK' | 'NOT_FOUND' | 'ERROR'; raw?: unknown; reason: string } {
  if (!isObj(body) || !Array.isArray(body.results) || body.results.length !== 1) return { outcome: 'ERROR', reason: 'RESULTS_SHAPE' };
  const e = body.results[0];
  if (!isObj(e)) return { outcome: 'ERROR', reason: 'RESULT_NOT_OBJECT' };
  if (expectedAppId !== undefined && e.appId !== expectedAppId) return { outcome: 'ERROR', reason: 'APPID_MISMATCH' };
  if (isObj(e.error)) return e.error.type === 'NOT_FOUND' ? { outcome: 'NOT_FOUND', reason: 'ERROR_NOT_FOUND' } : { outcome: 'ERROR', reason: 'APP_ERROR' };
  if (!isObj(e.data)) return { outcome: 'ERROR', reason: 'DATA_NOT_OBJECT' };
  if (Object.keys(e.data).length === 0) return { outcome: 'NOT_FOUND', reason: 'EMPTY_DATA' };
  return { outcome: 'OK', raw: e.data, reason: 'OK' };
}

export function parseRetryAfterMs(h: string | null | undefined): number {
  const n = h === null || h === undefined ? NaN : Number(h.trim());
  return Number.isFinite(n) && n > 0 ? Math.min(Math.ceil(n * 1000), MAX_RETRY_AFTER_MS) : MIN_REQUEST_INTERVAL_MS;
}

export function createLicenseApiAdapter(cfg: LicenseApiAdapterConfig): LicenceFallbackPort {
  const ttl = Math.min(Math.max(cfg.ttlMs ?? MAX_TTL_MS, MIN_REQUEST_INTERVAL_MS), MAX_TTL_MS);
  const staleLimit = Math.min(Math.max(cfg.staleWhileErrorMs ?? DEFAULT_STALE_WHILE_ERROR_MS, 0), MAX_TTL_MS);
  const safeGet = async (): Promise<CacheEntry | undefined> => { try { return await cfg.cache.get(); } catch { return undefined; } };
  const safeSet = async (e: CacheEntry): Promise<void> => { try { await cfg.cache.set(e); } catch { /* cache is best effort */ } };
  return {
    async fetchLicense(): Promise<LicenceFallbackResult> {
      if (cfg.enabled !== true) return r('UNAVAILABLE', 'ADAPTER_DISABLED');
      const now = cfg.clock.nowMs();
      const c = await safeGet();   // outcome NONE = cooldown marker only (no authority)
      const age = c === undefined || c.outcome === 'NONE' ? -1 : now - c.fetchedAtMs;
      if (c !== undefined && c.outcome !== 'NONE' && age >= 0 && age < ttl) return r(c.outcome, 'CACHE_FRESH', c.raw, { fromCache: true });
      const blocked = c !== undefined && c.nextAllowedAtMs > now && c.nextAllowedAtMs - now <= MAX_RETRY_AFTER_MS;
      const stale = (why: string, failure: LicenceFallbackResult['outcome']): LicenceFallbackResult =>
        c !== undefined && c.outcome === 'OK' && age >= 0 && age < ttl + staleLimit ? r('OK', `${why}_STALE`, c.raw, { fromCache: true, stale: true }) : r(failure, why);
      if (blocked) return stale('COOLDOWN', 'RATE_LIMITED');
      const hold = (nextAllowedAtMs: number): Promise<void> => safeSet(c === undefined ? { fetchedAtMs: now, outcome: 'NONE', raw: undefined, nextAllowedAtMs } : { ...c, nextAllowedAtMs });
      try {
        const res = await cfg.requestAtlassian(LICENCE_PATH, { method: 'GET', headers: { 'Content-Type': 'application/json' } });
        if (res.status === 429) { await hold(now + parseRetryAfterMs(res.headers?.get('Retry-After'))); return stale('HTTP_429', 'RATE_LIMITED'); }
        if (res.status !== 200) { await hold(now + MIN_REQUEST_INTERVAL_MS); return stale(`HTTP_${res.status}`, 'ERROR'); }
        const i = interpretLicenceBody(await res.json(), cfg.expectedAppId);
        if (i.outcome === 'ERROR') { await hold(now + MIN_REQUEST_INTERVAL_MS); return stale(i.reason, 'ERROR'); }
        // Normalise through the existing engine's parser: a malformed OK value is rejected here so a bad answer is never cached as authority.
        if (i.outcome === 'OK' && readLicenseSnapshot(i.raw).malformed) { await hold(now + MIN_REQUEST_INTERVAL_MS); return stale('MALFORMED_DATA', 'ERROR'); }
        await safeSet({ fetchedAtMs: now, outcome: i.outcome, raw: i.raw, nextAllowedAtMs: now + MIN_REQUEST_INTERVAL_MS });
        return r(i.outcome, i.reason, i.raw);
      } catch { await hold(now + MIN_REQUEST_INTERVAL_MS); return stale('REQUEST_THREW', 'ERROR'); }
    },
  };
}
