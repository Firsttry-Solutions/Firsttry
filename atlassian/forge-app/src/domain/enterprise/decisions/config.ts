/**
 * Decision-workflow configuration and the OWNER-APPROVED PRODUCT DEFAULTS (R66). These are FirstTry product defaults, NOT legal, regulatory or compliance
 * claims and NOT a statement that any customer obligation is met by them.
 *
 *  - Separation of duties: SEPARATION_REQUIRED. SINGLE_ADMIN_ALLOWED only by explicit opt-in; records produced under it carry the permanent disclosure flag
 *    `independentApprovalEstablished: false` (approval and exception records, surfaced in the outcome-evidence row).
 *  - Maximum exception duration 90 days (also the product ceiling: a larger value is refused). Renewal is a NEW superseding record, never an in-place extension.
 *  - Default review interval 90 days (never longer than the maximum duration).
 *  - Initial maximum remediation deadline 90 days (also the product ceiling). Actual deadlines come from customer policy and risk severity: an optional
 *    severity-to-days map is accepted and every entry must be <= the maximum.
 *  - Verification freshness window 24 hours by default. Freshness alone NEVER establishes verified remediation: sufficiency, identity match and an observed
 *    change of the risky condition are always required (derive.evaluateVerification).
 * `resolveDecisionConfig` fills omitted keys with these defaults and then validates; `validateDecisionConfig` validates a complete object. Malformed values and
 * values above the maxima are refused.
 */
import { compileStrict, fail, type Validation } from '../canonical';
import { DEFAULT_SOD_CONFIG, POLICY_DEFAULTS, SOD_MODES, validateSodConfig, type SodConfig } from '../policyDefaults';
import { REMEDIATION_PRIORITIES, type RemediationPriority } from './constants';

/** R66: every number below is the SHARED approved default (policyDefaults.POLICY_DEFAULTS); this lane keeps no second copy. */
export const PRODUCT_MAX_EXCEPTION_DAYS = POLICY_DEFAULTS.exception.hardCeilingDays;
export const PRODUCT_MAX_REMEDIATION_DAYS = POLICY_DEFAULTS.remediation.initialMaxDeadlineDays;
export const DEFAULT_VERIFICATION_FRESHNESS_MS = POLICY_DEFAULTS.verification.freshnessWindowHours * 3_600_000;

export interface DecisionConfig {
  readonly sod: SodConfig;
  /** Maximum exception duration in days, 1 to PRODUCT_MAX_EXCEPTION_DAYS (90). */
  readonly exceptionMaxDurationDays: number;
  /** Maximum days until a granted exception must be reviewed (not longer than the maximum duration). */
  readonly exceptionMaxReviewIntervalDays: number;
  /** Initial maximum remediation deadline in days, 1 to PRODUCT_MAX_REMEDIATION_DAYS (90). */
  readonly remediationMaxDays: number;
  /** Optional customer-policy deadline per risk priority, in days, each <= remediationMaxDays. A deadline later than its entry is refused. */
  readonly remediationDeadlineDaysBySeverity: Readonly<Partial<Record<RemediationPriority, number>>>;
  /** Freshness window for verification evidence, in ms (injected; nothing here reads a clock). */
  readonly verificationMaxAgeMs: number;
  /** R75 (optional): priorities whose verification needs a person's attestation. Absent or empty: a machine-observed verification is allowed for every priority. */
  readonly verificationAttestation?: { readonly humanRequiredPriorities: readonly RemediationPriority[]; /** R76 (optional): finding ids (controls) flagged as needing independent review: a person's attestation is required whatever the priority. */ readonly independentReviewFindingIds?: readonly string[] };
}
/**
 * R76 PROPOSED DEFAULT (owner decision): machine evaluation of EVERY priority, but independent HUMAN attestation is required for CRITICAL corrections and for controls flagged as needing independent
 * review (`independentReviewFindingIds`, empty until a customer or the owner names them). HIGH is risk/policy dependent: machine-allowed by default, human-required when a customer policy lists it.
 * A machine observation is NEVER an independent human attestation (verificationMode.ts).
 */
export const DEFAULT_VERIFICATION_ATTESTATION: NonNullable<DecisionConfig['verificationAttestation']> = Object.freeze({ humanRequiredPriorities: Object.freeze(['CRITICAL'] as const) as readonly RemediationPriority[], independentReviewFindingIds: Object.freeze([]) as readonly string[] });
export const DEFAULT_DECISION_CONFIG: DecisionConfig = Object.freeze({
  sod: DEFAULT_SOD_CONFIG,
  exceptionMaxDurationDays: PRODUCT_MAX_EXCEPTION_DAYS,
  exceptionMaxReviewIntervalDays: POLICY_DEFAULTS.review.intervalDays,
  remediationMaxDays: PRODUCT_MAX_REMEDIATION_DAYS,
  remediationDeadlineDaysBySeverity: Object.freeze({}),
  verificationMaxAgeMs: DEFAULT_VERIFICATION_FRESHNESS_MS,
  verificationAttestation: DEFAULT_VERIFICATION_ATTESTATION,
});

