/**
 * R75/R76: MACHINE-OBSERVED verification versus independent HUMAN attestation, kept distinct from whether the person is still identifiable.
 * The HISTORICAL ACTION CLASS is the hashed payload field `verificationMode` (MACHINE_OBSERVED | HUMAN_ATTESTED, written at record time, independent of the erasable actor ref).
 * The CURRENT actor availability is the record's actor field (outside the content hash; identity erasure rewrites PSEUDONYM -> NONE). Five distinct states:
 *  - MACHINE_OBSERVED                  system actor, machine class: observed by FirstTry, never "approved by a person".
 *  - HUMAN_ATTESTED_IDENTITY_RETAINED  human class, person actor still present: satisfies a policy that needs an identifiable individual.
 *  - HUMAN_ATTESTED_IDENTITY_ERASED    human class, actor erased (NONE): the attestation HAPPENED and stays valid as a human attestation; the person is no longer identifiable.
 *  - UNATTRIBUTED_ACTION               no hashed action class (record written before R76) and no actor: whether a person or the system acted is unknowable, so it satisfies nothing.
 *  - INVALID_INCONSISTENT              class and actor contradict each other (machine class with a person actor, human class with the system actor, ...): satisfies nothing.
 * Records written before R76 carry no class: it is derived from the actor while the actor is present (SYSTEM_JOB = machine, person = human).
 * A machine record never satisfies HUMAN_REQUIRED. An erased or unattributed record never satisfies a policy requiring identifiable individual attribution (satisfiesIdentifiableAttribution).
 */
import type { GovernanceRecord } from '../governanceRecord';
import type { DecisionConfig } from './config';
import type { RemediationPriority } from './constants';
import type { VerificationMode, VerificationPayload } from './payloads';
import { payloadOf } from './derive';
import { requirementOf, type VerificationPolicyParams, type VerificationRequirement } from '../verificationPolicyCore';

export const RESOLVED_VERIFICATION_MODES = ['HUMAN_ATTESTED_IDENTITY_RETAINED', 'HUMAN_ATTESTED_IDENTITY_ERASED', 'UNATTRIBUTED_ACTION', 'MACHINE_OBSERVED', 'INVALID_INCONSISTENT'] as const;
export type ResolvedVerificationMode = typeof RESOLVED_VERIFICATION_MODES[number];
export const VERIFICATION_MODE_LABEL: Readonly<Record<ResolvedVerificationMode, string>> = Object.freeze({
  MACHINE_OBSERVED: 'Observed by FirstTry (automatic; not approved by a person)',
  HUMAN_ATTESTED_IDENTITY_RETAINED: 'Verified by a person',
  HUMAN_ATTESTED_IDENTITY_ERASED: 'Verified by a person (identity erased)',
  UNATTRIBUTED_ACTION: 'Unattributed action (not counted as an attestation)',
  INVALID_INCONSISTENT: 'Verification source unclear (not counted)',
});

export function verificationModeOf(r: GovernanceRecord): ResolvedVerificationMode {
  if (r.kind !== 'VERIFICATION') return 'INVALID_INCONSISTENT';
  const declared: VerificationMode | undefined = payloadOf<VerificationPayload>(r).verificationMode;
  const k = r.actor.kind;
  if (declared === undefined) return k === 'SYSTEM_JOB' ? 'MACHINE_OBSERVED' : k === 'PSEUDONYM' ? 'HUMAN_ATTESTED_IDENTITY_RETAINED' : 'UNATTRIBUTED_ACTION';
  if (declared === 'MACHINE_OBSERVED') return k === 'SYSTEM_JOB' ? 'MACHINE_OBSERVED' : 'INVALID_INCONSISTENT';
  return k === 'PSEUDONYM' ? 'HUMAN_ATTESTED_IDENTITY_RETAINED' : k === 'NONE' ? 'HUMAN_ATTESTED_IDENTITY_ERASED' : 'INVALID_INCONSISTENT';
}

export type AttestationRequirement = 'MACHINE_OBSERVED_ALLOWED' | 'HUMAN_REQUIRED';
/** The policy parameters a DecisionConfig carries (absent verificationAttestation = no customer restriction; the floors in requirementOf still apply). */
export const policyParamsOfConfig = (config: Pick<DecisionConfig, 'verificationAttestation'>): VerificationPolicyParams => {
  const a = config.verificationAttestation;
  return { humanRequiredPriorities: a?.humanRequiredPriorities ?? [], independentPriorities: a?.independentPriorities ?? a?.humanRequiredPriorities ?? [], independentFindingIds: a?.independentReviewFindingIds ?? [], machineAllowedControlClasses: a?.machineAllowedControlClasses ?? [] };
};
/** Full requirement (human, independence, control class, reasons) of one finding under a config. R76b: mandatory control classes and CRITICAL are human + independent whatever the config says. */
export const verificationRequirementOf = (config: Pick<DecisionConfig, 'verificationAttestation'>, priority: RemediationPriority | null, findingId?: string, riskAcceptanceOnRecord = false): VerificationRequirement =>
  requirementOf(policyParamsOfConfig(config), { priority, findingId, riskAcceptanceOnRecord });
/** Policy for one remediation priority (null = unknown priority: with any human-required priority configured it is treated as human-required, the safe side). */
export function attestationRequirementOf(config: Pick<DecisionConfig, 'verificationAttestation'>, priority: RemediationPriority | null, findingId?: string): AttestationRequirement {
  return verificationRequirementOf(config, priority, findingId).humanRequired ? 'HUMAN_REQUIRED' : 'MACHINE_OBSERVED_ALLOWED';
}
/** Whether a VERIFICATION record satisfies the requirement. A machine record NEVER satisfies HUMAN_REQUIRED; a human attestation satisfies either, with or without the person's identity (erasure keeps the action class). */
export function satisfiesAttestation(r: GovernanceRecord, req: AttestationRequirement): boolean {
  const m = verificationModeOf(r);
  const human = m === 'HUMAN_ATTESTED_IDENTITY_RETAINED' || m === 'HUMAN_ATTESTED_IDENTITY_ERASED';
  return req === 'HUMAN_REQUIRED' ? human : human || m === 'MACHINE_OBSERVED';
}
/** Policy predicate "an identifiable individual attested": ONLY a human attestation whose person is still attributable. Erased, unattributed, machine and inconsistent records never satisfy it. */
export const satisfiesIdentifiableAttribution = (r: GovernanceRecord): boolean => verificationModeOf(r) === 'HUMAN_ATTESTED_IDENTITY_RETAINED';
