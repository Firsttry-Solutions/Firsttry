/**
 * R76 entitlement FRESHNESS AND GRACE POLICY for licence evidence that did not come from the invocation's own `context.license` (the Forge License API fallback cache).
 * Pure: no I/O, no clock, no @forge import. Constants are the documented limits; the adapter clamps its configuration to them.
 *
 *   evidence age (now - fetchedAt)   freshness   meaning
 *   age <= TTL (1 h, the API page's "about hourly")      FRESH     normal entitlement
 *   TTL < age < TTL + STALE_WINDOW (30 min)              STALE     reported as reason LICENCE_STALE (state UNKNOWN), NEVER as ACTIVE (LICENSED/TRIAL)
 *   age >= TTL + STALE_WINDOW, or no usable answer       (none)    UNKNOWN (anomaly LICENCE_FALLBACK_*), nothing is served
 *
 * What a STALE snapshot may do (`licenceWorkDecision`): continue or complete previously authorised work, run integrity-critical transactions, and give access to,
 * verify, delete and export existing evidence (export also survives a lapse; see the EVIDENCE_EXPORT rule below; the per-resolver-key decision is `licenceLapsePolicy.ts`). It may NOT start new paid work (new collection run, new automatic verification or briefing generation). The free floor,
 * integrity and privacy operations (access, verification, deletion/erasure of existing records) are never blocked by freshness or by a lapsed premium licence.
 * `capabilityTiers.ts` stays the authority on which operations are paid; this module only adds the staleness rule on top of the entitlement.
 */
export const LICENCE_TTL_MS = 3_600_000;
export const LICENCE_STALE_WINDOW_MS = 1_800_000;
export type LicenceFreshness = 'FRESH' | 'STALE';

/**
 * R76f LICENCE EVIDENCE (fail closed). Every place that decides on a licence receives a `LicenceEvidence`: the licence value PLUS how trustworthy it is. There is no default: an absent, throwing,
 * rejecting or malformed evidence source is UNAVAILABLE and never FRESH (the earlier optional freshness port defaulted to FRESH and treated a throwing port as FRESH).
 *   FRESH        the value is the trusted platform context licence (`context.license`, documented semantics), or an installation observation younger than the TTL
 *   STALE        an installation observation past its TTL, inside the stale window (never reported as active; continuation of authorised work only)
 *   MISSING      no evidence exists and none could be asked for (commercial build: no context licence, no usable observation; scheduled or queue context that carries none)
 *   UNAVAILABLE  evidence was asked for and could not be obtained (License API error/429 without a usable observation, thrown or malformed port, cache unreadable)
 * MALFORMED, INACTIVE and EXPIRED are classified from the value itself by the entitlement mapper (reasons MALFORMED_LICENSE, INACTIVE, EXPIRED).
 */
export const LICENCE_EVIDENCE_STATUSES = ['FRESH', 'STALE', 'MISSING', 'UNAVAILABLE'] as const;
export type LicenceEvidenceStatus = typeof LICENCE_EVIDENCE_STATUSES[number];
export const LICENCE_EVIDENCE_SOURCES = ['PLATFORM_CONTEXT', 'APP_CONTEXT', 'INSTALLATION_OBSERVATION', 'TEST_INJECTION', 'NONE'] as const;
export type LicenceEvidenceSource = typeof LICENCE_EVIDENCE_SOURCES[number];
export interface LicenceEvidence {
  /** The licence value (a `context.license` shape) to hand to the entitlement mapper; undefined = "no licence object" (documented free / never licensed). */
  readonly raw: unknown;
  readonly status: LicenceEvidenceStatus;
  readonly source: LicenceEvidenceSource;
  /** When an installation observation was obtained (ms); null for the platform context and for no evidence. */
  readonly observedAtMs: number | null;
  readonly anomalies: readonly string[];
}
export const unavailableEvidence = (why: string): LicenceEvidence => Object.freeze({ raw: undefined, status: 'UNAVAILABLE' as const, source: 'NONE' as const, observedAtMs: null, anomalies: Object.freeze([why]) });
export const missingEvidence = (why: string): LicenceEvidence => Object.freeze({ raw: undefined, status: 'MISSING' as const, source: 'NONE' as const, observedAtMs: null, anomalies: Object.freeze([why]) });
/** R77: `getAppContext().license` read server-side in the invocation (documented runtime API). FRESH: it is the platform's own answer for this invocation. */
export const appContextEvidence = (raw: unknown, nowMs: number): LicenceEvidence => Object.freeze({ raw, status: 'FRESH' as const, source: 'APP_CONTEXT' as const, observedAtMs: nowMs, anomalies: Object.freeze([] as string[]) });
export const platformContextEvidence = (raw: unknown): LicenceEvidence => Object.freeze({ raw, status: 'FRESH' as const, source: 'PLATFORM_CONTEXT' as const, observedAtMs: null, anomalies: Object.freeze([] as string[]) });

