/**
 * Lane 3B constants: decision outcomes, role slots, statuses and limits. Pure data; no logic, no I/O, no clock.
 * The vocabulary here is business-operational only (X16): there is no field that scores, diagnoses or profiles a person.
 */
import { MAX_KVS_TTL_DAYS } from '../storageKeys';

export const DECISION_OUTCOMES = ['CONFIRM_ACCESS', 'REVOKE_REQUESTED', 'ACCEPT_RISK', 'REMEDIATION_PLANNED', 'FALSE_POSITIVE', 'DEFER'] as const;
export type DecisionOutcome = typeof DECISION_OUTCOMES[number];
/** Outcomes that are not effective until a different actor approves them. ACCEPT_RISK additionally needs an EXCEPTION record with a mandatory expiry. */
export const APPROVAL_REQUIRED_OUTCOMES: readonly DecisionOutcome[] = Object.freeze(['ACCEPT_RISK', 'FALSE_POSITIVE'] as DecisionOutcome[]);

export const APPROVAL_OUTCOMES = ['APPROVED', 'REJECTED', 'ESCALATED'] as const;
export type ApprovalOutcome = typeof APPROVAL_OUTCOMES[number];
export const APPROVAL_TARGET_KINDS = ['DECISION', 'CAMPAIGN_SIGNOFF'] as const;
export type ApprovalTargetKind = typeof APPROVAL_TARGET_KINDS[number];
export const ESCALATION_REASONS = ['NO_SEPARATE_APPROVER', 'DISAGREEMENT', 'OVERDUE', 'POLICY_QUESTION'] as const;
export type EscalationReason = typeof ESCALATION_REASONS[number];
/** Permanent separation flag stored in the record. SINGLE_ADMIN is never silently reported as SEPARATED. */
export const SEPARATION_FLAGS = ['SEPARATED', 'SINGLE_ADMIN', 'NOT_APPLICABLE'] as const;
export type SeparationFlag = typeof SEPARATION_FLAGS[number];

/** Role slots an injected AuthContext may carry. How a Jira administrator maps onto slots is the caller's decision (centralised authorisation, Lane 5). */
export const ROLE_SLOTS = ['REVIEWER', 'APPROVER', 'EXCEPTION_MANAGER', 'REMEDIATION_MANAGER'] as const;
export type RoleSlot = typeof ROLE_SLOTS[number];

/** Stored remediation states. OVERDUE is deliberately NOT here: it is derived from the injected clock and never stored. */
export const REMEDIATION_STATUSES = ['OPEN', 'IN_PROGRESS', 'PENDING_VERIFICATION', 'VERIFIED', 'FAILED_VERIFICATION'] as const;
export type RemediationStatus = typeof REMEDIATION_STATUSES[number];
export type RemediationDerivedState = RemediationStatus | 'OVERDUE';
export const REMEDIATION_PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
export type RemediationPriority = typeof REMEDIATION_PRIORITIES[number];
/** Manual transitions. VERIFIED and FAILED_VERIFICATION are reachable only through a VERIFICATION record; REGRESSED reopens to OPEN the same way. */
export const REMEDIATION_MANUAL_TRANSITIONS: Readonly<Record<RemediationStatus, readonly RemediationStatus[]>> = Object.freeze({
  OPEN: ['IN_PROGRESS', 'PENDING_VERIFICATION'], IN_PROGRESS: ['OPEN', 'PENDING_VERIFICATION'], PENDING_VERIFICATION: ['OPEN', 'IN_PROGRESS'],
  FAILED_VERIFICATION: ['OPEN', 'IN_PROGRESS', 'PENDING_VERIFICATION'], VERIFIED: [],
});

export const VERIFICATION_OUTCOMES = ['VERIFIED', 'STILL_PRESENT', 'NOT_VERIFIABLE', 'REGRESSED'] as const;
export type VerificationOutcome = typeof VERIFICATION_OUTCOMES[number];

export const PAYLOAD_VERSION = 1 as const;
export const EXCEPTION_SCOPE = 'FINDING_IN_PROJECT' as const;

export const LIMITS = Object.freeze({
  /** Free-text justification bounds (X02). */
  JUSTIFICATION_MIN_CHARS: 10,
  JUSTIFICATION_MAX_CHARS: 1000,
  /** Records in one item ledger; beyond it a mutation is refused rather than truncating history. */
  LEDGER_MAX_RECORDS: 200,
  /** Absolute ceiling for any exception: audit records cannot outlive the 365-day KVS TTL ceiling, so an exception cannot either. */
  EXCEPTION_ABSOLUTE_MAX_DAYS: MAX_KVS_TTL_DAYS,
  REMEDIATION_ABSOLUTE_MAX_DAYS: MAX_KVS_TTL_DAYS,
});

export const DAY_MS = 86_400_000;
/** Latest instant representable as a 4-digit-year UTC timestamp (9999-12-31T23:59:59.999Z). */
export const MAX_INSTANT_MS = 253_402_300_799_999;
export const isValidInstantMs = (ms: unknown): ms is number => typeof ms === 'number' && Number.isInteger(ms) && ms >= 0 && ms <= MAX_INSTANT_MS;
/** Deterministic formatting of a caller-supplied instant (no clock read). Throws for an instant outside the representable range. */
export const isoFromMs = (ms: number): string => { if (!isValidInstantMs(ms)) throw new Error('INSTANT_INVALID'); return new Date(ms).toISOString(); };
