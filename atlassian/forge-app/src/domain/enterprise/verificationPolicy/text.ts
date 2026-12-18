/**
 * R76b customer-facing sentences for the verification requirement (decided HERE, once; the gadget and the briefing render them without logic). No identities, no compliance claim: this is a FirstTry
 * policy statement. Pure.
 */
import type { RequirementReason, VerificationRequirement } from './policy';
import type { Independence } from './independence';
import type { PolicySource } from './policy';

const CLASS_TEXT: Readonly<Record<string, string>> = Object.freeze({
  SECURITY_EXPOSURE: 'it is a security exposure (a mandatory control class)', PRIVILEGED_ACCESS: 'it concerns privileged access (a mandatory control class)',
  RISK_ACCEPTANCE: 'a risk acceptance is on record for it (a mandatory control class)', INTEGRITY_OVERRIDE: 'it concerns an integrity override (a mandatory control class)',
});
export function reasonText(r: RequirementReason): string {
  if (r.startsWith('MANDATORY_CONTROL_CLASS:')) return CLASS_TEXT[r.slice('MANDATORY_CONTROL_CLASS:'.length)] ?? 'it belongs to a mandatory control class';
  if (r.startsWith('SEVERITY_POLICY:')) return `the verification policy requires it for ${r.slice('SEVERITY_POLICY:'.length)} findings`;
  if (r === 'FLAGGED_BY_CUSTOMER_POLICY') return 'your verification policy flags this control';
  if (r === 'PRIORITY_UNKNOWN_SAFE_SIDE') return 'its priority is unknown, so the stricter rule applies';
  return 'the policy requires it';
}
/** Why an independent human review is needed (empty string when none is). */
export const whyRequired = (q: VerificationRequirement): string =>
  !q.independenceRequired ? (q.humanRequired ? 'A person must verify this correction (a machine observation is not enough).' : '') : `Independent review is required: ${q.reasons.map(reasonText).join('; ')}.`;
export const WHO_CANNOT_REVIEW = 'The person who planned, owned or confirmed the corrective task, or who accepted the risk, cannot be the independent reviewer.';
export const REVIEWER_TEXT: Readonly<Record<Independence | 'NOT_ASSESSED', string>> = Object.freeze({
  INDEPENDENT: 'You can review this: you are not recorded as having planned, owned or confirmed the correction or accepted the risk.',
  SELF_REVIEW: 'You cannot review this: you took part in the correction (planned, owned or confirmed it, or accepted the risk), so your review would not be independent. A different person must attest.',
  UNDETERMINABLE: 'FirstTry cannot establish that you are independent (an identity involved is not stored or was erased), so your review would not be counted as independent.',
  NOT_ASSESSED: 'Independence is checked for the person who attests.',
});
export const policySummary = (source: PolicySource, version: number | null): string =>
  source === 'CUSTOMER' ? `Your installation's verification policy (version ${version}) is in force.` : source === 'FALLBACK_STRICTEST' ? 'The verification policy could not be read, so the strictest rule applies: every correction needs an independent person.' : 'The FirstTry default verification policy is in force: CRITICAL and HIGH findings, and security-exposure, privileged-access and accepted-risk controls, need an independent person.';
