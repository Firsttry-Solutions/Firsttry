/**
 * Approved policy defaults (R66 item 7): ONE shared configuration module (data + validators, pure, no I/O, no clock) consumed by Lane 3A (campaigns), Lane 3B
 * (decisions, approvals, exceptions, remediation, verification) and Lane 2 (cadence). No lane keeps a competing default.
 *
 * LABEL: these are FirstTry PRODUCT DEFAULTS, engineering choices made by the product. They are not legal, audit or compliance requirements, not a statement
 * that any framework or regulator requires them, and no surface may present them as such (a test scans this module for compliance claims).
 *
 *   Segregation of duties   default SEPARATION_REQUIRED: the approver of a decision is never one of its contributors. SINGLE_ADMIN_ALLOWED exists only as an
 *                           EXPLICIT opt-in that carries the disclosure flag independentApprovalEstablished:false on every record it affects (it can never be read
 *                           as separated). The same actor can NOT bypass separation by holding a second role slot.
 *   Exceptions              maximum duration 90 days; a renewal is a NEW record that supersedes the old one (no silent extension, the original is never edited).
 *   Review interval         90 days.
 *   Remediation deadline    initial maximum 90 days; severity-based deadlines come from the customer's policy and are never above that maximum (a larger value is
 *                           REFUSED, not clamped).
 *   Verification freshness  24 hours. Freshness alone NEVER establishes verified remediation: `establishesVerification` is false in every freshness result.
 */
import { fail, parseUtcIso, type Validation } from './canonical';
import type { ActorRef } from './actorRef';
import { isSameActor } from './actorRef';

export const POLICY_DEFAULTS_VERSION = '1.0.0';
export const POLICY_DEFAULTS_LABEL = 'FirstTry product defaults: engineering choices of the product, not legal, audit or compliance requirements or claims.';
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

// ---- data --------------------------------------------------------------------------------------------------------------------------------------------

export const SOD_MODES = ['SEPARATION_REQUIRED', 'SINGLE_ADMIN_ALLOWED'] as const;
export type SodMode = typeof SOD_MODES[number];
export const REMEDIATION_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'] as const;
export type RemediationSeverity = typeof REMEDIATION_SEVERITIES[number];

export const POLICY_DEFAULTS = Object.freeze({
  sod: Object.freeze({ mode: 'SEPARATION_REQUIRED' as SodMode, singleAdminRequiresExplicitOptIn: true, singleAdminDisclosureIndependentApprovalEstablished: false as const, roleSlotBypassBySameActor: false as const }),
  exception: Object.freeze({ maxDurationDays: 90, hardCeilingDays: 90, renewal: 'NEW_SUPERSEDING_RECORD' as const, silentExtension: false as const }),
  review: Object.freeze({ intervalDays: 90, minIntervalDays: 1, maxIntervalDays: 365 }),
  remediation: Object.freeze({ initialMaxDeadlineDays: 90, minDeadlineDays: 1 }),
  verification: Object.freeze({ freshnessWindowHours: 24, freshnessEstablishesVerification: false as const }),
});

// ---- segregation of duties -----------------------------------------------------------------------------------------------------------------------------

export interface SodConfig {
  readonly mode: SodMode;
  /** Present only in SINGLE_ADMIN_ALLOWED: the opt-in was explicit. */
  readonly explicitOptIn: boolean;
  /** The disclosure flag stamped on every affected record. Always false: independent approval is NOT established in single-administrator mode. */
  readonly independentApprovalEstablished: false;
}
export const DEFAULT_SOD_CONFIG: SodConfig = Object.freeze({ mode: 'SEPARATION_REQUIRED', explicitOptIn: false, independentApprovalEstablished: false });

