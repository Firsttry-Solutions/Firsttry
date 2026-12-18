/**
 * Exception expiry semantics (pure state definition, no I/O). Rules:
 *  1. An EXPIRED exception never suppresses a risk: asOf >= expiresAt means the exception no longer applies and the finding is open again, visibly.
 *  2. ACCEPTED is not RESOLVED. Accepting a risk records a decision about it; it does not claim the risk is gone.
 *  3. RESOLVED_VERIFIED exists only when a verification carries a SUFFICIENT (VERIFY_REMEDIATION), FRESH, identity-matched EvidenceRef that says the
 *     finding is gone. A claim of resolution that cannot be verified is NOT_VERIFIABLE, never RESOLVED_VERIFIED and never silently downgraded to accepted.
 *  4. Anything malformed (exception, finding, asOf, evidence) never suppresses and never resolves.
 * Time is the caller's `asOf`; there is no clock. Matching is by finding id and Jira project ID (the project key is not identity).
 */
import { parseUtcIso } from './canonical';
import { isEvidenceSufficient, validateEvidenceRef, type EvidenceRef } from './evidenceRef';
import type { FindingState } from '../../resolvers/findingLifecycle';

export const RISK_STATUSES = ['RISK_OPEN', 'RISK_ACCEPTED_ACTIVE', 'RISK_ACCEPTED_EXPIRED_OPEN', 'RESOLVED_VERIFIED', 'NOT_VERIFIABLE'] as const;
export type RiskStatus = typeof RISK_STATUSES[number];

/** Default freshness window for a verification (proposal from the scheduled-execution feasibility 4.3: administrator datasets 30 days). A policy version may pass its own. */
export const DEFAULT_VERIFICATION_MAX_AGE_MS = 30 * 86_400_000;

export interface FindingForStatus { readonly findingId: string; readonly projectId: string; /** Evidence in which the finding was observed. */ readonly observedIn: EvidenceRef }
export interface ExceptionTerm { readonly exceptionId: string; readonly findingId: string; readonly projectId: string; readonly acceptedAtUtc: string; readonly expiresAtUtc: string }
export interface VerificationInput { readonly state: FindingState; readonly projectId: string; readonly evidence: EvidenceRef }
export interface StatusOptions { verificationMaxAgeMs?: number }
export interface EffectiveRisk { status: RiskStatus; reasons: string[]; activeExceptionIds: string[]; expiredExceptionIds: string[] }

const LIFECYCLE_STATES: readonly FindingState[] = ['RISK_REMAINS', 'RESOLVED_VERIFIED', 'NOT_VISIBLE', 'COVERAGE_INCOMPLETE', 'VERIFICATION_FAILED'];
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const done = (status: RiskStatus, reasons: string[], active: string[] = [], expired: string[] = []): EffectiveRisk => ({ status, reasons: [...new Set(reasons)].sort(), activeExceptionIds: [...active].sort(), expiredExceptionIds: [...expired].sort() });

export function effectiveRiskStatus(finding: FindingForStatus, exceptions: readonly ExceptionTerm[], asOf: string, verification: VerificationInput | null, options?: StatusOptions): EffectiveRisk {
  const asOfMs = parseUtcIso(asOf);
  const observed = finding && typeof finding === 'object' ? validateEvidenceRef(finding.observedIn) : null;
  if (asOfMs === null || !finding || !nonEmpty(finding.findingId) || !nonEmpty(finding.projectId) || !observed || !observed.ok) return done('NOT_VERIFIABLE', ['INVALID_INPUT']);

  // ---- exceptions: classify each one; malformed or foreign ones never suppress ----
  const reasons: string[] = [];
  const active: string[] = [], expired: string[] = [];
  for (const e of Array.isArray(exceptions) ? exceptions : []) {
    const accepted = e ? parseUtcIso(e.acceptedAtUtc) : null, expires = e ? parseUtcIso(e.expiresAtUtc) : null;
    if (!e || !nonEmpty(e.exceptionId) || !nonEmpty(e.findingId) || !nonEmpty(e.projectId) || accepted === null || expires === null || expires <= accepted) { reasons.push('EXCEPTION_INVALID'); continue; }
    if (e.findingId !== finding.findingId || e.projectId !== finding.projectId) continue;
    if (asOfMs < accepted) { reasons.push('EXCEPTION_NOT_YET_IN_FORCE'); continue; }
    if (asOfMs >= expires) { expired.push(e.exceptionId); reasons.push('EXCEPTION_EXPIRED'); } else active.push(e.exceptionId);
  }

  // ---- verification ----
  if (verification && typeof verification === 'object' && verification.state === 'RESOLVED_VERIFIED') {
    const why = verificationProblems(finding, observed.value, verification, asOfMs, options);
    return why.length === 0 ? done('RESOLVED_VERIFIED', ['VERIFIED_BY_SUFFICIENT_FRESH_EVIDENCE'], active, expired) : done('NOT_VERIFIABLE', [...reasons, ...why], active, expired);
  }
  const unverifiable = verification && typeof verification === 'object' ? (LIFECYCLE_STATES.includes(verification.state) ? (verification.state === 'RISK_REMAINS' ? null : `VERIFICATION_STATE_${verification.state}`) : 'VERIFICATION_STATE_UNKNOWN') : null;
  if (unverifiable) reasons.push(unverifiable);

  if (active.length > 0) return done('RISK_ACCEPTED_ACTIVE', reasons, active, expired);
  if (expired.length > 0) return done('RISK_ACCEPTED_EXPIRED_OPEN', reasons, active, expired);
  if (unverifiable) return done('NOT_VERIFIABLE', reasons, active, expired);
  return done('RISK_OPEN', [...reasons, 'NO_ACTIVE_EXCEPTION'], active, expired);
}

function verificationProblems(finding: FindingForStatus, observed: EvidenceRef, v: VerificationInput, asOfMs: number, options?: StatusOptions): string[] {
  const why: string[] = [];
  if (!nonEmpty(v.projectId) || v.projectId !== finding.projectId) why.push('PROJECT_IDENTITY_MISMATCH');
  if (!isEvidenceSufficient(v.evidence, 'VERIFY_REMEDIATION').sufficient) { why.push('VERIFICATION_EVIDENCE_INSUFFICIENT'); return why; }
  const ev = validateEvidenceRef(v.evidence);
  if (!ev.ok) return [...why, 'VERIFICATION_EVIDENCE_INSUFFICIENT'];
  const collected = parseUtcIso(ev.value.collectedAtUtc) as number, seen = parseUtcIso(observed.collectedAtUtc) as number;
  const maxAge = options?.verificationMaxAgeMs ?? DEFAULT_VERIFICATION_MAX_AGE_MS;
  if (collected <= seen) why.push('VERIFICATION_NOT_AFTER_OBSERVATION');
  if (collected > asOfMs) why.push('VERIFICATION_FROM_FUTURE');
  else if (!Number.isFinite(maxAge) || maxAge <= 0 || asOfMs - collected > maxAge) why.push('VERIFICATION_STALE');
  return why;
}
