/**
 * Lane 5 / native licensing adapter (pure; no I/O, no clock, no storage, no manifest change, nothing is activated by this module).
 *
 * R66: the licence-to-entitlement mapper (readLicenseSnapshot, classifyEntitlement, ...) now lives in ../entitlement and the FREE / PAID capability table in
 * ../capabilityTiers; both are re-exported below so this module stays the one import point of Lane 5 (no duplicate implementation).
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
import type { EntitlementState } from '../sharedContracts';
import { deriveIdempotencyKey, type RecordKind } from '../governanceRecord';
import type { LicenceEvidenceStatus } from '../licenceFreshness';
import { classifyEntitlement, isPlainObject, paidFeaturesAllowed, readLicenseFromRequest, type EntitlementAssessment, type EntitlementReason } from '../entitlement';
export * from '../entitlement';
export * from '../capabilityTiers';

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

export interface ScheduledGateInput { serverContext: unknown; nowMs: number; observation: unknown; config: LicensingConfig; /** R76: STALE evidence is never active (classifyEntitlement): a NEW run is not authorised. REQUIRED (HARDEN R76g: it used to be optional and default to FRESH); a JS caller that omits it is UNAVAILABLE. */ freshness: LicenceEvidenceStatus }
export interface ScheduledGateResult {
  readonly run: boolean;
  readonly ledger: 'SKIPPED_UNLICENSED' | null;
  readonly jiraCallsAllowed: 0 | null;
  readonly reason: EntitlementReason;
  readonly paid: EffectiveAccess['paid'];
}

/**
 * Pure equivalent of the manifest filter `appIsLicensed` plus the in-function re-check at the start of every chunk (defence in depth; the platform
 * filter is the first gate and is configured outside this module). There is NO administrator input: scheduled and queue invocations have no user.
 * Whether scheduled and async contexts carry `license` is UNVERIFIED (U3): until proven, an absent value is unlicensed and the run is skipped.
 */
export function scheduledRunGate(input: ScheduledGateInput): ScheduledGateResult {
  const a = classifyEntitlement(readLicenseFromRequest({ context: input.serverContext }), input.nowMs, (input.freshness ?? 'UNAVAILABLE'));
  const access = effectivePaidAccess(a, input.observation, input.nowMs, input.config);
  const run = access.paid === 'ALLOWED' || access.paid === 'GRACE';
  return { run, ledger: run ? null : 'SKIPPED_UNLICENSED', jiraCallsAllowed: run ? null : 0, reason: a.reason, paid: access.paid };
}

export interface ChunkGateResult { readonly continue: boolean; readonly runState: 'CONTINUE' | 'ABORTED_LICENSE'; readonly jiraCallsAllowed: 0 | null }
/** Evaluated before every chunk of a running collection: a licence flipped inactive mid-run stops at the next chunk boundary. */
export function chunkBoundaryGate(input: ScheduledGateInput): ChunkGateResult {
  const g = scheduledRunGate(input);
  // R76: a run already authorised may finish while the licence evidence is merely STALE (not a lapse); a stale lapse or any other denial still aborts.
  if (!g.run && g.reason === 'LICENCE_STALE') return { continue: true, runState: 'CONTINUE', jiraCallsAllowed: null };
  return g.run ? { continue: true, runState: 'CONTINUE', jiraCallsAllowed: null } : { continue: false, runState: 'ABORTED_LICENSE', jiraCallsAllowed: 0 };
}

export interface SkippedLedgerEntry { readonly kind: Extract<RecordKind, 'SCHEDULE_RUN'>; readonly idempotencyKey: string; readonly payload: { readonly outcome: 'SKIPPED_UNLICENSED'; readonly day: string } }
/**
 * One ledger entry per UTC day for skipped unlicensed runs (entry input at most 300 bytes with its key; the WHOLE serialized SCHEDULE_RUN record is budgeted at
 * SKIPPED_UNLICENSED_RECORD_BUDGET_BYTES = 512 and enforced by the record validator, R66). It is expressed as input for a Lane 1 SCHEDULE_RUN
 * governance record: the idempotency key makes the second skip of the same day a replay, so a hourly pump cannot write more than one per day.
 */
export function skippedUnlicensedLedgerEntry(nowMs: number): SkippedLedgerEntry {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) throw new Error('LICENSING_NOW_INVALID');
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return Object.freeze({ kind: 'SCHEDULE_RUN', idempotencyKey: deriveIdempotencyKey('SCHEDULE_RUN', ['skipped-unlicensed', day]), payload: Object.freeze({ outcome: 'SKIPPED_UNLICENSED', day }) } as SkippedLedgerEntry);
}
