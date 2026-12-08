/**
 * R76b CONTROL CLASSIFICATION: ONE table that says which classes of control need INDEPENDENT human review whatever a customer configures (MANDATORY_INDEPENDENT) and which are
 * DISCRETIONARY (the customer's verification policy decides). Derived from the existing rule catalogue (policy/riskRules RISK_RULE_IDS; a test pins that every rule id is classified)
 * and from the review-item types the collector produces (finding ids are the rule id, or the item key with ':' replaced by '.': ppb. alb. pgg. prg. sag. pdu.).
 *  - SECURITY_EXPOSURE   material security exposure (anyone / any logged-in user can browse)                     MANDATORY_INDEPENDENT
 *  - PRIVILEGED_ACCESS   privileged access (project administration by groups, group/role grants, site-admin groups)   MANDATORY_INDEPENDENT  (conservative: every group/role grant is privileged until proven otherwise)
 *  - RISK_ACCEPTANCE     a recorded risk acceptance / exception on the finding                                     MANDATORY_INDEPENDENT
 *  - INTEGRITY_OVERRIDE  an override of an integrity check (no such action ships yet; the class is reserved so it cannot later be introduced as discretionary)   MANDATORY_INDEPENDENT
 *  - ACCESS_HYGIENE      direct user grants                                                                         DISCRETIONARY
 *  - INDICATIVE_FINDING  findings the evidence itself marks indicative (team-managed projects)                      DISCRETIONARY
 * An unrecognised finding id is UNCLASSIFIED: it is governed by the customer policy (priority based), never silently exempt. A class can only be made mandatory-weaker by changing this
 * table (code), never by customer configuration: the policy validator refuses it and the evaluator ignores it. Pure.
 */
export const CONTROL_CLASSES = ['SECURITY_EXPOSURE', 'PRIVILEGED_ACCESS', 'RISK_ACCEPTANCE', 'INTEGRITY_OVERRIDE', 'ACCESS_HYGIENE', 'INDICATIVE_FINDING'] as const;
export type ControlClass = typeof CONTROL_CLASSES[number];
export type ControlRequirement = 'MANDATORY_INDEPENDENT' | 'DISCRETIONARY';
export const CONTROL_CLASSIFICATION: Readonly<Record<ControlClass, ControlRequirement>> = Object.freeze({
  SECURITY_EXPOSURE: 'MANDATORY_INDEPENDENT', PRIVILEGED_ACCESS: 'MANDATORY_INDEPENDENT', RISK_ACCEPTANCE: 'MANDATORY_INDEPENDENT', INTEGRITY_OVERRIDE: 'MANDATORY_INDEPENDENT',
  ACCESS_HYGIENE: 'DISCRETIONARY', INDICATIVE_FINDING: 'DISCRETIONARY',
});
export const MANDATORY_CONTROL_CLASSES: readonly ControlClass[] = Object.freeze(CONTROL_CLASSES.filter((c) => CONTROL_CLASSIFICATION[c] === 'MANDATORY_INDEPENDENT'));
export const DISCRETIONARY_CONTROL_CLASSES: readonly ControlClass[] = Object.freeze(CONTROL_CLASSES.filter((c) => CONTROL_CLASSIFICATION[c] === 'DISCRETIONARY'));
/** Rule ids of policy/riskRules RISK_RULE_IDS (kept literal here so this table stays free of imports; the test pins equality). */
export const FINDING_CLASS: Readonly<Record<string, ControlClass>> = Object.freeze({
  PUBLIC_PROJECT_ACCESS: 'SECURITY_EXPOSURE', ANY_LOGGED_IN_BROWSE: 'SECURITY_EXPOSURE', GROUP_PROJECT_ADMINISTRATION: 'PRIVILEGED_ACCESS', OPEN_PROJECT_ADMINISTRATION: 'PRIVILEGED_ACCESS', DIRECT_USER_GRANTS: 'ACCESS_HYGIENE', TEAM_MANAGED_INDICATIVE: 'INDICATIVE_FINDING',
});
const PREFIX_CLASS: ReadonlyArray<readonly [string, ControlClass]> = Object.freeze([['ppb.', 'SECURITY_EXPOSURE'], ['alb.', 'SECURITY_EXPOSURE'], ['pgg.', 'PRIVILEGED_ACCESS'], ['prg.', 'PRIVILEGED_ACCESS'], ['sag.', 'PRIVILEGED_ACCESS'], ['pdu.', 'ACCESS_HYGIENE']]);
/** The control class of a finding id, or null (UNCLASSIFIED). */
export function controlClassOfFinding(findingId: string | undefined | null): ControlClass | null {
  if (typeof findingId !== 'string' || findingId === '') return null;
  const exact = Object.prototype.hasOwnProperty.call(FINDING_CLASS, findingId) ? FINDING_CLASS[findingId] : undefined;
  if (exact) return exact;
  for (const [p, c] of PREFIX_CLASS) if (findingId.startsWith(p)) return c;
  return null;
}
export const isMandatoryClass = (c: ControlClass | null): boolean => c !== null && CONTROL_CLASSIFICATION[c] === 'MANDATORY_INDEPENDENT';