/** Input is `undefined` (the default) or { mode, explicitOptIn?, independentApprovalEstablished? }. SINGLE_ADMIN_ALLOWED needs explicitOptIn === true AND the disclosure flag false. */
export function validateSodConfig(input: unknown): Validation<SodConfig> {
  if (input === undefined) return { ok: true, value: DEFAULT_SOD_CONFIG };
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return fail('SOD_CONFIG_INVALID_SHAPE');
  const o = input as Record<string, unknown>;
  const errors: string[] = [];
  for (const k of Object.keys(o)) if (k !== 'mode' && k !== 'explicitOptIn' && k !== 'independentApprovalEstablished') errors.push('SOD_CONFIG_UNKNOWN_FIELD');
  if (!(SOD_MODES as readonly string[]).includes(o.mode as string)) errors.push('SOD_MODE_INVALID');
  if (o.independentApprovalEstablished !== undefined && o.independentApprovalEstablished !== false) errors.push('SOD_DISCLOSURE_FLAG_MUST_BE_FALSE');
  if (o.explicitOptIn !== undefined && typeof o.explicitOptIn !== 'boolean') errors.push('SOD_OPT_IN_INVALID');
  if (o.mode === 'SEPARATION_REQUIRED' && o.explicitOptIn === true) errors.push('SOD_OPT_IN_ONLY_FOR_SINGLE_ADMIN');
  if (o.mode === 'SINGLE_ADMIN_ALLOWED' && o.explicitOptIn !== true) errors.push('SOD_SINGLE_ADMIN_REQUIRES_EXPLICIT_OPT_IN');
  if (errors.length > 0) return fail(...Array.from(new Set(errors)).sort());
  return { ok: true, value: Object.freeze({ mode: o.mode as SodMode, explicitOptIn: o.mode === 'SINGLE_ADMIN_ALLOWED', independentApprovalEstablished: false as const }) };
}

export interface RoleAssignment { readonly roleSlot: string; readonly actor: ActorRef }
export const INCOMPATIBLE_SLOT_PAIRS: ReadonlyArray<readonly [string, string]> = Object.freeze([['REVIEWER', 'APPROVER'], ['EXCEPTION_MANAGER', 'APPROVER'], ['REMEDIATION_MANAGER', 'APPROVER']] as const);

export type SlotSeparation =
  | { readonly ok: true; readonly separation: 'SEPARATED' | 'SINGLE_ADMIN'; readonly independentApprovalEstablished: boolean }
  | { readonly ok: false; readonly reason: 'SAME_ACTOR_IN_INCOMPATIBLE_SLOTS' | 'UNATTRIBUTED_ACTOR'; readonly slots: readonly string[] };

/**
 * No role-slot bypass: when one actor holds an approver slot and a reviewer/exception/remediation slot in the same chain, separation is NOT established. In the
 * default mode this is refused; in the explicit single-administrator mode it is allowed and labelled SINGLE_ADMIN with independentApprovalEstablished false.
 * An unattributed actor (kind NONE) proves no separation and is refused in both modes.
 */
export function checkRoleSlotSeparation(assignments: readonly RoleAssignment[], cfg: SodConfig = DEFAULT_SOD_CONFIG): SlotSeparation {
  if (!Array.isArray(assignments) || assignments.length === 0 || assignments.some((a) => !a || !a.actor || a.actor.kind !== 'PSEUDONYM')) return { ok: false, reason: 'UNATTRIBUTED_ACTOR', slots: [] };
  const clash = new Set<string>();
  for (const [a, b] of INCOMPATIBLE_SLOT_PAIRS) for (const x of assignments.filter((r) => r.roleSlot === a)) for (const y of assignments.filter((r) => r.roleSlot === b)) if (isSameActor(x.actor, y.actor)) { clash.add(a); clash.add(b); }
  if (clash.size === 0) return { ok: true, separation: 'SEPARATED', independentApprovalEstablished: true };
  if (cfg.mode === 'SINGLE_ADMIN_ALLOWED' && cfg.explicitOptIn === true) return { ok: true, separation: 'SINGLE_ADMIN', independentApprovalEstablished: false };
  return { ok: false, reason: 'SAME_ACTOR_IN_INCOMPATIBLE_SLOTS', slots: Object.freeze([...clash].sort()) };
}

// ---- exceptions -----------------------------------------------------------------------------------------------------------------------------------------

const isDays = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** The configured maximum exception duration: default 90, any integer from 1 to 90 (the hard ceiling equals the default in this release). */
export function validateExceptionMaxDays(input: unknown = POLICY_DEFAULTS.exception.maxDurationDays): Validation<number> {
  return isDays(input, 1, POLICY_DEFAULTS.exception.hardCeilingDays) ? { ok: true, value: input } : fail('EXCEPTION_MAX_DAYS_INVALID');
}

