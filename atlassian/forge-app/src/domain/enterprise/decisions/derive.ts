/**
 * Pure derivations over an item's governance records. No I/O, no clock (the caller passes `asOf`/`nowMs`), no mutation.
 *
 *  - Current state of each kind is the set of records no other record supersedes ("heads"). History is never edited, so every question is answered from the
 *    append-only record set.
 *  - Exception status is delegated to exceptionStatus `effectiveRiskStatus`: an expired exception NEVER suppresses a risk; ACCEPTED is not RESOLVED.
 *  - OVERDUE is derived here from the injected clock and is never stored.
 *  - `evaluateVerification` is the only place a VERIFIED outcome can be decided; anything short of sufficient, fresh, identity-matched evidence showing the
 *    risky condition gone yields NOT_VERIFIABLE with reason codes.
 */
import { isEvidenceSufficient, validateEvidenceRef, type EvidenceRef } from '../evidenceRef';
import { effectiveRiskStatus, type EffectiveRisk, type ExceptionTerm, type FindingForStatus, type StatusOptions, type VerificationInput } from '../exceptionStatus';
import type { GovernanceRecord, RecordKind } from '../governanceRecord';
import { parseUtcIso } from '../canonical';
import { APPROVAL_REQUIRED_OUTCOMES, type RemediationDerivedState, type VerificationOutcome } from './constants';
import type { EvidenceObservation, ReviewItemView } from './ports';
import { LIFECYCLE_STATES, type ApprovalPayload, type DecisionPayload, type ExceptionPayload, type PolicyRef, type RemediationPayload, type VerificationPayload } from './payloads';

export const payloadOf = <T>(r: GovernanceRecord): T => r.payload as unknown as T;

/** Records of `kind` that no other record supersedes, oldest first. */
export function headsOf(records: readonly GovernanceRecord[], kind: RecordKind): GovernanceRecord[] {
  const superseded = new Set(records.filter(r => r.supersedes).map(r => r.supersedes!.recordId));
  return records.filter(r => r.kind === kind && !superseded.has(r.recordId));
}
const last = (a: GovernanceRecord[]): GovernanceRecord | null => (a.length > 0 ? a[a.length - 1] : null);

export const currentDecision = (records: readonly GovernanceRecord[]): GovernanceRecord | null => last(headsOf(records, 'DECISION'));
export const currentRemediation = (records: readonly GovernanceRecord[]): GovernanceRecord | null => last(headsOf(records, 'REMEDIATION'));
export const currentException = (records: readonly GovernanceRecord[]): GovernanceRecord | null => last(headsOf(records, 'EXCEPTION'));
export const latestVerification = (records: readonly GovernanceRecord[]): GovernanceRecord | null => last(headsOf(records, 'VERIFICATION'));
/** Latest verification record that is a conclusive claim (everything except NOT_VERIFIABLE), found by walking the supersede chain from the head. */
export function latestConclusiveVerification(records: readonly GovernanceRecord[]): GovernanceRecord | null {
  const byId = new Map(records.map(r => [r.recordId, r]));
  let cur = latestVerification(records);
  while (cur && payloadOf<VerificationPayload>(cur).outcome === 'NOT_VERIFIABLE') cur = cur.supersedes ? byId.get(cur.supersedes.recordId) ?? null : null;
  return cur;
}

export const approvalsFor = (records: readonly GovernanceRecord[], targetRecordId: string): GovernanceRecord[] =>
  records.filter(r => r.kind === 'APPROVAL' && payloadOf<ApprovalPayload>(r).target.recordId === targetRecordId);

export type DecisionState = 'RECORDED' | 'PENDING_APPROVAL' | 'ESCALATED' | 'APPROVED' | 'REJECTED';
/** Effective state of a decision. A final APPROVED/REJECTED approval wins; a later escalation never undoes a final one. */
export function decisionState(records: readonly GovernanceRecord[], decision: GovernanceRecord): DecisionState {
  const approvals = approvalsFor(records, decision.recordId);
  if (approvals.some(a => payloadOf<ApprovalPayload>(a).outcome === 'APPROVED')) return 'APPROVED';
  if (approvals.some(a => payloadOf<ApprovalPayload>(a).outcome === 'REJECTED')) return 'REJECTED';
  if (approvals.length > 0) return 'ESCALATED';
  return APPROVAL_REQUIRED_OUTCOMES.includes(payloadOf<DecisionPayload>(decision).outcome) ? 'PENDING_APPROVAL' : 'RECORDED';
}

/** Every actor who recorded a DECISION in this ledger (all of them, superseded or not): the set an approver must be separated from. */
export const decisionContributors = (records: readonly GovernanceRecord[]) => records.filter(r => r.kind === 'DECISION').map(r => r.actor);

