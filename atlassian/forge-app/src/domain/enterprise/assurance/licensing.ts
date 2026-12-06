/**
 * Lane 5 / native licensing adapter (pure; no I/O, no clock, no storage, no manifest change, nothing is activated by this module).
 *
 * Source of truth for the design: r63_option_a_preparation_package.md sections 3 to 5 and r64 capacity model protection P6.
 *  - The license value is read ONLY from the server-side Forge context object (`request.context.license`). The invoke payload, top-level request fields
 *    that a client can spread into the request, and browser `view.getContext()` are never read: the platform documents the resolver context as
 *    authorisation-safe and the browser context as modifiable.
 *  - Every malformed shape fails closed: it is classified UNKNOWN, and UNKNOWN never allows a paid feature.
 *  - `active` is the only documented authority. `trialEndDate` / `subscriptionEndDate` select the lapse reason (EXPIRED versus INACTIVE) and are
 *    carried for display; they never grant or remove access on their own (r63 3.3, U4).
 *  - Unlicensed means FREE FEATURES ONLY, never a broken app. The free floor (collection, coverage, recheck, format-4 export, deletion, reading and
 *    exporting stored evidence, offline verification) is never paywalled, also after a lapse (r63 3.4).
 *
 * EXISTING FREE INSTALLS: Atlassian's statements are inconsistent (r59b 2.7) and can be read three ways:
 *   (1) versioning page: customers who do not approve the new major version keep the free version running; nothing changes for them;
 *   (2) listing page: after licensing is enabled and the major is approved, an existing install is "unlicensed until the site admin subscribes";
 *   (3) Atlassian's recommendation to keep existing features free for a transition period (this is a developer decision, not a platform rule).
 * This module is correct under all three: an unlicensed install keeps every free-floor feature for ever, paid features need a subscription, and a
 * visible transition notice period (injected length) only informs the administrator. The app is never disabled, and no free feature is moved behind a
 * paywall by this table. Which reading Atlassian intends stays an owner question (L08); the policy here is the conservative common denominator.
 *
 * The observation record (`EntitlementObservation`) is a pure value the CALLER may persist; this module neither reads nor writes storage. It holds no
 * identifier and no personal data. With a grace length of 0 no record is needed at all.
 */
import type { Capability, EntitlementState, LicenseSnapshot } from '../sharedContracts';
import { CAPABILITIES } from '../sharedContracts';
import { deriveIdempotencyKey, type RecordKind } from '../governanceRecord';

// ---- reading the license ------------------------------------------------------------------------------------------------------------------------------

/** The fields of Forge `LicenseDetails` (runtime reference, fetched 2026-12-05). Extending this list is a conscious data change after re-reading the page. */
export const DOCUMENTED_LICENSE_FIELDS = Object.freeze(['active', 'billingPeriod', 'ccpEntitlementId', 'ccpEntitlementSlug', 'isEvaluation', 'subscriptionEndDate', 'supportEntitlementNumber', 'trialEndDate', 'type'] as const);
const DOCUMENTED = new Set<string>(DOCUMENTED_LICENSE_FIELDS);
const STRING_FIELDS = ['billingPeriod', 'ccpEntitlementId', 'ccpEntitlementSlug', 'supportEntitlementNumber', 'type'] as const;
const DATE_FIELDS = ['subscriptionEndDate', 'trialEndDate'] as const;

export type LicenseRead =
  | { malformed: false; snapshot: LicenseSnapshot }
  | { malformed: true; snapshot: LicenseSnapshot; problems: readonly string[] };

