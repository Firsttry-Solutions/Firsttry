/**
 * R75 Forge License API adapter (NON-PRODUCTION preparation; nothing in the shipped handlers constructs it). It is DISABLED unless `enabled` is true, and `enabled` must mirror a manifest
 * that sets `app.licensing.enabled: true` (manifest.nonprod-licence.yml only). No @forge import: the caller injects `requestAtlassian` (e.g. `api.asApp().requestAtlassian`), which
 * is the Forge platform call to /forge/app/v1/license (no OAuth scope documented). The clock is injected; a persisted cache written under another clock reading older than now is
 * treated as expired when its age is negative (clock went backwards), never as fresh.
 *
 * Rules (official page, retrieved 2026-12-08): 1 request / 5 min / installation, 10 / min / tenant, honour Retry-After on 429, cache about hourly.
 *
 * R76 hardening: (1) FRESHNESS: <= TTL fresh; TTL..TTL+30 min a STALE answer (reported stale, never as active: licenceFreshness.ts / classifyEntitlement); beyond that nothing is served.
 * (2) COORDINATION: the adapter makes NO request without winning a RESERVATION from the injected `RefreshCoordinator` (production: an expiring lease record in the existing ftlock
 * entity, infra/enterprise/licenceCoordination.ts). The reservation lasts one 5-minute interval and is NOT released: it IS the shared cooldown (a 429 extends it to Retry-After). N
 * parallel invocations after a shared cache expiry make exactly one request; the others serve the cache (stale) or UNKNOWN. A reserving invocation that dies leaves a reservation that
 * simply expires. (3) MINIMISATION: only `active`, `isEvaluation`, `trialEndDate`, `subscriptionEndDate` are cached or returned (the fields the entitlement engine reads); no id,
 * entitlement number, edition or type is retained. (4) There is NO override: nothing in this module reads an environment variable, flag or config that can produce an active licence.
 */
import { readLicenseSnapshot } from '../../domain/enterprise/entitlement';
import type { LicenceFallbackPort, LicenceFallbackResult } from '../../domain/enterprise/licenceFallback';
import { LICENCE_STALE_WINDOW_MS, LICENCE_TTL_MS, licenceFreshnessOf } from '../../domain/enterprise/licenceFreshness';

export const LICENCE_PATH = '/forge/app/v1/license';
export const MAX_TTL_MS = LICENCE_TTL_MS;
export const MIN_REQUEST_INTERVAL_MS = 300_000;
export const MAX_RETRY_AFTER_MS = 3_600_000;
export const DEFAULT_STALE_WHILE_ERROR_MS = LICENCE_STALE_WINDOW_MS;

export interface LicenceResponseLike { readonly status: number; readonly headers?: { get(name: string): string | null }; json(): Promise<unknown> }
export type RequestAtlassianFn = (path: string, init: { method: 'GET'; headers: Record<string, string> }) => Promise<LicenceResponseLike>;
/** The only licence fields kept: exactly what `readLicenseSnapshot` turns into a LicenseSnapshot. */
export interface MinimalLicence { readonly active?: boolean; readonly isEvaluation?: boolean; readonly trialEndDate?: string; readonly subscriptionEndDate?: string }
export interface CacheEntry { readonly fetchedAtMs: number; readonly outcome: 'OK' | 'NOT_FOUND'; readonly raw: MinimalLicence | undefined }
export interface LicenceCacheStore { get(): Promise<CacheEntry | undefined>; set(e: CacheEntry): Promise<void> }
export type Reservation = { readonly ok: true; readonly token: string } | { readonly ok: false };
export interface RefreshCoordinator {
  /** Atomically reserve the single refresh slot of this installation for `windowMs`. Of any number of concurrent callers exactly one gets ok; an unreachable store is `ok: false`. */
  reserve(nowMs: number, windowMs: number): Promise<Reservation>;
  /** Move the end of the holder's reservation (the shared cooldown) to `untilMs`. Best effort; never shortens. */
  extend(token: string, untilMs: number): Promise<void>;
}
export interface LicenseApiAdapterConfig {
  /** Must be false unless the deployed manifest sets licensing.enabled. Default false. */
  readonly enabled: boolean;
  readonly requestAtlassian: RequestAtlassianFn;
  readonly clock: { nowMs(): number };
  readonly cache: LicenceCacheStore;
  /** REQUIRED: without a reservation the adapter never calls the API. */
  readonly coordinator: RefreshCoordinator;
  readonly ttlMs?: number;
  readonly staleWhileErrorMs?: number;
  /** Optional own app id (self-query): when set, a result entry for any other appId is rejected. */
  readonly expectedAppId?: string;
}

