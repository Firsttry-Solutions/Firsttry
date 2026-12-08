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