const MALFORMED_SNAPSHOT: LicenseSnapshot = Object.freeze({ present: true, active: null, isEvaluation: null, trialEndDate: null, subscriptionEndDate: null });
const ABSENT_SNAPSHOT: LicenseSnapshot = Object.freeze({ present: false, active: null, isEvaluation: null, trialEndDate: null, subscriptionEndDate: null });
const malformed = (...problems: string[]): LicenseRead => ({ malformed: true, snapshot: MALFORMED_SNAPSHOT, problems });

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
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
  for (const k of Object.keys(raw)) if (!DOCUMENTED.has(k)) problems.push('LICENSE_UNKNOWN_FIELD');
  if (Object.prototype.hasOwnProperty.call(raw, '__proto__')) problems.push('LICENSE_PROTO_KEY');
  const active = raw.active;
  if (active !== undefined && typeof active !== 'boolean') problems.push('LICENSE_ACTIVE_NOT_BOOLEAN');
  const evaluation = raw.isEvaluation;
  if (evaluation !== undefined && typeof evaluation !== 'boolean') problems.push('LICENSE_EVALUATION_NOT_BOOLEAN');
  for (const f of STRING_FIELDS) if (raw[f] !== undefined && typeof raw[f] !== 'string') problems.push('LICENSE_FIELD_NOT_STRING');
  const dates: Record<string, string | null> = { subscriptionEndDate: null, trialEndDate: null };
  for (const f of DATE_FIELDS) {
    const v = raw[f];
    if (v === undefined) continue;
    if (typeof v !== 'string' || !Number.isFinite(Date.parse(v))) problems.push('LICENSE_DATE_INVALID');
    else dates[f] = v;
  }
  if (problems.length > 0) return malformed(...Array.from(new Set(problems)).sort());
  return {
    malformed: false,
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

export type EntitlementReason = 'ACTIVE_PAID' | 'ACTIVE_EVALUATION' | 'INACTIVE' | 'EXPIRED' | 'LICENSE_UNDEFINED' | 'ACTIVE_FLAG_MISSING' | 'MALFORMED_LICENSE';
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

export function classifyEntitlement(read: LicenseRead, nowMs: number): EntitlementAssessment {
  const none = { displayTrialEndDate: null, displaySubscriptionEndDate: null, anomalies: [] as string[] };
  if (read.malformed) return { state: 'UNKNOWN', reason: 'MALFORMED_LICENSE', lapse: 'NONE', ...none, anomalies: [...read.problems] };
  const s = read.snapshot;
  if (!s.present) return { state: 'UNLICENSED', reason: 'LICENSE_UNDEFINED', lapse: 'NONE', ...none };
  const display = { displayTrialEndDate: s.trialEndDate, displaySubscriptionEndDate: s.subscriptionEndDate };
  if (s.active === null) return { state: 'UNKNOWN', reason: 'ACTIVE_FLAG_MISSING', lapse: 'NONE', ...display, anomalies: [] };
  const ends = [s.trialEndDate, s.subscriptionEndDate].filter((d): d is string => d !== null).map((d) => Date.parse(d));
  const pastEnd = ends.some((e) => e <= nowMs);
  if (s.active) {
    const anomalies = pastEnd ? ['END_DATE_IN_PAST_WHILE_ACTIVE'] : [];
    return s.isEvaluation === true
      ? { state: 'TRIAL', reason: 'ACTIVE_EVALUATION', lapse: 'NONE', ...display, anomalies }
      : { state: 'LICENSED', reason: 'ACTIVE_PAID', lapse: 'NONE', ...display, anomalies };
  }
  return pastEnd
    ? { state: 'UNLICENSED', reason: 'EXPIRED', lapse: 'EXPIRED', ...display, anomalies: [] }
    : { state: 'UNLICENSED', reason: 'INACTIVE', lapse: 'INACTIVE', ...display, anomalies: [] };
}

/** Paid features are allowed by the entitlement alone for LICENSED and TRIAL; UNLICENSED and UNKNOWN never allow them (grace is decided separately). */
export const paidFeaturesAllowed = (a: EntitlementAssessment): boolean => a.state === 'LICENSED' || a.state === 'TRIAL';

// ---- policy table ---------------------------------------------------------------------------------------------------------------------------------------

export type Tier = 'FREE' | 'PAID';

/**
 * Base tier of each shared capability. `COLLECT`, `EXPORT_EVIDENCE` and `VIEW_EVIDENCE` are the free floor; a PAID variant of a free capability (format-5
 * export, scheduled collection) is expressed through FEATURE_POLICY and can only RAISE the tier at authorisation time, never lower it.
 * `CONFIGURE` is the enterprise configuration capability (retention, cadence, policies); existing free `getMonitoringConfig` / `saveMonitoringConfig`
 * keep their `adminOnly` (free) wrapper and are not mapped to it.
 */
export const CAPABILITY_TIER: Readonly<Record<Capability, Tier>> = Object.freeze({
  VIEW_PUBLIC_STATUS: 'FREE', VIEW_EVIDENCE: 'FREE', COLLECT: 'FREE', EXPORT_EVIDENCE: 'FREE', DELETE_EVIDENCE: 'FREE',
  CONFIGURE: 'PAID', VIEW_CAMPAIGNS: 'PAID', MANAGE_CAMPAIGNS: 'PAID', REVIEW: 'PAID', APPROVE: 'PAID', MANAGE_EXCEPTIONS: 'PAID', MANAGE_REMEDIATION: 'PAID', VIEW_AUDIT_HISTORY: 'PAID',
});

export const FEATURE_IDS = [
  'COLLECT_MANUAL', 'COVERAGE_VIEW', 'RECHECK_LIFECYCLE', 'EXPORT_PACK_V4', 'DELETE_STORED_EVIDENCE', 'READ_STORED_EVIDENCE', 'EXPORT_STORED_EVIDENCE', 'OFFLINE_VERIFICATION',
  'EXPORT_PACK_V5', 'COLLECT_SCHEDULED', 'COMPARISON_DRIFT', 'REVIEW_WORKFLOW', 'APPROVAL_WORKFLOW', 'EXCEPTION_WORKFLOW', 'REMEDIATION_TRACKING', 'AUDIT_HISTORY', 'RETENTION_CONFIGURATION',
] as const;
export type FeatureId = typeof FEATURE_IDS[number];
export interface FeaturePolicy { readonly capability: Capability | null; readonly tier: Tier; readonly description: string }

const f = (capability: Capability | null, tier: Tier, description: string): FeaturePolicy => Object.freeze({ capability, tier, description });
export const FEATURE_POLICY: Readonly<Record<FeatureId, FeaturePolicy>> = Object.freeze({
  COLLECT_MANUAL: f('COLLECT', 'FREE', 'Administrator-initiated collection (free floor)'),
  COVERAGE_VIEW: f('VIEW_EVIDENCE', 'FREE', 'Coverage state per dataset (free floor)'),
  RECHECK_LIFECYCLE: f('COLLECT', 'FREE', 'Finding recheck lifecycle, RESOLVED_VERIFIED etc. (free floor)'),
  EXPORT_PACK_V4: f('EXPORT_EVIDENCE', 'FREE', 'Evidence pack format 4 (free floor)'),
  DELETE_STORED_EVIDENCE: f('DELETE_EVIDENCE', 'FREE', 'Deletion of all stored evidence: DPA obligation, never paywalled'),
  READ_STORED_EVIDENCE: f('VIEW_EVIDENCE', 'FREE', 'Reading evidence already stored, including paid-class records after a lapse'),
  EXPORT_STORED_EVIDENCE: f('EXPORT_EVIDENCE', 'FREE', 'Exporting evidence already stored, including paid-class records after a lapse'),
  OFFLINE_VERIFICATION: f(null, 'FREE', 'Offline verification: a standalone file, no server call, no capability'),
  EXPORT_PACK_V5: f('EXPORT_EVIDENCE', 'PAID', 'Enterprise evidence pack format 5'),
  COLLECT_SCHEDULED: f('COLLECT', 'PAID', 'Scheduled / continuous collection (no user context; gated on entitlement only)'),
  COMPARISON_DRIFT: f('VIEW_EVIDENCE', 'PAID', 'Comparison and drift detection across snapshots'),
  REVIEW_WORKFLOW: f('REVIEW', 'PAID', 'Access review campaigns and review decisions'),
  APPROVAL_WORKFLOW: f('APPROVE', 'PAID', 'Approval and sign-off by a different actor'),
  EXCEPTION_WORKFLOW: f('MANAGE_EXCEPTIONS', 'PAID', 'Accepted-risk exceptions with expiry'),
  REMEDIATION_TRACKING: f('MANAGE_REMEDIATION', 'PAID', 'Remediation plans and verification records'),
  AUDIT_HISTORY: f('VIEW_AUDIT_HISTORY', 'PAID', 'Audit-period history of governed records'),
  RETENTION_CONFIGURATION: f('CONFIGURE', 'PAID', 'Audit-period retention and cadence configuration (bounded values)'),
});

/** The never-paywalled floor (r63 3.4). Derived from the table so the two cannot drift. */
export const FREE_FLOOR_FEATURES: readonly FeatureId[] = Object.freeze(FEATURE_IDS.filter((id) => FEATURE_POLICY[id].tier === 'FREE'));
export const isFreeFloorFeature = (id: FeatureId): boolean => FEATURE_POLICY[id]?.tier === 'FREE';

// Every shared capability must have a base tier: a capability added to sharedContracts without a decision here fails type checking and this guard.
for (const c of CAPABILITIES) {
  if (CAPABILITY_TIER[c] !== 'FREE' && CAPABILITY_TIER[c] !== 'PAID') throw new Error('CAPABILITY_TIER_MISSING');
}

// ---- configuration and lifecycle -----------------------------------------------------------------------------------------------------------------------

export interface LicensingConfig {
  /** How long paid features keep working after a lapse is first observed. 0 = refuse immediately (r63 3.3). No default: the number is an owner decision. */
  readonly lapseGraceMs: number;
  /** How long the "existing features stay free; paid features need a subscription" notice is shown to administrators of an existing free install. */
  readonly transitionNoticeMs: number;
}
export const MAX_LICENSING_PERIOD_MS = 365 * 86_400_000;

export function validateLicensingConfig(input: unknown): { ok: true; value: LicensingConfig } | { ok: false; errors: string[] } {
  if (!isPlainObject(input)) return { ok: false, errors: ['LICENSING_CONFIG_NOT_AN_OBJECT'] };
  const errors: string[] = [];
  for (const k of Object.keys(input)) if (k !== 'lapseGraceMs' && k !== 'transitionNoticeMs') errors.push('LICENSING_CONFIG_UNKNOWN_FIELD');
  for (const k of ['lapseGraceMs', 'transitionNoticeMs'] as const) {
    const v = input[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_LICENSING_PERIOD_MS) errors.push(`LICENSING_CONFIG_${k}_INVALID`);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: Object.freeze({ lapseGraceMs: input.lapseGraceMs as number, transitionNoticeMs: input.transitionNoticeMs as number }) };
}

/** What the caller may persist between observations. No identifier, no personal data. */
export interface EntitlementObservation {
  readonly lastState: EntitlementState;
  readonly lastObservedAtMs: number;
  readonly firstObservedAtMs: number;
  readonly lapsedSinceMs: number | null;
}
const STATES: readonly EntitlementState[] = ['LICENSED', 'TRIAL', 'UNLICENSED', 'UNKNOWN'];
const isObservation = (v: unknown): v is EntitlementObservation => {
  if (!isPlainObject(v)) return false;
  const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  return typeof v.lastState === 'string' && STATES.includes(v.lastState as EntitlementState) && finite(v.lastObservedAtMs) && finite(v.firstObservedAtMs)
    && (v.lapsedSinceMs === null || finite(v.lapsedSinceMs));
};

export type LicenseTransition =
  | 'FIRST_OBSERVATION_UNLICENSED' | 'FIRST_OBSERVATION_LICENSED' | 'ACTIVATED' | 'TRIAL_STARTED' | 'TRIAL_CONVERTED' | 'LAPSED' | 'REACTIVATED'
  | 'NO_CHANGE' | 'OBSERVATION_UNRELIABLE' | 'CLOCK_REGRESSION';

const isPaidState = (s: EntitlementState): boolean => s === 'LICENSED' || s === 'TRIAL';

/**
 * Advance the remembered observation. Pure: the same inputs always give the same output. A malformed license observation (UNKNOWN) never starts,
 * extends or ends a lapse. A corrupt previous record counts as no record. A clock that moved backwards leaves the record untouched.
 */
export function observeEntitlement(prev: unknown, a: EntitlementAssessment, nowMs: number, _config: LicensingConfig): { next: EntitlementObservation; transition: LicenseTransition } {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) throw new Error('LICENSING_NOW_INVALID');
  const p = isObservation(prev) ? prev : null;
  if (p === null) {
    const next: EntitlementObservation = { lastState: a.state, lastObservedAtMs: nowMs, firstObservedAtMs: nowMs, lapsedSinceMs: null };
    return { next, transition: isPaidState(a.state) ? 'FIRST_OBSERVATION_LICENSED' : 'FIRST_OBSERVATION_UNLICENSED' };
  }
  if (nowMs < p.lastObservedAtMs) return { next: p, transition: 'CLOCK_REGRESSION' };
  if (a.state === 'UNKNOWN') return { next: { ...p, lastObservedAtMs: nowMs }, transition: 'OBSERVATION_UNRELIABLE' };
  const was = p.lastState;
  const base = { firstObservedAtMs: p.firstObservedAtMs, lastObservedAtMs: nowMs };
  if (isPaidState(a.state)) {
    const transition: LicenseTransition = was === 'LICENSED' && a.state === 'LICENSED' ? 'NO_CHANGE'
      : was === 'TRIAL' && a.state === 'TRIAL' ? 'NO_CHANGE'
        : was === 'TRIAL' && a.state === 'LICENSED' ? 'TRIAL_CONVERTED'
          : a.state === 'TRIAL' ? 'TRIAL_STARTED'
            : p.lapsedSinceMs !== null ? 'REACTIVATED' : 'ACTIVATED';
    return { next: { ...base, lastState: a.state, lapsedSinceMs: null }, transition };
  }
  // UNLICENSED
  if (isPaidState(was)) return { next: { ...base, lastState: 'UNLICENSED', lapsedSinceMs: nowMs }, transition: 'LAPSED' };
  return { next: { ...base, lastState: 'UNLICENSED', lapsedSinceMs: p.lapsedSinceMs }, transition: 'NO_CHANGE' };
}

