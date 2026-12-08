/**
 * SHARED licence-to-entitlement mapper (R66 integration owner; moved verbatim from the Lane 5 licensing adapter so there is exactly ONE mapper: `assurance/licensing.ts`
 * re-exports it and every lane imports from here or from there, never a second implementation). Pure: no I/O, no clock, no storage, nothing is activated.
 *
 *  - The licence value is read ONLY from the server-side Forge context object (`request.context.license`). The invoke payload, top-level request fields that a client
 *    can spread into the request, and browser `view.getContext()` are never read.
 *  - Every malformed shape fails closed: it is classified UNKNOWN, and UNKNOWN never allows a paid feature.
 *  - `active` is the only documented authority. `trialEndDate` / `subscriptionEndDate` select the lapse reason (EXPIRED versus INACTIVE) and are display-only.
 *  - Unlicensed means FREE FEATURES ONLY, never a broken app (see capabilityTiers.ts for the explicit FREE / PAID table).
 */
import type { EntitlementState, LicenseSnapshot } from './sharedContracts';
import type { LicenceEvidenceStatus } from './licenceFreshness';

// ---- reading the license ------------------------------------------------------------------------------------------------------------------------------

/**
 * The fields of Forge `License` / `LicenseDetails` (app-context-api and app-editions pages, fetched 2026-12-08; docs/enterprise/LICENCE_CONTRACT.md). `isActive` is documented
 * but deprecated (never an authority); `capabilitySet` is the edition marker (never an authority either: only `active` decides). Extending this list is a conscious data change.
 */
export const DOCUMENTED_LICENSE_FIELDS = Object.freeze(['active', 'isActive', 'capabilitySet', 'billingPeriod', 'ccpEntitlementId', 'ccpEntitlementSlug', 'isEvaluation', 'subscriptionEndDate', 'supportEntitlementNumber', 'trialEndDate', 'type'] as const);
const DOCUMENTED = new Set<string>(DOCUMENTED_LICENSE_FIELDS);
const STRING_FIELDS = ['billingPeriod', 'ccpEntitlementId', 'ccpEntitlementSlug', 'supportEntitlementNumber', 'type'] as const;
/** Documented capabilitySet values (app-editions page; the docs show a stray trailing space on one, so comparison trims). Anything else is unrecognised and fails closed. */
export const KNOWN_CAPABILITY_SETS = Object.freeze(['capabilitystandard', 'capabilityadvanced'] as const);
const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'] as const;
const DATE_FIELDS = ['subscriptionEndDate', 'trialEndDate'] as const;

export type LicenseRead =
  | { malformed: false; snapshot: LicenseSnapshot; /** informational only, never affects entitlement */ diagnostics?: readonly string[] }
  | { malformed: true; snapshot: LicenseSnapshot; problems: readonly string[] };

const MALFORMED_SNAPSHOT: LicenseSnapshot = Object.freeze({ present: true, active: null, isEvaluation: null, trialEndDate: null, subscriptionEndDate: null });
const ABSENT_SNAPSHOT: LicenseSnapshot = Object.freeze({ present: false, active: null, isEvaluation: null, trialEndDate: null, subscriptionEndDate: null });
const malformed = (...problems: string[]): LicenseRead => ({ malformed: true, snapshot: MALFORMED_SNAPSHOT, problems });

export const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};

/**
 * Parse a license value taken from the server-side context. `undefined` means "no license object" (free, unlisted, unsubscribed, development, staging).
 * Anything else that is not exactly a documented LicenseDetails shape is malformed and can never produce `active: true`.
 */
