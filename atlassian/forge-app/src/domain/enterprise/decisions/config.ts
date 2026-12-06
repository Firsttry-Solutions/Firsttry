/**
 * Decision-workflow configuration. Every value is explicit: there is NO default for the single-administrator policy or for the maximum exception duration
 * (both are owner decisions: traceability G05 and G02), so a service cannot be constructed with an unstated policy.
 */
import { compileStrict, fail, type Validation } from '../canonical';
import { SOD_MODES, type SodConfig } from './authz';
import { LIMITS } from './constants';

export interface DecisionConfig {
  readonly sod: SodConfig;
  /** Maximum exception duration in days, 1 to EXCEPTION_ABSOLUTE_MAX_DAYS (365: audit records cannot outlive the 365-day KVS TTL ceiling). */
  readonly exceptionMaxDurationDays: number;
  /** Maximum days until a granted exception must be reviewed (not later than its expiry). */
  readonly exceptionMaxReviewIntervalDays: number;
  readonly remediationMaxDays: number;
  /** Freshness window for verification evidence, in ms (injected; nothing here reads a clock). */
  readonly verificationMaxAgeMs: number;
}
const check = compileStrict({
  type: 'object', additionalProperties: false, required: ['sod', 'exceptionMaxDurationDays', 'exceptionMaxReviewIntervalDays', 'remediationMaxDays', 'verificationMaxAgeMs'],
  properties: {
    sod: { type: 'object', additionalProperties: false, required: ['mode'], properties: { mode: { enum: [...SOD_MODES] } } },
    exceptionMaxDurationDays: { type: 'integer', minimum: 1, maximum: LIMITS.EXCEPTION_ABSOLUTE_MAX_DAYS },
    exceptionMaxReviewIntervalDays: { type: 'integer', minimum: 1, maximum: LIMITS.EXCEPTION_ABSOLUTE_MAX_DAYS },
    remediationMaxDays: { type: 'integer', minimum: 1, maximum: LIMITS.REMEDIATION_ABSOLUTE_MAX_DAYS },
    verificationMaxAgeMs: { type: 'integer', minimum: 60_000, maximum: 400 * 86_400_000 },
  },
});
export function validateDecisionConfig(input: unknown): Validation<DecisionConfig> {
  const e = check(input);
  if (e.length > 0) return fail(...e);
  const c = input as DecisionConfig;
  if (c.exceptionMaxReviewIntervalDays > c.exceptionMaxDurationDays) return fail('REVIEW_INTERVAL_EXCEEDS_MAX_DURATION');
  return { ok: true, value: Object.freeze({ ...c, sod: Object.freeze({ ...c.sod }) }) };
}