export interface EffectiveAccess {
  readonly free: 'ALLOWED';
  readonly paid: 'ALLOWED' | 'GRACE' | 'DENIED';
  readonly graceEndsAtMs: number | null;
}

/** Combine the entitlement with the remembered lapse. Grace needs proof (a recorded lapse in the past, not older than the injected length). */
export function effectivePaidAccess(a: EntitlementAssessment, obs: unknown, nowMs: number, config: LicensingConfig): EffectiveAccess {
  if (paidFeaturesAllowed(a)) return { free: 'ALLOWED', paid: 'ALLOWED', graceEndsAtMs: null };
  const o = isObservation(obs) ? obs : null;
  if (a.state === 'UNLICENSED' && a.reason !== 'LICENSE_UNDEFINED' && o !== null && o.lapsedSinceMs !== null && config.lapseGraceMs > 0) {
    const end = o.lapsedSinceMs + config.lapseGraceMs;
    if (o.lapsedSinceMs <= nowMs && nowMs < end) return { free: 'ALLOWED', paid: 'GRACE', graceEndsAtMs: end };
  }
  return { free: 'ALLOWED', paid: 'DENIED', graceEndsAtMs: null };
}

export interface ExistingFreeTransition {
  readonly freeFeatures: 'ALL_PRESERVED';
  readonly paidFeatures: 'REQUIRES_SUBSCRIPTION' | 'NOT_APPLICABLE';
  readonly noticeVisible: boolean;
  readonly noticeEndsAtMs: number | null;
  /** Always false: no state of this table disables the app. */
  readonly appBroken: false;
}