export interface ExceptionWindow { readonly startUtc: string; readonly expiresAtUtc: string }
/** An exception needs a mandatory expiry after its start and within the configured maximum (inclusive). */
export function validateExceptionWindow(w: ExceptionWindow, maxDays: number = POLICY_DEFAULTS.exception.maxDurationDays): Validation<{ durationDays: number }> {
  const m = validateExceptionMaxDays(maxDays); if (!m.ok) return fail(...m.errors);
  const s = parseUtcIso(w?.startUtc); const e = parseUtcIso(w?.expiresAtUtc);
  if (s === null || e === null) return fail('EXCEPTION_WINDOW_TIMESTAMP_INVALID');
  if (e <= s) return fail('EXCEPTION_EXPIRY_NOT_AFTER_START');
  if (e - s > m.value * DAY_MS) return fail('EXCEPTION_DURATION_EXCEEDS_MAX');
  return { ok: true, value: { durationDays: Math.ceil((e - s) / DAY_MS) } };
}

export interface PriorException { readonly recordId: string; readonly contentHash: string; readonly startUtc: string; readonly expiresAtUtc: string }
export type ExceptionRenewal =
  | { readonly ok: true; readonly kind: 'NEW_SUPERSEDING_RECORD'; readonly supersedes: { readonly recordId: string; readonly contentHash: string }; readonly window: ExceptionWindow; readonly durationDays: number }
  | { readonly ok: false; readonly errors: readonly string[] };

/**
 * A renewal is ALWAYS a new record that supersedes the previous one; there is no operation that edits or extends the original. The new window starts at the renewal
 * time (not at the original start), so repeated renewals cannot stack to more than the maximum per record, and each renewal is separately decided and audited.
 * A renewal after the original expired is allowed (it is a new exception); one request cannot start in the past.
 */
export function planExceptionRenewal(prev: PriorException, requestedExpiresAtUtc: unknown, nowUtc: unknown, maxDays: number = POLICY_DEFAULTS.exception.maxDurationDays): ExceptionRenewal {
  const errors: string[] = [];
  if (!prev || typeof prev.recordId !== 'string' || typeof prev.contentHash !== 'string' || parseUtcIso(prev.startUtc) === null || parseUtcIso(prev.expiresAtUtc) === null) errors.push('PRIOR_EXCEPTION_INVALID');
  if (parseUtcIso(nowUtc) === null) errors.push('NOW_INVALID');
  if (errors.length > 0) return { ok: false, errors };
  const w = validateExceptionWindow({ startUtc: nowUtc as string, expiresAtUtc: requestedExpiresAtUtc as string }, maxDays);
  if (!w.ok) return { ok: false, errors: w.errors };
  return { ok: true, kind: 'NEW_SUPERSEDING_RECORD', supersedes: { recordId: prev.recordId, contentHash: prev.contentHash }, window: { startUtc: nowUtc as string, expiresAtUtc: requestedExpiresAtUtc as string }, durationDays: w.value.durationDays };
}

// ---- review interval, remediation deadlines, verification freshness ------------------------------------------------------------------------------------

export function validateReviewIntervalDays(input: unknown = POLICY_DEFAULTS.review.intervalDays): Validation<number> {
  return isDays(input, POLICY_DEFAULTS.review.minIntervalDays, POLICY_DEFAULTS.review.maxIntervalDays) ? { ok: true, value: input } : fail('REVIEW_INTERVAL_INVALID');
}

export type RemediationDeadlinePolicy = Partial<Record<RemediationSeverity, number>>;
/** Customer severity-based deadlines: every value an integer from 1 to the initial maximum (90). A larger value is refused; it is never silently clamped. Unknown severities are refused. */
export function validateRemediationDeadlines(input: unknown = {}): Validation<Readonly<Record<RemediationSeverity, number>>> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return fail('REMEDIATION_POLICY_INVALID_SHAPE');
  const o = input as Record<string, unknown>; const errors: string[] = []; const out = {} as Record<RemediationSeverity, number>;
  for (const k of Object.keys(o)) if (!(REMEDIATION_SEVERITIES as readonly string[]).includes(k)) errors.push(`REMEDIATION_SEVERITY_UNKNOWN:${k}`);
  for (const s of REMEDIATION_SEVERITIES) {
    const v = o[s];
    if (v === undefined) { out[s] = POLICY_DEFAULTS.remediation.initialMaxDeadlineDays; continue; }
    if (!isDays(v, POLICY_DEFAULTS.remediation.minDeadlineDays, POLICY_DEFAULTS.remediation.initialMaxDeadlineDays)) errors.push(`REMEDIATION_DEADLINE_INVALID_OR_ABOVE_MAX:${s}`); else out[s] = v;
  }
  return errors.length > 0 ? fail(...errors.sort()) : { ok: true, value: Object.freeze(out) };
}
/** Deadline in days for a severity (no policy given: the initial maximum for every severity). */
export function remediationDeadlineDays(severity: unknown, policy: unknown = {}): Validation<number> {
  if (!(REMEDIATION_SEVERITIES as readonly string[]).includes(severity as string)) return fail('REMEDIATION_SEVERITY_UNKNOWN');
  const p = validateRemediationDeadlines(policy); if (!p.ok) return fail(...p.errors);
  return { ok: true, value: p.value[severity as RemediationSeverity] };
}