/** Validate whatever an evidence port returned. Anything that is not exactly the documented shape is UNAVAILABLE (never FRESH). */
export function normaliseLicenceEvidence(v: unknown): LicenceEvidence {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return unavailableEvidence('LICENCE_EVIDENCE_MALFORMED');
  const e = v as { raw?: unknown; status?: unknown; source?: unknown; observedAtMs?: unknown; anomalies?: unknown };
  if (!(LICENCE_EVIDENCE_STATUSES as readonly unknown[]).includes(e.status) || !(LICENCE_EVIDENCE_SOURCES as readonly unknown[]).includes(e.source)) return unavailableEvidence('LICENCE_EVIDENCE_MALFORMED');
  if (e.observedAtMs !== null && e.observedAtMs !== undefined && (typeof e.observedAtMs !== 'number' || !Number.isFinite(e.observedAtMs))) return unavailableEvidence('LICENCE_EVIDENCE_MALFORMED');
  const anomalies = Array.isArray(e.anomalies) ? e.anomalies.filter((a): a is string => typeof a === 'string').slice(0, 8) : [];
  return Object.freeze({ raw: e.raw, status: e.status as LicenceEvidenceStatus, source: e.source as LicenceEvidenceSource, observedAtMs: typeof e.observedAtMs === 'number' ? e.observedAtMs : null, anomalies: Object.freeze(anomalies) });
}

/**
 * The ONE way a decision obtains evidence: from an injected port (`{ evidence(request) }`). An absent port, a throw, a rejection or a malformed answer is UNAVAILABLE. Never FRESH by default.
 * (The per-invocation memo lives in infra/enterprise/licenceEvidence.ts: the domain keeps no module state.)
 */
export async function resolveLicenceEvidence(port: unknown, request: unknown): Promise<LicenceEvidence> {
  const fn = port !== null && typeof port === 'object' ? (port as { evidence?: unknown }).evidence : undefined;
  if (typeof fn !== 'function') return unavailableEvidence('LICENCE_EVIDENCE_PORT_ABSENT');
  try { return normaliseLicenceEvidence(await (fn as (r: unknown) => unknown).call(port, request)); }
  catch { return unavailableEvidence('LICENCE_EVIDENCE_PORT_FAILED'); }
}

/** Freshness of evidence of age `ageMs`, or null when it is too old or the age is negative (clock went backwards: never fresh). */
export function licenceFreshnessOf(ageMs: number, ttlMs: number = LICENCE_TTL_MS, staleWindowMs: number = LICENCE_STALE_WINDOW_MS): LicenceFreshness | null {
  if (!Number.isFinite(ageMs) || ageMs < 0) return null;
  if (ageMs < ttlMs) return 'FRESH';
  return ageMs < ttlMs + staleWindowMs ? 'STALE' : null;
}

export const LICENCE_WORK_CLASSES = ['NEW_PAID_WORK', 'CONTINUE_AUTHORISED_WORK', 'INTEGRITY_CRITICAL', 'EVIDENCE_ACCESS', 'EVIDENCE_VERIFICATION', 'EVIDENCE_DELETION', 'EVIDENCE_EXPORT', 'FREE_FLOOR'] as const;
export type LicenceWorkClass = typeof LICENCE_WORK_CLASSES[number];
/** Never blocked by freshness or by a lapsed premium licence. */
const NEVER_BLOCKED: ReadonlySet<LicenceWorkClass> = new Set(['FREE_FLOOR', 'INTEGRITY_CRITICAL', 'EVIDENCE_ACCESS', 'EVIDENCE_VERIFICATION', 'EVIDENCE_DELETION']);

export interface LicenceWorkDecision { readonly allowed: boolean; readonly code: 'NOT_BLOCKED_BY_LICENCE' | 'STALE_WINDOW_CONTINUATION' | 'LICENCE_STALE_NO_NEW_PAID_WORK' | 'ENTITLED' | 'LICENCE_NOT_ACTIVE' | 'EXISTING_EVIDENCE_EXPORT' }
/** `a` is an entitlement assessment: a stale-but-active snapshot arrives as `{ state: 'UNKNOWN', reason: 'LICENCE_STALE' }`. Fail closed for anything unrecognised. */
export function licenceWorkDecision(a: { readonly state: string; readonly reason: string }, work: LicenceWorkClass): LicenceWorkDecision {
  if (!(LICENCE_WORK_CLASSES as readonly string[]).includes(work)) return { allowed: false, code: 'LICENCE_NOT_ACTIVE' };
  if (NEVER_BLOCKED.has(work)) return { allowed: true, code: 'NOT_BLOCKED_BY_LICENCE' };
  // R76 owner directive E: export of EXISTING stored evidence survives a lapse, a stale or unavailable answer and a malformed one (a customer who may have paid is never locked out of their own evidence).
  // The one refusal is an installation that was NEVER licensed (reason LICENSE_UNDEFINED): the verifiable pack format is the paid variant for them. Evidence stored by the free floor stays exportable in format 4.
  if (work === 'EVIDENCE_EXPORT') return a.reason === 'LICENSE_UNDEFINED' ? { allowed: false, code: 'LICENCE_NOT_ACTIVE' } : { allowed: true, code: a.reason === 'LICENCE_STALE' ? 'STALE_WINDOW_CONTINUATION' : (a.state === 'LICENSED' || a.state === 'TRIAL') ? 'ENTITLED' : 'EXISTING_EVIDENCE_EXPORT' };
  if (a.reason === 'LICENCE_STALE') {
    return work === 'CONTINUE_AUTHORISED_WORK' ? { allowed: true, code: 'STALE_WINDOW_CONTINUATION' } : { allowed: false, code: 'LICENCE_STALE_NO_NEW_PAID_WORK' };
  }
  return a.state === 'LICENSED' || a.state === 'TRIAL' ? { allowed: true, code: 'ENTITLED' } : { allowed: false, code: 'LICENCE_NOT_ACTIVE' };
}