/** The existing-free-install transition: free floor intact, paid features need a subscription, a notice is shown for the injected period. */
export function existingFreeInstallTransition(input: { hasPriorFreeData: boolean; observation: unknown; nowMs: number; config: LicensingConfig }): ExistingFreeTransition {
  const o = isObservation(input.observation) ? input.observation : null;
  const applies = input.hasPriorFreeData === true && o !== null && o.lastState !== 'LICENSED' && o.lastState !== 'TRIAL';
  if (!applies) return { freeFeatures: 'ALL_PRESERVED', paidFeatures: input.hasPriorFreeData === true && o !== null ? 'NOT_APPLICABLE' : 'REQUIRES_SUBSCRIPTION', noticeVisible: false, noticeEndsAtMs: null, appBroken: false };
  const end = o.firstObservedAtMs + input.config.transitionNoticeMs;
  return { freeFeatures: 'ALL_PRESERVED', paidFeatures: 'REQUIRES_SUBSCRIPTION', noticeVisible: input.nowMs < end, noticeEndsAtMs: end, appBroken: false };
}

// ---- scheduled / asynchronous execution (no user context) ---------------------------------------------------------------------------------------------

export interface ScheduledGateInput { serverContext: unknown; nowMs: number; observation: unknown; config: LicensingConfig }
export interface ScheduledGateResult {
  readonly run: boolean;
  readonly ledger: 'SKIPPED_UNLICENSED' | null;
  readonly jiraCallsAllowed: 0 | null;
  readonly reason: EntitlementReason;
  readonly paid: EffectiveAccess['paid'];
}