// ---- exceptions ----------------------------------------------------------------------------------------------------------------------------------

export type ExceptionLifecycle = 'REVOKED' | 'NOT_YET_IN_FORCE' | 'ACTIVE' | 'REVIEW_DUE' | 'EXPIRED';
export function exceptionLifecycle(p: ExceptionPayload, nowMs: number): ExceptionLifecycle {
  if (p.revoked) return 'REVOKED';
  const s = parseUtcIso(p.startsAtUtc) as number, t = parseUtcIso(p.expiresAtUtc) as number, r = parseUtcIso(p.reviewByUtc) as number;
  if (nowMs < s) return 'NOT_YET_IN_FORCE';
  if (nowMs >= t) return 'EXPIRED';
  return nowMs >= r ? 'REVIEW_DUE' : 'ACTIVE';
}
/** Terms handed to effectiveRiskStatus: only exception heads (a renewal replaces the record it supersedes) and never a revoked one. */
export function exceptionTerms(records: readonly GovernanceRecord[]): ExceptionTerm[] {
  return headsOf(records, 'EXCEPTION').filter(r => !payloadOf<ExceptionPayload>(r).revoked).map(r => {
    const p = payloadOf<ExceptionPayload>(r);
    return { exceptionId: r.recordId, findingId: p.findingId, projectId: p.projectId, acceptedAtUtc: p.startsAtUtc, expiresAtUtc: p.expiresAtUtc };
  });
}

// ---- remediation ---------------------------------------------------------------------------------------------------------------------------------

/** OVERDUE is derived: an OPEN or IN_PROGRESS remediation whose deadline has passed on the injected clock. Pending verification, verified and failed states are never relabelled. */
export function remediationDerivedState(p: RemediationPayload, nowMs: number): RemediationDerivedState {
  const d = parseUtcIso(p.deadlineUtc) as number;
  return (p.status === 'OPEN' || p.status === 'IN_PROGRESS') && nowMs > d ? 'OVERDUE' : p.status;
}

// ---- effective risk of an item -------------------------------------------------------------------------------------------------------------------

export function verificationInputOf(records: readonly GovernanceRecord[]): VerificationInput | null {
  const conclusive = latestConclusiveVerification(records);
  const latest = latestVerification(records);
  const use = conclusive ?? latest;
  if (!use) return null;
  const v = payloadOf<VerificationPayload>(use);
  const state = v.outcome === 'VERIFIED' ? 'RESOLVED_VERIFIED' : v.outcome === 'NOT_VERIFIABLE' ? 'COVERAGE_INCOMPLETE' : 'RISK_REMAINS';
  return { state, projectId: v.projectId, evidence: v.evidence as EvidenceRef };
}
/** effectiveRiskStatus over the item's current exceptions and latest conclusive verification (or the unresolved attempt). */
export function itemRiskStatus(finding: FindingForStatus, records: readonly GovernanceRecord[], asOf: string, options?: StatusOptions): EffectiveRisk {
  return effectiveRiskStatus(finding, exceptionTerms(records), asOf, verificationInputOf(records), options);
}

// ---- verification --------------------------------------------------------------------------------------------------------------------------------

export interface VerificationVerdict {
  outcome: VerificationOutcome; reasonCodes: string[]; evidence: EvidenceRef | null; lifecycleState: VerificationPayload['lifecycleState'];
}
export interface VerificationInputs {
  item: ReviewItemView;
  observation: EvidenceObservation;
  /** Latest CONCLUSIVE verification payload of the item (or null). */
  prior: VerificationPayload | null;
  nowMs: number;
  /** Injected freshness window. */
  maxAgeMs: number;
}
const snake = (s: string): string => s.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
const SUFFICIENCY_CODE: Record<string, string> = { LEGACY_EVIDENCE: 'EVIDENCE_LEGACY', HISTORY_TRUNCATED: 'EVIDENCE_TRUNCATED', PROJECT_IDENTITY_MISSING: 'PROJECT_IDENTITY_MISSING', INVALID_EVIDENCE_REF: 'EVIDENCE_MALFORMED', SCHEDULED_APP_INCOMPLETE_FOR_PURPOSE: 'EVIDENCE_SCHEDULED_APP_INCOMPLETE' };
export const samePolicy = (a: PolicyRef, b: PolicyRef): boolean => a.policyId === b.policyId && a.version === b.version && a.contentHash === b.contentHash;

/** Strict runtime check of a basis received across a port (a type is not a boundary): only the literal `established: true` with an empty gap list counts. */
const isEstablishedBasis = (b: unknown): boolean => !!b && typeof b === 'object' && (b as { established?: unknown }).established === true && Array.isArray((b as { gaps?: unknown }).gaps) && (b as { gaps: unknown[] }).gaps.length === 0;