export interface FreshnessResult {
  readonly fresh: boolean;
  readonly ageHours: number | null;
  readonly windowHours: number;
  /** ALWAYS false: a fresh observation is necessary context, never a verification. Verification needs a sufficient, comparable baseline and evidence (Lane 3B). */
  readonly establishesVerification: false;
}
export function verificationFreshness(observedAtMs: unknown, nowMs: unknown, windowHours: number = POLICY_DEFAULTS.verification.freshnessWindowHours): FreshnessResult {
  const w = Number.isInteger(windowHours) && windowHours >= 1 && windowHours <= 24 * 30 ? windowHours : POLICY_DEFAULTS.verification.freshnessWindowHours;
  if (typeof observedAtMs !== 'number' || typeof nowMs !== 'number' || !Number.isFinite(observedAtMs) || !Number.isFinite(nowMs) || observedAtMs > nowMs) return { fresh: false, ageHours: null, windowHours: w, establishesVerification: false };
  const age = (nowMs - observedAtMs) / HOUR_MS;
  return { fresh: age <= w, ageHours: age, windowHours: w, establishesVerification: false };
}

// ---- one resolved configuration ------------------------------------------------------------------------------------------------------------------------

export interface PolicyOverrides { sod?: unknown; exceptionMaxDays?: unknown; reviewIntervalDays?: unknown; remediationDeadlines?: unknown; verificationFreshnessHours?: unknown }
export interface ResolvedPolicy {
  readonly version: string;
  readonly label: string;
  readonly sod: SodConfig;
  readonly exceptionMaxDays: number;
  readonly reviewIntervalDays: number;
  readonly remediationDeadlines: Readonly<Record<RemediationSeverity, number>>;
  readonly verificationFreshnessHours: number;
}
/** Applies customer overrides over the defaults. Unknown fields and out-of-range values are refused; the result always carries the product-default label. */
export function resolvePolicyDefaults(overrides: PolicyOverrides = {}): Validation<ResolvedPolicy> {
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides)) return fail('POLICY_OVERRIDES_INVALID_SHAPE');
  const errors: string[] = [];
  for (const k of Object.keys(overrides)) if (!['sod', 'exceptionMaxDays', 'reviewIntervalDays', 'remediationDeadlines', 'verificationFreshnessHours'].includes(k)) errors.push('POLICY_OVERRIDES_UNKNOWN_FIELD');
  const sod = validateSodConfig(overrides.sod); if (!sod.ok) errors.push(...sod.errors);
  const ex = validateExceptionMaxDays(overrides.exceptionMaxDays); if (!ex.ok) errors.push(...ex.errors);
  const rv = validateReviewIntervalDays(overrides.reviewIntervalDays); if (!rv.ok) errors.push(...rv.errors);
  const rd = validateRemediationDeadlines(overrides.remediationDeadlines); if (!rd.ok) errors.push(...rd.errors);
  const fh = overrides.verificationFreshnessHours === undefined ? POLICY_DEFAULTS.verification.freshnessWindowHours : overrides.verificationFreshnessHours;
  if (!isDays(fh, 1, POLICY_DEFAULTS.verification.freshnessWindowHours)) errors.push('VERIFICATION_FRESHNESS_HOURS_INVALID');
  if (errors.length > 0) return fail(...Array.from(new Set(errors)).sort());
  return { ok: true, value: Object.freeze({ version: POLICY_DEFAULTS_VERSION, label: POLICY_DEFAULTS_LABEL, sod: (sod as { ok: true; value: SodConfig }).value, exceptionMaxDays: (ex as { ok: true; value: number }).value, reviewIntervalDays: (rv as { ok: true; value: number }).value, remediationDeadlines: (rd as { ok: true; value: Readonly<Record<RemediationSeverity, number>> }).value, verificationFreshnessHours: fh as number }) };
}
