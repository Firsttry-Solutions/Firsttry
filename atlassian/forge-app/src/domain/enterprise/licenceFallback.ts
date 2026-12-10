/**
 * R75 licence fallback PORT and reconciliation rules (pure; no @forge import, no I/O, no clock). The fallback is the official Forge License API
 * (GET /forge/app/v1/license, docs/enterprise/LICENCE_API_FALLBACK.md). It feeds the SAME entitlement engine (`readLicenseSnapshot` / `classifyEntitlement`), never a second one.
 * Fail closed: anything that is not a clean answer becomes UNKNOWN, and UNKNOWN never allows a paid feature (the free floor is untouched).
 */
import type { LicenceFreshness } from './licenceFreshness';
export type FallbackOutcome = 'OK' | 'NOT_FOUND' | 'RATE_LIMITED' | 'ERROR' | 'UNAVAILABLE';
export interface LicenceFallbackResult {
  readonly source: 'FALLBACK_API';
  readonly outcome: FallbackOutcome;
  /** The `data` object for OK; `undefined` for NOT_FOUND (documented "no licence"); undefined otherwise. Always passed through readLicenseSnapshot by the caller. */
  readonly raw: unknown | undefined;
  readonly fromCache: boolean;
  readonly stale: boolean;
  readonly reason: string;
  /** R76f provenance: when the answer was obtained from Atlassian (ms), for an OK / NOT_FOUND answer served fresh or stale. */
  readonly observedAtMs?: number;
}
export interface LicenceFallbackPort { fetchLicense(): Promise<LicenceFallbackResult> }

/** `null` is not a plain object, so readLicenseSnapshot classifies it malformed -> UNKNOWN (fail closed). */
export const UNKNOWN_LICENCE_VALUE: unknown = null;

export interface ResolvedLicence {
  readonly raw: unknown; readonly source: 'CONTEXT' | 'FALLBACK_API' | 'NONE'; readonly anomalies: readonly string[];
  /** STALE only for an answer served from the fallback cache past its TTL: pass it to `classifyEntitlement` so it is never reported as active (R76 policy, licenceFreshness.ts). */
  readonly freshness: LicenceFreshness;
}

const activeOf = (v: unknown): boolean | null | 'BAD' => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (typeof (v as { active?: unknown }).active === 'boolean' ? (v as { active: boolean }).active : null) : 'BAD');

/**
 * Evidence rules. `contextRaw` is the server-side `context.license` (never a client payload). `fallback` is the License API result, or null when it was not consulted.
 *  - context present: it wins; the fallback is not needed. If a fallback answer was nevertheless obtained and its `active` contradicts the context -> UNKNOWN + anomaly (never grants).
 *  - context absent and no fallback (adapter off / not consulted): absent (today's behaviour: UNLICENSED).
 *  - context absent and fallback OK: the fallback data; NOT_FOUND: absent; RATE_LIMITED / ERROR / UNAVAILABLE: UNKNOWN + anomaly.
 */
export function reconcileLicence(contextRaw: unknown, fallback: LicenceFallbackResult | null): ResolvedLicence {
  if (contextRaw !== undefined) {
    if (fallback !== null && fallback.outcome === 'OK') {
      const c = activeOf(contextRaw), f = activeOf(fallback.raw);
      if (c !== f) return { raw: UNKNOWN_LICENCE_VALUE, source: 'NONE', anomalies: ['LICENCE_SOURCE_CONFLICT'], freshness: 'FRESH' };
    }
    return { raw: contextRaw, source: 'CONTEXT', anomalies: [], freshness: 'FRESH' };
  }
  if (fallback === null) return { raw: undefined, source: 'NONE', anomalies: [], freshness: 'FRESH' };
  if (fallback.outcome === 'OK') return { raw: fallback.raw, source: 'FALLBACK_API', anomalies: fallback.stale ? ['LICENCE_FALLBACK_STALE'] : [], freshness: fallback.stale ? 'STALE' : 'FRESH' };
  if (fallback.outcome === 'NOT_FOUND') return { raw: undefined, source: 'FALLBACK_API', anomalies: [], freshness: 'FRESH' };
  return { raw: UNKNOWN_LICENCE_VALUE, source: 'NONE', anomalies: [`LICENCE_FALLBACK_${fallback.outcome}`], freshness: 'FRESH' };
}

/**
 * The scheduled / pump entry: the licence value to hand to `licenseRaw`. The port is consulted ONLY when `context.license` is absent AND a port was supplied
 * (default: none, so production behaviour is unchanged). A thrown port error is UNKNOWN.
 */
export async function resolveScheduledLicence(contextRaw: unknown, port: LicenceFallbackPort | undefined): Promise<ResolvedLicence> {
  if (contextRaw !== undefined || port === undefined) return reconcileLicence(contextRaw, null);
  try { return reconcileLicence(undefined, await port.fetchLicense()); }
  catch { return { raw: UNKNOWN_LICENCE_VALUE, source: 'NONE', anomalies: ['LICENCE_FALLBACK_ERROR'], freshness: 'FRESH' }; }
}