export function evaluateVerification(i: VerificationInputs): VerificationVerdict {
  const no = (reasons: string[], evidence: EvidenceRef | null, lifecycleState: VerificationVerdict['lifecycleState'] = null): VerificationVerdict => ({ outcome: 'NOT_VERIFIABLE', reasonCodes: [...new Set(reasons)].sort(), evidence, lifecycleState });
  const o = i.observation;
  if (!o || typeof o !== 'object') return no(['EVIDENCE_MISSING'], null);
  if (o.availability === 'MISSING') return no(['EVIDENCE_MISSING'], null);
  if (o.availability === 'INACCESSIBLE') return no(['EVIDENCE_INACCESSIBLE'], null);
  if (o.availability !== 'AVAILABLE') return no(['EVIDENCE_MALFORMED'], null);
  const parsed = validateEvidenceRef(o.evidenceRef);
  if (!parsed.ok) return no(['EVIDENCE_MALFORMED'], null);
  const evidence = parsed.value;
  const reasons: string[] = [];
  for (const r of isEvidenceSufficient(evidence, 'VERIFY_REMEDIATION').reasons) reasons.push(r.code === 'DATASET_NOT_COMPLETE' ? `DATASET_NOT_COMPLETE_${snake(String(r.dataset))}` : SUFFICIENCY_CODE[r.code] ?? r.code);
  if (o.projectId !== i.item.projectId) reasons.push('PROJECT_IDENTITY_MISMATCH');
  if (o.findingId !== i.item.findingId) reasons.push('FINDING_IDENTITY_MISMATCH');
  const collected = parseUtcIso(evidence.collectedAtUtc) as number, seen = parseUtcIso(i.item.observedIn.collectedAtUtc) as number;
  if (collected > i.nowMs) reasons.push('EVIDENCE_FROM_FUTURE');
  else if (!Number.isFinite(i.maxAgeMs) || i.maxAgeMs <= 0 || i.nowMs - collected > i.maxAgeMs) reasons.push('EVIDENCE_STALE');
  if (collected <= seen) reasons.push('EVIDENCE_NOT_AFTER_OBSERVATION');
  if (evidence.snapshotId === i.item.observedIn.snapshotId || evidence.contentHash === i.item.observedIn.contentHash) reasons.push('EVIDENCE_NOT_A_NEW_OBSERVATION');
  const state = (LIFECYCLE_STATES as readonly string[]).includes(o.lifecycleState) ? (o.lifecycleState as VerificationVerdict['lifecycleState']) : null;
  if (state === null) reasons.push('LIFECYCLE_STATE_UNKNOWN');
  if (reasons.length > 0) return no(reasons, evidence, state);
  // S1b: an observed disappearance of the finding is an OBSERVED IMPROVEMENT, never an independently established remediation, unless the datasets this assertion depends on were
  // collected under an established authority. The result stays the existing non-final NOT_VERIFIABLE (verification pending / not evaluable): it is never converted into proof that
  // the access path is absent, and the lifecycle state is the existing non-final COVERAGE_INCOMPLETE so no consumer renders it as resolved.
  if (state === 'RESOLVED_VERIFIED' && !isEstablishedBasis((o as { authorityBasis?: unknown }).authorityBasis)) return no(['EVIDENCE_AUTHORITY_NOT_ESTABLISHED'], evidence, 'COVERAGE_INCOMPLETE');

  if (state === 'RESOLVED_VERIFIED') return { outcome: 'VERIFIED', reasonCodes: [], evidence, lifecycleState: state };
  if (state === 'RISK_REMAINS') {
    if (i.prior && i.prior.outcome === 'VERIFIED' && i.prior.evidence) {
      if (collected <= (parseUtcIso(i.prior.evidence.collectedAtUtc) as number)) return no(['EVIDENCE_NOT_AFTER_PRIOR_VERIFICATION'], evidence, state);
      return { outcome: 'REGRESSED', reasonCodes: [], evidence, lifecycleState: state };
    }
    return { outcome: 'STILL_PRESENT', reasonCodes: [], evidence, lifecycleState: state };
  }
  const why: Record<string, string> = { NOT_VISIBLE: 'PROJECT_NOT_VISIBLE', VERIFICATION_FAILED: 'LIFECYCLE_VERIFICATION_FAILED', COVERAGE_INCOMPLETE: 'LIFECYCLE_COVERAGE_INCOMPLETE' };
  return no([why[state as string] ?? 'LIFECYCLE_STATE_UNKNOWN'], evidence, state);
}
