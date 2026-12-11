/**
 * R76f licence EVIDENCE source: the ONE place that turns "what this invocation can know about the licence" into a `LicenceEvidence` (value + freshness + provenance), for the resolver, the scheduler and the queue consumer.
 *
 *   context.license present                       -> FRESH, source PLATFORM_CONTEXT (trusted server-side context, documented semantics; no request is made)
 *   absent, build NOT licensing-enabled            resolver: FRESH "no licence object" (documented free / unlisted app: UNLICENSED, premium refused);
 *                                                  scheduled / queue context: MISSING (whether those contexts carry `license` is UNKNOWN: absence is never permission)
 *   absent, licensing-enabled build                the installation-scoped observation of the Forge License API through the existing adapter: bounded kv cache (TTL <= 1 h, stale window 30 min), ONE
 *                                                  refresh lease per 5 minutes per installation (a 429 extends it to Retry-After), so N invocations make at most one API call. FRESH / STALE from the cache age;
 *                                                  NOT_FOUND = documented "no licence" (UNLICENSED); RATE_LIMITED / ERROR / UNAVAILABLE / a throw = UNAVAILABLE; no wiring = MISSING.
 * Nothing here can produce an active licence by configuration, environment or request value. Never throws.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { appContextEvidence, licenceFreshnessOf, missingEvidence, platformContextEvidence, unavailableEvidence, LICENCE_STALE_WINDOW_MS, LICENCE_TTL_MS, type LicenceEvidence } from '../../domain/enterprise/licenceFreshness';
import { readLicenseSnapshot } from '../../domain/enterprise/entitlement';
import { createLicenseApiAdapter, minimiseLicence, type LicenceCacheStore, type RefreshCoordinator, type RequestAtlassianFn } from './licenseApiAdapter';
import { createLicenceCacheStore, createLicenceRefreshCoordinator } from './licenceCoordination';

/** What `getAppContext()` yields for licensing (read server-side in the invocation). `environmentType` is the platform's own string (DEVELOPMENT / STAGING / PRODUCTION). Throws when no Forge runtime is bound. */
export interface AppContextLicenceView { readonly license: unknown; readonly environmentType: unknown }
/** Environments in which an injected test licence source may be honoured. Anything else (PRODUCTION, unknown, unreadable) refuses it. */
export const TEST_SOURCE_ENVIRONMENTS: readonly string[] = Object.freeze(['DEVELOPMENT', 'STAGING']);
/** Bounded typed reasons this module adds to `LicenceEvidence.anomalies`. */
export const APPCONTEXT_REASONS = Object.freeze(['LICENCE_APPCONTEXT_THREW', 'LICENCE_APPCONTEXT_NOT_WIRED', 'LICENCE_TEST_SOURCE_ACTIVE', 'LICENCE_TEST_SOURCE_REFUSED_PRODUCTION', 'LICENCE_TEST_SOURCE_REFUSED_ENVIRONMENT_UNKNOWN', 'LICENCE_CACHE_SERVED', 'LICENCE_CACHE_STALE', 'LICENCE_CACHE_WRITE_FAILED'] as const);

export interface LicenceEvidenceDeps {
  readonly build: { readonly enabled: boolean };
  readonly clock: { nowMs(): number };
  /** Lazy: only constructed when an observation is actually needed. */
  readonly kv: () => KvStore;
  readonly requestAtlassian?: RequestAtlassianFn;
  readonly coordinator?: RefreshCoordinator;
  /** R77: the `getAppContext()` binding (infra/enterprise/licenceAppContext.ts). Consulted only in a licensing-enabled build, or to read `environmentType` for a test source. */
  readonly appContext?: () => AppContextLicenceView;
  /** R77 TESTS ONLY: an injected licence value. Production wiring never supplies it (pinned by a test); it is honoured ONLY when `getAppContext().environmentType` is DEVELOPMENT or STAGING, and never replaces a real platform value. */
  readonly testSource?: () => unknown;
}
export type LicenceInvocationKind = 'RESOLVER' | 'ASYNC';