export function readLicenseSnapshot(raw: unknown): LicenseRead {
  if (raw === undefined) return { malformed: false, snapshot: ABSENT_SNAPSHOT };
  if (!isPlainObject(raw)) return malformed('LICENSE_NOT_AN_OBJECT');
  if (Object.getOwnPropertySymbols(raw).length > 0) return malformed('LICENSE_HAS_SYMBOL_KEYS');
  const problems: string[] = [];
  const diagnostics: string[] = [];
  for (const k of Object.keys(raw)) {
    if ((FORBIDDEN_KEYS as readonly string[]).includes(k)) problems.push('LICENSE_PROTO_KEY');
    else if (!DOCUMENTED.has(k)) diagnostics.push('LICENSE_UNKNOWN_FIELD_IGNORED');
  }
  const caps = raw.capabilitySet;
  if (caps !== undefined && caps !== null) {
    if (typeof caps !== 'string') problems.push('LICENSE_CAPABILITYSET_NOT_STRING');
    else if (!(KNOWN_CAPABILITY_SETS as readonly string[]).includes(caps.trim().toLowerCase())) problems.push('LICENSE_CAPABILITYSET_UNRECOGNISED');
  }
  if (raw.isActive !== undefined && raw.isActive !== null && typeof raw.isActive !== 'boolean') problems.push('LICENSE_ACTIVE_NOT_BOOLEAN');
  const active = raw.active;
  if (active !== undefined && typeof active !== 'boolean') problems.push('LICENSE_ACTIVE_NOT_BOOLEAN');
  const evaluation = raw.isEvaluation;
  if (evaluation !== undefined && evaluation !== null && typeof evaluation !== 'boolean') problems.push('LICENSE_EVALUATION_NOT_BOOLEAN');
  for (const f of STRING_FIELDS) if (raw[f] !== undefined && raw[f] !== null && typeof raw[f] !== 'string') problems.push('LICENSE_FIELD_NOT_STRING');
  const dates: Record<string, string | null> = { subscriptionEndDate: null, trialEndDate: null };
  for (const f of DATE_FIELDS) {
    const v = raw[f];
    if (v === undefined || v === null) continue;   // documented optional metadata is nullable: null means "not set", never malformed
    if (typeof v !== 'string' || !Number.isFinite(Date.parse(v))) problems.push('LICENSE_DATE_INVALID');
    else dates[f] = v;
  }
  if (problems.length > 0) return malformed(...Array.from(new Set(problems)).sort());
  return {
    malformed: false,
    diagnostics: Array.from(new Set(diagnostics)),
    snapshot: Object.freeze({
      present: true,
      active: typeof active === 'boolean' ? active : null,
      isEvaluation: typeof evaluation === 'boolean' ? evaluation : null,
      trialEndDate: dates.trialEndDate,
      subscriptionEndDate: dates.subscriptionEndDate,
    }),
  };
}

/**
 * The only way a resolver request is turned into a license value: `request.context.license`. Nothing else on the request is consulted, because a
 * client controls the payload and (in this repository's request spread) top-level request fields too.
 */
export function readLicenseFromRequest(request: unknown): LicenseRead {
  if (request === null || typeof request !== 'object') return { malformed: false, snapshot: ABSENT_SNAPSHOT };
  const ctx = (request as { context?: unknown }).context;
  if (ctx === null || typeof ctx !== 'object') return { malformed: false, snapshot: ABSENT_SNAPSHOT };
  return readLicenseSnapshot((ctx as { license?: unknown }).license);
}

// ---- classification ------------------------------------------------------------------------------------------------------------------------------------

export type EntitlementReason = 'ACTIVE_PAID' | 'ACTIVE_EVALUATION' | 'INACTIVE' | 'EXPIRED' | 'LICENSE_UNDEFINED' | 'ACTIVE_FLAG_MISSING' | 'MALFORMED_LICENSE' | 'LICENCE_STALE' | 'LICENCE_MISSING' | 'LICENCE_UNAVAILABLE';
export type LapseKind = 'NONE' | 'INACTIVE' | 'EXPIRED';
export interface EntitlementAssessment {
  readonly state: EntitlementState;
  readonly reason: EntitlementReason;
  readonly lapse: LapseKind;
  /** Display only. */
  readonly displayTrialEndDate: string | null;
  readonly displaySubscriptionEndDate: string | null;
  readonly anomalies: readonly string[];
}