const check = compileStrict({
  type: 'object', additionalProperties: false, required: ['sod', 'exceptionMaxDurationDays', 'exceptionMaxReviewIntervalDays', 'remediationMaxDays', 'remediationDeadlineDaysBySeverity', 'verificationMaxAgeMs'],
  properties: {
    sod: { type: 'object', additionalProperties: false, required: ['mode', 'explicitOptIn', 'independentApprovalEstablished'], properties: { mode: { enum: [...SOD_MODES] }, explicitOptIn: { type: 'boolean' }, independentApprovalEstablished: { const: false } } },
    exceptionMaxDurationDays: { type: 'integer', minimum: 1, maximum: PRODUCT_MAX_EXCEPTION_DAYS },
    exceptionMaxReviewIntervalDays: { type: 'integer', minimum: 1, maximum: PRODUCT_MAX_EXCEPTION_DAYS },
    remediationMaxDays: { type: 'integer', minimum: 1, maximum: PRODUCT_MAX_REMEDIATION_DAYS },
    remediationDeadlineDaysBySeverity: { type: 'object', additionalProperties: false, properties: Object.fromEntries(REMEDIATION_PRIORITIES.map(p => [p, { type: 'integer', minimum: 1, maximum: PRODUCT_MAX_REMEDIATION_DAYS }])) },
    verificationMaxAgeMs: { type: 'integer', minimum: 60_000, maximum: 400 * 86_400_000 },
    verificationAttestation: { type: 'object', additionalProperties: false, required: ['humanRequiredPriorities'], properties: { humanRequiredPriorities: { type: 'array', maxItems: 4, uniqueItems: true, items: { enum: [...REMEDIATION_PRIORITIES] } }, independentReviewFindingIds: { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 120 } } } },
  },
});
export function validateDecisionConfig(input: unknown): Validation<DecisionConfig> {
  const e = check(input);
  if (e.length > 0) return fail(...e);
  const c = input as DecisionConfig;
  const sod = validateSodConfig(c.sod);
  if (!sod.ok) return fail(...sod.errors);
  if (c.exceptionMaxReviewIntervalDays > c.exceptionMaxDurationDays) return fail('REVIEW_INTERVAL_EXCEEDS_MAX_DURATION');
  if (Object.values(c.remediationDeadlineDaysBySeverity).some(d => (d as number) > c.remediationMaxDays)) return fail('SEVERITY_DEADLINE_EXCEEDS_REMEDIATION_MAXIMUM');
  return { ok: true, value: Object.freeze({ ...c, sod: Object.freeze({ ...c.sod }), remediationDeadlineDaysBySeverity: Object.freeze({ ...c.remediationDeadlineDaysBySeverity }) }) };
}
/** Defaults for omitted top-level keys, then strict validation. Unknown keys and malformed or above-maximum values are refused; the review interval defaults to min(90, duration). */
export function resolveDecisionConfig(partial: unknown): Validation<DecisionConfig> {
  if (partial === undefined || partial === null) return validateDecisionConfig(DEFAULT_DECISION_CONFIG);
  if (typeof partial !== 'object' || Array.isArray(partial)) return fail('SCHEMA:/:type');
  const p = partial as Partial<DecisionConfig>;
  const duration = p.exceptionMaxDurationDays === undefined ? DEFAULT_DECISION_CONFIG.exceptionMaxDurationDays : p.exceptionMaxDurationDays;
  const review = p.exceptionMaxReviewIntervalDays === undefined ? (typeof duration === 'number' ? Math.min(POLICY_DEFAULTS.review.intervalDays, duration) : POLICY_DEFAULTS.review.intervalDays) : p.exceptionMaxReviewIntervalDays;
  // the shared validator normalises a partial SoD input (mode, explicitOptIn) to the complete config and refuses a single-administrator mode without the explicit opt-in
  const sod = p.sod === undefined ? { ok: true as const, value: DEFAULT_SOD_CONFIG } : validateSodConfig(p.sod);
  if (!sod.ok) return fail(...sod.errors);
  return validateDecisionConfig({ ...DEFAULT_DECISION_CONFIG, ...p, sod: sod.value, exceptionMaxReviewIntervalDays: review });
}