const withAnomalies = (e: LicenceEvidence, extra: readonly string[]): LicenceEvidence => (extra.length === 0 ? e : Object.freeze({ ...e, anomalies: Object.freeze(Array.from(new Set([...extra, ...e.anomalies])).slice(0, 8)) }));

type AppContextRead = { readonly kind: 'OK'; readonly view: AppContextLicenceView } | { readonly kind: 'THREW' } | { readonly kind: 'NOT_WIRED' };
function readAppContext(d: LicenceEvidenceDeps): AppContextRead {
  if (typeof d.appContext !== 'function') return { kind: 'NOT_WIRED' };
  try { const v = d.appContext(); return v !== null && typeof v === 'object' ? { kind: 'OK', view: v } : { kind: 'THREW' }; } catch { return { kind: 'THREW' }; }
}
const envOf = (r: AppContextRead): string | null => (r.kind === 'OK' && typeof r.view.environmentType === 'string' ? r.view.environmentType.trim().toUpperCase() : null);

export async function obtainLicenceEvidence(contextLicense: unknown, kind: LicenceInvocationKind, d: LicenceEvidenceDeps): Promise<LicenceEvidence> {
  try {
    // (1) context.license: the trusted invocation context, when the platform supplies it. Wins; nothing else is asked.
    if (contextLicense !== undefined) return platformContextEvidence(contextLicense);
    const notes: string[] = [];
    // (2) getAppContext().license, server-side (documented for scheduled triggers by Atlassian staff; the event reference lists no `license`). Only a licensing-enabled build asks.
    let ac: AppContextRead | null = null;
    if (d.build.enabled === true || typeof d.testSource === 'function') ac = readAppContext(d);
    if (d.build.enabled === true && ac !== null) {
      if (ac.kind === 'OK' && ac.view.license !== undefined) {
        const ev = appContextEvidence(ac.view.license, d.clock.nowMs());
        // write-through: the answer becomes the (3) cache so a later invocation whose retrieval fails can serve it for the explicit TTL. Best effort; only a clean, minimal value is cached.
        return withAnomalies(ev, await writeThrough(d, ac.view.license));
      }
      if (ac.kind === 'THREW') notes.push('LICENCE_APPCONTEXT_THREW'); else if (ac.kind === 'NOT_WIRED') notes.push('LICENCE_APPCONTEXT_NOT_WIRED');
    }
    // Test source: explicitly restricted to authorised NON-PRODUCTION contexts, verified through getAppContext().environmentType. Never replaces a real value (1)/(2).
    if (typeof d.testSource === 'function') {
      const env = envOf(ac ?? { kind: 'NOT_WIRED' });
      if (env !== null && TEST_SOURCE_ENVIRONMENTS.includes(env)) return withAnomalies(Object.freeze({ raw: d.testSource(), status: 'FRESH' as const, source: 'TEST_INJECTION' as const, observedAtMs: null, anomalies: Object.freeze(['LICENCE_TEST_SOURCE_ACTIVE']) }), notes);
      notes.push(env === 'PRODUCTION' ? 'LICENCE_TEST_SOURCE_REFUSED_PRODUCTION' : 'LICENCE_TEST_SOURCE_REFUSED_ENVIRONMENT_UNKNOWN');   // refused: the real sources decide
    }
    if (d.build.enabled !== true) return withAnomalies(kind === 'RESOLVER' ? platformContextEvidence(undefined) : missingEvidence('LICENCE_ABSENT_IN_ASYNC_CONTEXT'), notes);   // FREE build: unchanged
    const failedRetrieval = notes.includes('LICENCE_APPCONTEXT_THREW');
    // (3) cache with an explicit TTL, (4) the License API (cached, one reservation per 5 minutes per installation) through the existing adapter.
    if (typeof d.requestAtlassian !== 'function') {
      const cached = await readCache(createLicenceCacheStore(d.kv()), d.clock.nowMs());
      if (cached !== null) return withAnomalies(cached, notes);
      return failedRetrieval ? unavailableEvidence('LICENCE_APPCONTEXT_THREW') : withAnomalies(missingEvidence('LICENCE_OBSERVATION_NOT_WIRED'), notes);
    }
    const port = createLicenseApiAdapter({ enabled: true, requestAtlassian: d.requestAtlassian, clock: d.clock, cache: createLicenceCacheStore(d.kv()), coordinator: d.coordinator ?? createLicenceRefreshCoordinator() });
    const r = await port.fetchLicense();
    const observedAtMs = typeof r.observedAtMs === 'number' ? r.observedAtMs : null;
    if (r.outcome === 'OK') return withAnomalies(Object.freeze({ raw: r.raw, status: r.stale ? 'STALE' as const : 'FRESH' as const, source: 'INSTALLATION_OBSERVATION' as const, observedAtMs, anomalies: Object.freeze(r.stale ? ['LICENCE_FALLBACK_STALE'] : []) }), notes);
    if (r.outcome === 'NOT_FOUND') return withAnomalies(Object.freeze({ raw: undefined, status: 'FRESH' as const, source: 'INSTALLATION_OBSERVATION' as const, observedAtMs, anomalies: Object.freeze([] as string[]) }), notes);
    return withAnomalies(unavailableEvidence(`LICENCE_FALLBACK_${r.outcome}`), notes);
  } catch {
    return unavailableEvidence('LICENCE_EVIDENCE_FAILED');
  }
}