/**
 * `freshness` (R76, default FRESH) says how old the evidence is. STALE evidence (the licence fallback cache past its TTL, inside the stale window) can never be
 * reported as active: a stale answer that would be LICENSED or TRIAL is reported as state UNKNOWN, reason LICENCE_STALE (callers distinguish it through the reason and
 * the LICENCE_STALE anomaly; `licenceWorkDecision` says what it may still do). Stale evidence of a lapse stays a lapse (restrictive is safe).
 */
export function classifyEntitlement(read: LicenseRead, nowMs: number, freshness: LicenceEvidenceStatus = 'FRESH'): EntitlementAssessment {
  // R76f: the default FRESH exists only for the pure mapping of a value whose provenance the caller has already established (a test, or the trusted platform context). Every production decision point
  // passes the status of a `LicenceEvidence` explicitly (a test pins this). MISSING and UNAVAILABLE evidence is UNKNOWN whatever value came with it; an unrecognised status is UNAVAILABLE.
  if (freshness === 'MISSING' || freshness === 'UNAVAILABLE' || (freshness !== 'FRESH' && freshness !== 'STALE')) {
    const reason = freshness === 'MISSING' ? 'LICENCE_MISSING' : 'LICENCE_UNAVAILABLE';
    return { state: 'UNKNOWN', reason, lapse: 'NONE', displayTrialEndDate: null, displaySubscriptionEndDate: null, anomalies: [reason] };
  }
  const a = classifyFresh(read, nowMs);
  if (freshness === 'STALE' && (a.state === 'LICENSED' || a.state === 'TRIAL')) return { ...a, state: 'UNKNOWN', reason: 'LICENCE_STALE', anomalies: ['LICENCE_STALE', ...a.anomalies] };
  return a;
}
function classifyFresh(read: LicenseRead, nowMs: number): EntitlementAssessment {
  const none = { displayTrialEndDate: null, displaySubscriptionEndDate: null, anomalies: [] as string[] };
  if (read.malformed) return { state: 'UNKNOWN', reason: 'MALFORMED_LICENSE', lapse: 'NONE', ...none, anomalies: [...read.problems] };
  const s = read.snapshot;
  if (!s.present) return { state: 'UNLICENSED', reason: 'LICENSE_UNDEFINED', lapse: 'NONE', ...none };
  const display = { displayTrialEndDate: s.trialEndDate, displaySubscriptionEndDate: s.subscriptionEndDate };
  const info: string[] = [...(("diagnostics" in read ? read.diagnostics : undefined) ?? [])];
  if (s.active === null) return { state: 'UNKNOWN', reason: 'ACTIVE_FLAG_MISSING', lapse: 'NONE', ...display, anomalies: info };
  const ends = [s.trialEndDate, s.subscriptionEndDate].filter((d): d is string => d !== null).map((d) => Date.parse(d));
  const pastEnd = ends.some((e) => e <= nowMs);
  if (s.active) {
    const anomalies = pastEnd ? ['END_DATE_IN_PAST_WHILE_ACTIVE', ...info] : info;
    return s.isEvaluation === true
      ? { state: 'TRIAL', reason: 'ACTIVE_EVALUATION', lapse: 'NONE', ...display, anomalies }
      : { state: 'LICENSED', reason: 'ACTIVE_PAID', lapse: 'NONE', ...display, anomalies };
  }
  return pastEnd
    ? { state: 'UNLICENSED', reason: 'EXPIRED', lapse: 'EXPIRED', ...display, anomalies: info }
    : { state: 'UNLICENSED', reason: 'INACTIVE', lapse: 'INACTIVE', ...display, anomalies: info };
}

/** Paid features are allowed by the entitlement alone for LICENSED and TRIAL; UNLICENSED and UNKNOWN never allow them (grace is decided separately). */
export const paidFeaturesAllowed = (a: EntitlementAssessment): boolean => a.state === 'LICENSED' || a.state === 'TRIAL';
