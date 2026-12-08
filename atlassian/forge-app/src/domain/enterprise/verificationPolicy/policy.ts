/**
 * R76b CUSTOMER VERIFICATION POLICY (parameters, validation, requirement derivation). Pure: no storage, no clock. Stored as an immutable PolicyVersion (see infra/enterprise/customerVerificationPolicy.ts).
 * OWNER DEFAULTS: CRITICAL and HIGH findings require INDEPENDENT HUMAN review. MANDATORY control classes (classification.ts) require it whatever a customer configures; discretionary controls are configurable.
 * Customer configuration can only: add priorities (stricter), flag more finding ids (stricter), raise independence, and (discretionary classes ONLY) allow machine verification for a discretionary class.
 * FLOORS (never weakened): CRITICAL stays human + independent; every mandatory class stays human + independent. A policy that tries to remove either is REFUSED at write and, if found stored, ignored by the
 * evaluator (the requirement is computed with the floors always applied) and the active policy falls back to the strictest policy.
 */
import { REMEDIATION_PRIORITIES, type RemediationPriority } from '../decisions/constants';
import { CONTROL_CLASSES, CONTROL_CLASSIFICATION, controlClassOfFinding, isMandatoryClass, type ControlClass } from './classification';

export const POLICY_SOURCES = ['DEFAULT', 'CUSTOMER', 'FALLBACK_STRICTEST'] as const;
export type PolicySource = typeof POLICY_SOURCES[number];
export const VERIFICATION_POLICY_ID = 'ft.verification-policy';
/** Which policy a requirement came from. source DEFAULT = the product default (no customer version stored); FALLBACK_STRICTEST = the stored policy was unreadable/invalid (stricter than any valid policy). */
export interface VerificationPolicyRef { readonly source: PolicySource; readonly policyId: string; readonly version: number | null; readonly contentHash: string | null }
export const DEFAULT_POLICY_REF: VerificationPolicyRef = Object.freeze({ source: 'DEFAULT', policyId: VERIFICATION_POLICY_ID, version: null, contentHash: null });
export interface VerificationPolicyParams {
  /** Priorities whose verification needs a person's attestation. Must contain CRITICAL. */
  readonly humanRequiredPriorities: readonly RemediationPriority[];
  /** Priorities whose attestation must come from an INDEPENDENT reviewer (subset of humanRequiredPriorities). Must contain CRITICAL. */
  readonly independentPriorities: readonly RemediationPriority[];
  /** Finding ids a customer flags: human + independent whatever the priority (stricter). */
  readonly independentFindingIds: readonly string[];
  /** DISCRETIONARY control classes for which a machine observation may verify (below the priority default). Mandatory classes are refused here. */
  readonly machineAllowedControlClasses: readonly ControlClass[];
}
export const PRODUCT_DEFAULT_POLICY: VerificationPolicyParams = Object.freeze({
  humanRequiredPriorities: Object.freeze(['CRITICAL', 'HIGH'] as const) as readonly RemediationPriority[], independentPriorities: Object.freeze(['CRITICAL', 'HIGH'] as const) as readonly RemediationPriority[],
  independentFindingIds: Object.freeze([]) as readonly string[], machineAllowedControlClasses: Object.freeze([]) as readonly ControlClass[],
});
/** Used when the stored policy is unreadable or invalid: every priority needs an independent human. Never weaker than any valid policy. */
export const STRICTEST_POLICY: VerificationPolicyParams = Object.freeze({
  humanRequiredPriorities: Object.freeze([...REMEDIATION_PRIORITIES]) as readonly RemediationPriority[], independentPriorities: Object.freeze([...REMEDIATION_PRIORITIES]) as readonly RemediationPriority[],
  independentFindingIds: Object.freeze([]) as readonly string[], machineAllowedControlClasses: Object.freeze([]) as readonly ControlClass[],
});
const KEYS = ['humanRequiredPriorities', 'independentPriorities', 'independentFindingIds', 'machineAllowedControlClasses'];
const FINDING_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const sorted = <T extends string>(a: readonly T[]): T[] => [...a].sort();
const uniq = (a: readonly unknown[]): boolean => new Set(a).size === a.length;

