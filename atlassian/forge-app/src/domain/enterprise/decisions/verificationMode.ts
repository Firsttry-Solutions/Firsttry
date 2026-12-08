/**
 * R75: MACHINE-OBSERVED verification versus independent HUMAN attestation. They are different things and must never be confusable:
 *  - mode MACHINE_OBSERVED: recorded by the system (actor SYSTEM_JOB) from stored, fresh, comparable evidence showing the finding gone. It is an observation, never "approved by a person".
 *  - mode HUMAN_ATTESTED: recorded by an authorised person (a person actor). Records written before R75 carry no mode field: the mode is derived from the actor.
 * The mode is derived from the record's ACTOR and, when present, must agree with the payload's verificationMode; any disagreement is INCONSISTENT and satisfies nothing.
 * A machine record can never satisfy a policy that requires human attestation; a human record never carries the machine label.
 */
import type { GovernanceRecord } from '../governanceRecord';
import type { DecisionConfig } from './config';
import type { RemediationPriority } from './constants';
import type { VerificationMode, VerificationPayload } from './payloads';
import { payloadOf } from './derive';

export type ResolvedVerificationMode = VerificationMode | 'INCONSISTENT';
export const VERIFICATION_MODE_LABEL: Readonly<Record<ResolvedVerificationMode, string>> = Object.freeze({
  MACHINE_OBSERVED: 'Observed by FirstTry (automatic; not approved by a person)',
  HUMAN_ATTESTED: 'Verified by a person',
  INCONSISTENT: 'Verification source unclear (not counted)',
});

export function verificationModeOf(r: GovernanceRecord): ResolvedVerificationMode {
  if (r.kind !== 'VERIFICATION') return 'INCONSISTENT';
  const declared = payloadOf<VerificationPayload>(r).verificationMode;
  const byActor: VerificationMode | null = r.actor.kind === 'SYSTEM_JOB' ? 'MACHINE_OBSERVED' : r.actor.kind === 'PSEUDONYM' ? 'HUMAN_ATTESTED' : null;
  if (byActor === null) return 'INCONSISTENT';
  if (declared !== undefined && declared !== byActor) return 'INCONSISTENT';
  return byActor;
}

export type AttestationRequirement = 'MACHINE_OBSERVED_ALLOWED' | 'HUMAN_REQUIRED';
/** Policy for one remediation priority (null = unknown priority: with any human-required priority configured it is treated as human-required, the safe side). */
export function attestationRequirementOf(config: Pick<DecisionConfig, 'verificationAttestation'>, priority: RemediationPriority | null, findingId?: string): AttestationRequirement {
  const flagged = findingId !== undefined && (config.verificationAttestation?.independentReviewFindingIds ?? []).includes(findingId);   // R76: a control flagged for independent review
  if (flagged) return 'HUMAN_REQUIRED';
  const list = config.verificationAttestation?.humanRequiredPriorities ?? [];
  if (list.length === 0) return 'MACHINE_OBSERVED_ALLOWED';
  return priority === null || list.includes(priority) ? 'HUMAN_REQUIRED' : 'MACHINE_OBSERVED_ALLOWED';
}
/** Whether a VERIFICATION record satisfies the requirement. A machine record NEVER satisfies HUMAN_REQUIRED; a human record satisfies either. */
export function satisfiesAttestation(r: GovernanceRecord, req: AttestationRequirement): boolean {
  const m = verificationModeOf(r);
  return req === 'HUMAN_REQUIRED' ? m === 'HUMAN_ATTESTED' : m === 'HUMAN_ATTESTED' || m === 'MACHINE_OBSERVED';
}