const readFromContext = (serverContext: unknown): LicenseRead => (serverContext !== null && typeof serverContext === 'object'
  ? readLicenseSnapshot((serverContext as { license?: unknown }).license) : { malformed: false, snapshot: ABSENT_SNAPSHOT });

/**
 * Pure equivalent of the manifest filter `appIsLicensed` plus the in-function re-check at the start of every chunk (defence in depth; the platform
 * filter is the first gate and is configured outside this module). There is NO administrator input: scheduled and queue invocations have no user.
 * Whether scheduled and async contexts carry `license` is UNVERIFIED (U3): until proven, an absent value is unlicensed and the run is skipped.
 */
export function scheduledRunGate(input: ScheduledGateInput): ScheduledGateResult {
  const a = classifyEntitlement(readFromContext(input.serverContext), input.nowMs);
  const access = effectivePaidAccess(a, input.observation, input.nowMs, input.config);
  const run = access.paid === 'ALLOWED' || access.paid === 'GRACE';
  return { run, ledger: run ? null : 'SKIPPED_UNLICENSED', jiraCallsAllowed: run ? null : 0, reason: a.reason, paid: access.paid };
}

export interface ChunkGateResult { readonly continue: boolean; readonly runState: 'CONTINUE' | 'ABORTED_LICENSE'; readonly jiraCallsAllowed: 0 | null }
/** Evaluated before every chunk of a running collection: a licence flipped inactive mid-run stops at the next chunk boundary. */
export function chunkBoundaryGate(input: ScheduledGateInput): ChunkGateResult {
  const g = scheduledRunGate(input);
  return g.run ? { continue: true, runState: 'CONTINUE', jiraCallsAllowed: null } : { continue: false, runState: 'ABORTED_LICENSE', jiraCallsAllowed: 0 };
}

export interface SkippedLedgerEntry { readonly kind: Extract<RecordKind, 'SCHEDULE_RUN'>; readonly idempotencyKey: string; readonly payload: { readonly outcome: 'SKIPPED_UNLICENSED'; readonly day: string } }
/**
 * One ledger entry per UTC day for skipped unlicensed runs (at most 300 bytes with its key). It is expressed as input for a Lane 1 SCHEDULE_RUN
 * governance record: the idempotency key makes the second skip of the same day a replay, so a hourly pump cannot write more than one per day.
 */
export function skippedUnlicensedLedgerEntry(nowMs: number): SkippedLedgerEntry {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) throw new Error('LICENSING_NOW_INVALID');
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return Object.freeze({ kind: 'SCHEDULE_RUN', idempotencyKey: deriveIdempotencyKey('SCHEDULE_RUN', ['skipped-unlicensed', day]), payload: Object.freeze({ outcome: 'SKIPPED_UNLICENSED', day }) } as SkippedLedgerEntry);
}