export type PolicyValidation = { ok: true; value: VerificationPolicyParams } | { ok: false; errors: string[] };
/** Strict validation + canonical (sorted) form. Floor violations have their own codes so a refusal says why. */
export function validateVerificationPolicy(input: unknown): PolicyValidation {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['POLICY_NOT_AN_OBJECT'] };
  const o = input as Record<string, unknown>; const errors: string[] = [];
  for (const k of Object.keys(o)) if (!KEYS.includes(k)) errors.push(`POLICY_UNKNOWN_FIELD:${k}`);
  for (const k of KEYS) if (!(k in o)) errors.push(`POLICY_MISSING:${k}`);
  if (errors.length > 0) return { ok: false, errors };
  const arr = (k: string, ok: (x: unknown) => boolean, max: number): unknown[] | null => { const v = o[k]; if (!Array.isArray(v) || v.length > max || !v.every(ok) || !uniq(v)) { errors.push(`POLICY_INVALID:${k}`); return null; } return v; };
  const pr = (x: unknown): boolean => typeof x === 'string' && (REMEDIATION_PRIORITIES as readonly string[]).includes(x);
  const human = arr('humanRequiredPriorities', pr, 4), indep = arr('independentPriorities', pr, 4);
  const ids = arr('independentFindingIds', (x) => typeof x === 'string' && FINDING_ID.test(x), 100), waived = arr('machineAllowedControlClasses', (x) => typeof x === 'string' && (CONTROL_CLASSES as readonly string[]).includes(x), CONTROL_CLASSES.length);
  if (errors.length > 0 || !human || !indep || !ids || !waived) return { ok: false, errors };
  if (!human.includes('CRITICAL')) errors.push('MANDATORY_FLOOR_CRITICAL_HUMAN');
  if (!indep.includes('CRITICAL')) errors.push('MANDATORY_FLOOR_CRITICAL_INDEPENDENT');
  if (!indep.every((p) => human.includes(p))) errors.push('INDEPENDENT_PRIORITY_NOT_HUMAN_REQUIRED');
  for (const c of waived as ControlClass[]) if (isMandatoryClass(c)) errors.push(`MANDATORY_CLASS_CANNOT_BE_WEAKENED:${c}`);
  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)].sort() };
  const order = (a: unknown[]): RemediationPriority[] => REMEDIATION_PRIORITIES.filter((p) => a.includes(p));
  return { ok: true, value: Object.freeze({ humanRequiredPriorities: Object.freeze(order(human)), independentPriorities: Object.freeze(order(indep)), independentFindingIds: Object.freeze(sorted(ids as string[])), machineAllowedControlClasses: Object.freeze(sorted(waived as ControlClass[])) }) };
}

export type RequirementReason = `MANDATORY_CONTROL_CLASS:${ControlClass}` | `SEVERITY_POLICY:${RemediationPriority}` | 'PRIORITY_UNKNOWN_SAFE_SIDE' | 'FLAGGED_BY_CUSTOMER_POLICY' | 'RISK_ACCEPTANCE_ON_RECORD';
export interface VerificationRequirement {
  readonly humanRequired: boolean; readonly independenceRequired: boolean;
  readonly controlClass: ControlClass | 'UNCLASSIFIED'; readonly mandatory: boolean; readonly reasons: readonly RequirementReason[];
}
export interface RequirementInput { readonly priority: RemediationPriority | null; readonly findingId?: string | undefined; /** The item's ledger holds a risk acceptance (exception): mandatory class RISK_ACCEPTANCE applies. */ readonly riskAcceptanceOnRecord?: boolean }
/**
 * The requirement for one finding under one policy. The FLOORS are applied here regardless of the parameters (so a hand-crafted stored policy cannot weaken them):
 * mandatory class or CRITICAL => human + independent. Unknown priority with any human-required priority configured is treated as required (safe side).
 */
export function requirementOf(params: VerificationPolicyParams, i: RequirementInput): VerificationRequirement {
  const cls = controlClassOfFinding(i.findingId); const reasons: RequirementReason[] = [];
  const mandatoryClasses: ControlClass[] = []; if (isMandatoryClass(cls)) mandatoryClasses.push(cls as ControlClass); if (i.riskAcceptanceOnRecord === true) mandatoryClasses.push('RISK_ACCEPTANCE');
  for (const c of mandatoryClasses) reasons.push(`MANDATORY_CONTROL_CLASS:${c}`);
  const flagged = i.findingId !== undefined && params.independentFindingIds.includes(i.findingId); if (flagged) reasons.push('FLAGGED_BY_CUSTOMER_POLICY');
  const exempt = cls !== null && CONTROL_CLASSIFICATION[cls] === 'DISCRETIONARY' && params.machineAllowedControlClasses.includes(cls);   // discretionary only; a mandatory class is never exempt
  const prioHuman = i.priority === null ? params.humanRequiredPriorities.length > 0 : params.humanRequiredPriorities.includes(i.priority) || i.priority === 'CRITICAL';
  const prioIndep = i.priority === null ? params.independentPriorities.length > 0 : params.independentPriorities.includes(i.priority) || i.priority === 'CRITICAL';
  const severityHuman = prioHuman && (!exempt || i.priority === 'CRITICAL'); const severityIndep = prioIndep && (!exempt || i.priority === 'CRITICAL');
  if (severityHuman) reasons.push(i.priority === null ? 'PRIORITY_UNKNOWN_SAFE_SIDE' : `SEVERITY_POLICY:${i.priority}`);
  const mandatory = mandatoryClasses.length > 0;
  const humanRequired = mandatory || flagged || severityHuman; const independenceRequired = mandatory || flagged || (severityIndep && humanRequired);
  return Object.freeze({ humanRequired, independenceRequired, controlClass: cls ?? 'UNCLASSIFIED', mandatory, reasons: Object.freeze([...new Set(reasons)].sort()) as readonly RequirementReason[] });
}