/** Best effort: a clean value is cached (minimised); a malformed one or a failing store caches nothing and never changes the answer. */
async function writeThrough(d: LicenceEvidenceDeps, license: unknown): Promise<readonly string[]> {
  try {
    if (readLicenseSnapshot(license).malformed) return [];
    await createLicenceCacheStore(d.kv()).set({ fetchedAtMs: d.clock.nowMs(), outcome: 'OK', raw: minimiseLicence(license) });
    return [];
  } catch { return ['LICENCE_CACHE_WRITE_FAILED']; }   // typed note on the (still FRESH) evidence; the answer itself is unaffected
}

/** (3) The cached observation with its explicit TTL (LICENCE_TTL_MS fresh, then LICENCE_STALE_WINDOW_MS stale, then nothing). A stale answer is never reported as active (classifyEntitlement). */
async function readCache(cache: LicenceCacheStore, nowMs: number): Promise<LicenceEvidence | null> {
  let c; let cacheReadFailed = false;
  try { c = await cache.get(); } catch { cacheReadFailed = true; }   // an unreadable cache is a miss (the caller then fails closed)
  if (cacheReadFailed || c === undefined) return null;
  const f = licenceFreshnessOf(nowMs - c.fetchedAtMs, LICENCE_TTL_MS, LICENCE_STALE_WINDOW_MS);
  if (f === null || (f === 'STALE' && c.outcome !== 'OK')) return null;
  return Object.freeze({ raw: c.raw, status: f, source: 'INSTALLATION_OBSERVATION' as const, observedAtMs: c.fetchedAtMs, anomalies: Object.freeze([f === 'STALE' ? 'LICENCE_CACHE_STALE' : 'LICENCE_CACHE_SERVED']) });
}
/** The resolver-side port: `read` (the trusted context value, unchanged) and `evidence`. */
export function createLicenceEvidenceSource(d: LicenceEvidenceDeps) {
  const ctxOf = (request: unknown): unknown => { const c = request !== null && typeof request === 'object' ? (request as { context?: unknown }).context : undefined; return c !== null && typeof c === 'object' ? (c as { license?: unknown }).license : undefined; };
  // One answer per request object (a per-source WeakMap, not module state): the guard, the central decision and the handler of ONE invocation share it, so an invocation never asks twice.
  const memo = new WeakMap<object, Promise<LicenceEvidence>>();
  const evidence = (request: unknown): Promise<LicenceEvidence> => {
    if (request === null || typeof request !== 'object') return obtainLicenceEvidence(undefined, 'RESOLVER', d);
    let p = memo.get(request); if (p === undefined) { p = obtainLicenceEvidence(ctxOf(request), 'RESOLVER', d); memo.set(request, p); }
    return p;
  };
  return Object.freeze({ read: ctxOf, evidence });
}

