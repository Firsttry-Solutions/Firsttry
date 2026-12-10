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
import { missingEvidence, platformContextEvidence, unavailableEvidence, type LicenceEvidence } from '../../domain/enterprise/licenceFreshness';
import { createLicenseApiAdapter, type RefreshCoordinator, type RequestAtlassianFn } from './licenseApiAdapter';
import { createLicenceCacheStore, createLicenceRefreshCoordinator } from './licenceCoordination';

export interface LicenceEvidenceDeps {
  readonly build: { readonly enabled: boolean };
  readonly clock: { nowMs(): number };
  /** Lazy: only constructed when an observation is actually needed. */
  readonly kv: () => KvStore;
  readonly requestAtlassian?: RequestAtlassianFn;
  readonly coordinator?: RefreshCoordinator;
}
export type LicenceInvocationKind = 'RESOLVER' | 'ASYNC';

export async function obtainLicenceEvidence(contextLicense: unknown, kind: LicenceInvocationKind, d: LicenceEvidenceDeps): Promise<LicenceEvidence> {
  try {
    if (contextLicense !== undefined) return platformContextEvidence(contextLicense);
    if (d.build.enabled !== true) return kind === 'RESOLVER' ? platformContextEvidence(undefined) : missingEvidence('LICENCE_ABSENT_IN_ASYNC_CONTEXT');
    if (typeof d.requestAtlassian !== 'function') return missingEvidence('LICENCE_OBSERVATION_NOT_WIRED');
    const port = createLicenseApiAdapter({ enabled: true, requestAtlassian: d.requestAtlassian, clock: d.clock, cache: createLicenceCacheStore(d.kv()), coordinator: d.coordinator ?? createLicenceRefreshCoordinator() });
    const r = await port.fetchLicense();
    const observedAtMs = typeof r.observedAtMs === 'number' ? r.observedAtMs : null;
    if (r.outcome === 'OK') return Object.freeze({ raw: r.raw, status: r.stale ? 'STALE' as const : 'FRESH' as const, source: 'INSTALLATION_OBSERVATION' as const, observedAtMs, anomalies: Object.freeze(r.stale ? ['LICENCE_FALLBACK_STALE'] : []) });
    if (r.outcome === 'NOT_FOUND') return Object.freeze({ raw: undefined, status: 'FRESH' as const, source: 'INSTALLATION_OBSERVATION' as const, observedAtMs, anomalies: Object.freeze([] as string[]) });
    return unavailableEvidence(`LICENCE_FALLBACK_${r.outcome}`);
  } catch {
    return unavailableEvidence('LICENCE_EVIDENCE_FAILED');
  }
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