const r = (outcome: LicenceFallbackResult['outcome'], reason: string, raw?: unknown, extra: Partial<LicenceFallbackResult> = {}): LicenceFallbackResult =>
  ({ source: 'FALLBACK_API', outcome, raw, fromCache: false, stale: false, reason, ...extra });

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Keep only what the engine reads. Call after `readLicenseSnapshot` accepted the value (so every kept field is already validated). */
export function minimiseLicence(raw: unknown): MinimalLicence {
  const o = raw as Record<string, unknown>;
  return { ...(typeof o.active === 'boolean' ? { active: o.active } : {}), ...(typeof o.isEvaluation === 'boolean' ? { isEvaluation: o.isEvaluation } : {}), ...(typeof o.trialEndDate === 'string' ? { trialEndDate: o.trialEndDate } : {}), ...(typeof o.subscriptionEndDate === 'string' ? { subscriptionEndDate: o.subscriptionEndDate } : {}) };
}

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
  const staleLimit = Math.min(Math.max(cfg.staleWhileErrorMs ?? DEFAULT_STALE_WHILE_ERROR_MS, 0), LICENCE_STALE_WINDOW_MS);
  /** Cache faults are noted on the per call `note` and appended to the answer's reason (a cache read failure is still a miss and the adapter still fails closed). */
  type Note = { readFailed: boolean; writeFailed: boolean };
  const safeGet = async (note: Note): Promise<CacheEntry | undefined> => {
    try { return await cfg.cache.get(); } catch { note.readFailed = true; return undefined; }
  };
  const safeSet = async (e: CacheEntry, note: Note): Promise<void> => { try { await cfg.cache.set(e); } catch { note.writeFailed = true; } };   // cache is best effort, but the failure is reported
  const tagged = (res: LicenceFallbackResult, note: Note): LicenceFallbackResult => (note.readFailed || note.writeFailed ? { ...res, reason: res.reason + (note.readFailed ? ':CACHE_READ_FAILED' : '') + (note.writeFailed ? ':CACHE_WRITE_FAILED' : '') } : res);
  const freshnessOf = (c: CacheEntry | undefined, now: number) => (c === undefined ? null : licenceFreshnessOf(now - c.fetchedAtMs, ttl, staleLimit));
  return {
    async fetchLicense(): Promise<LicenceFallbackResult> {
      const note: Note = { readFailed: false, writeFailed: false };
      return tagged(await fetchOnce(note), note);
    },
  };
  async function fetchOnce(note: Note): Promise<LicenceFallbackResult> {
    {
      if (cfg.enabled !== true) return r('UNAVAILABLE', 'ADAPTER_DISABLED');
      const now = cfg.clock.nowMs();
      const c = await safeGet(note);
      const f = freshnessOf(c, now);
      if (c !== undefined && f === 'FRESH') return r(c.outcome, 'CACHE_FRESH', c.raw, { fromCache: true, observedAtMs: c.fetchedAtMs });
      // Only an OK answer is ever served stale (and then flagged stale); a stale NOT_FOUND or an expired entry is nothing.
      const stale = (why: string, failure: LicenceFallbackResult['outcome']): LicenceFallbackResult =>
        c !== undefined && c.outcome === 'OK' && f === 'STALE' ? r('OK', `${why}_STALE`, c.raw, { fromCache: true, stale: true, observedAtMs: c.fetchedAtMs }) : r(failure, why);
      let res: Reservation;
      try { res = await cfg.coordinator.reserve(now, MIN_REQUEST_INTERVAL_MS); } catch { res = { ok: false }; }
      if (!res.ok) return stale('COOLDOWN_OR_RESERVED', 'RATE_LIMITED');
      // Another invocation may have refreshed between our cache read and our reservation.
      const again = await safeGet(note);
      if (again !== undefined && freshnessOf(again, now) === 'FRESH') return r(again.outcome, 'CACHE_FRESH', again.raw, { fromCache: true, observedAtMs: again.fetchedAtMs });
      const hold = async (ms: number): Promise<{ held: true } | { held: false; code: string }> => { try { await cfg.coordinator.extend(res.token, now + ms); return { held: true }; } catch { return { held: false, code: 'COOLDOWN_NOT_EXTENDED' }; } };   // the reservation itself already holds one interval
      try {
        const resp = await cfg.requestAtlassian(LICENCE_PATH, { method: 'GET', headers: { 'Content-Type': 'application/json' } });
        if (resp.status === 429) { const h = await hold(parseRetryAfterMs(resp.headers?.get('Retry-After'))); return stale('code' in h ? `HTTP_429_${h.code}` : 'HTTP_429', 'RATE_LIMITED'); }
        if (resp.status !== 200) return stale(`HTTP_${resp.status}`, 'ERROR');
        const i = interpretLicenceBody(await resp.json(), cfg.expectedAppId);
        if (i.outcome === 'ERROR') return stale(i.reason, 'ERROR');
        // Normalise through the existing engine's parser: a malformed OK value is rejected here so a bad answer is never cached as authority.
        if (i.outcome === 'OK' && readLicenseSnapshot(i.raw).malformed) return stale('MALFORMED_DATA', 'ERROR');
        const minimal = i.outcome === 'OK' ? minimiseLicence(i.raw) : undefined;
        await safeSet({ fetchedAtMs: now, outcome: i.outcome, raw: minimal }, note);
        return r(i.outcome, i.reason, minimal, { observedAtMs: now });
      } catch { return stale('REQUEST_THREW', 'ERROR'); }
    }
  }
}
