/**
 * Payload shapes and validators for the five governance record kinds this lane owns: DECISION, APPROVAL, EXCEPTION, REMEDIATION, VERIFICATION.
 *
 * Validators are registered with Lane 1's `validateGovernanceRecord` (see PAYLOAD_VALIDATORS), so a stored record is re-checked every time a ledger is
 * loaded: a record crafted outside this lane that violates a rule (a VERIFIED outcome without sufficient evidence, an exception without expiry, a stored
 * OVERDUE status) is rejected on read, not only on write. Validators are time-independent (no clock); freshness is judged where the record is created.
 *
 * Every payload carries `requestFingerprint`: sha256 of the semantic request (no timestamps, no expected-version, no actor). A replay of an idempotency key
 * is the SAME request iff the fingerprint matches. The actor is deliberately not part of any payload (it is outside the content hash, actorRef design).
 */
import { HEX64, UTC_ISO_PATTERN, compileStrict, contentHashOf, parseUtcIso, type JsonValue } from '../canonical';
import { isEvidenceSufficient, validateEvidenceRef, type EvidenceRef } from '../evidenceRef';
import type { PayloadValidators } from '../governanceRecord';
import {
  APPROVAL_OUTCOMES, APPROVAL_REQUIRED_OUTCOMES, APPROVAL_TARGET_KINDS, DECISION_OUTCOMES, ESCALATION_REASONS, EXCEPTION_SCOPE, LIMITS, PAYLOAD_VERSION,
  REMEDIATION_PRIORITIES, REMEDIATION_STATUSES, SEPARATION_FLAGS, VERIFICATION_OUTCOMES,
  type ApprovalOutcome, type ApprovalTargetKind, type DecisionOutcome, type RemediationPriority, type RemediationStatus, type SeparationFlag, type VerificationOutcome, DAY_MS,
} from './constants';
import { validateJustification } from './justification';
import { LINK_EVENT_TYPE, validateLinkEventPayload } from './linkEventPayload';

// ---- shared pieces -------------------------------------------------------------------------------------------------------------------------------

const ID_PART = '^[A-Za-z0-9_.-]{1,64}$';            // finding ids and project ids: no ':' so "<finding>:<project>" stays unambiguous
const RECORD_ID = '^[a-z]{2,4}_[0-9a-f]{32}$';
const CODE = '^[A-Z][A-Z0-9_]{2,59}$';
const RECORD_REF = { type: 'object', additionalProperties: false, required: ['recordId', 'contentHash'], properties: { recordId: { type: 'string', pattern: RECORD_ID }, contentHash: { type: 'string', pattern: HEX64.source } } };
const POLICY_REF = { type: 'object', additionalProperties: false, required: ['policyId', 'version', 'contentHash'], properties: { policyId: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' }, version: { type: 'integer', minimum: 1, maximum: 1000000 }, contentHash: { type: 'string', pattern: HEX64.source } } };
const UTC = { type: 'string', pattern: UTC_ISO_PATTERN };

export interface RecordRef { readonly recordId: string; readonly contentHash: string }
export interface PolicyRef { readonly policyId: string; readonly version: number; readonly contentHash: string }
export interface ItemBinding { reviewItemId: string; findingId: string; projectId: string }

const itemProps = { reviewItemId: { type: 'string', pattern: '^rvw_[0-9a-f]{32}$' }, findingId: { type: 'string', pattern: ID_PART }, projectId: { type: 'string', pattern: ID_PART } };
const itemRequired = ['reviewItemId', 'findingId', 'projectId'];

const isUtc = (v: unknown): v is string => parseUtcIso(v) !== null;
const ms = (v: unknown): number => parseUtcIso(v) as number;
const evidenceOk = (v: unknown): v is EvidenceRef => validateEvidenceRef(v).ok === true;
const sortedUnique = (a: readonly string[]): boolean => a.every((x, i) => i === 0 || a[i - 1] < x);

// ---- DECISION ------------------------------------------------------------------------------------------------------------------------------------

export interface DecisionPayload {
  payloadVersion: 1; reviewItemId: string; findingId: string; projectId: string; sequence: number; outcome: DecisionOutcome; justification: string;
  evidence: EvidenceRef; policyVersion: PolicyRef; proposedExpiresAtUtc: string | null; requestFingerprint: string;
}
/** Request-only fingerprint (everything the caller supplied; nothing server-derived, no time, no expected version, no actor). The request's expected evidence hash equals the bound evidence's hash. */
export interface DecisionFingerprintFields { reviewItemId: string; findingId: string; projectId: string; outcome: string; justification: string; evidenceContentHash: string; proposedExpiresAtUtc: string | null }
export const decisionFingerprint = (f: DecisionFingerprintFields): string =>
  contentHashOf({ k: 'DECISION', reviewItemId: f.reviewItemId, findingId: f.findingId, projectId: f.projectId, outcome: f.outcome, justification: f.justification, evidenceContentHash: f.evidenceContentHash, proposedExpiresAtUtc: f.proposedExpiresAtUtc });

const checkDecision = compileStrict({
  type: 'object', additionalProperties: false,
  required: ['payloadVersion', ...itemRequired, 'sequence', 'outcome', 'justification', 'evidence', 'policyVersion', 'proposedExpiresAtUtc', 'requestFingerprint'],
  properties: { payloadVersion: { const: PAYLOAD_VERSION }, ...itemProps, sequence: { type: 'integer', minimum: 1, maximum: LIMITS.LEDGER_MAX_RECORDS }, outcome: { enum: [...DECISION_OUTCOMES] }, justification: { type: 'string' }, evidence: { type: 'object' }, policyVersion: POLICY_REF, proposedExpiresAtUtc: { anyOf: [{ type: 'null' }, UTC] }, requestFingerprint: { type: 'string', pattern: HEX64.source } },
});
export function validateDecisionPayload(p: Record<string, JsonValue>): string[] {
  const e = checkDecision(p);
  if (e.length > 0) return e;
  const d = p as unknown as DecisionPayload;
  const bad: string[] = [];
  const j = validateJustification(d.justification);
  if (!j.ok || j.text !== d.justification) bad.push('DECISION_JUSTIFICATION_INVALID');
  if (!evidenceOk(d.evidence)) return [...bad, 'DECISION_EVIDENCE_INVALID'];
  if (!isEvidenceSufficient(d.evidence, 'BASELINE_FOR_DECISION').sufficient) bad.push('DECISION_EVIDENCE_INSUFFICIENT_FOR_BASELINE');
  if (d.outcome === 'ACCEPT_RISK' ? !isUtc(d.proposedExpiresAtUtc) : d.proposedExpiresAtUtc !== null) bad.push('DECISION_EXPIRY_MISMATCH_WITH_OUTCOME');
  if (d.requestFingerprint !== decisionFingerprint({ ...d, evidenceContentHash: d.evidence.contentHash })) bad.push('DECISION_FINGERPRINT_MISMATCH');
  return bad;
}

// ---- APPROVAL ------------------------------------------------------------------------------------------------------------------------------------

export interface ApprovalPayload {
  payloadVersion: 1; outcome: ApprovalOutcome; target: { kind: ApprovalTargetKind; recordId: string; contentHash: string };
  reviewItemId: string | null; campaignId: string | null; reasonCode: string | null; reason: string | null; separation: SeparationFlag; /** Permanent disclosure: true only when an actor separated from every reviewer approved. Product flag, not a compliance claim. */ independentApprovalEstablished: boolean; requestFingerprint: string;
}
export const approvalFingerprint = (p: Pick<ApprovalPayload, 'outcome' | 'target' | 'reviewItemId' | 'campaignId' | 'reasonCode' | 'reason'>): string =>
  contentHashOf({ k: 'APPROVAL', outcome: p.outcome, target: p.target, reviewItemId: p.reviewItemId, campaignId: p.campaignId, reasonCode: p.reasonCode, reason: p.reason });

const checkApproval = compileStrict({
  type: 'object', additionalProperties: false,
  required: ['payloadVersion', 'outcome', 'target', 'reviewItemId', 'campaignId', 'reasonCode', 'reason', 'separation', 'independentApprovalEstablished', 'requestFingerprint'],
  properties: {
    payloadVersion: { const: PAYLOAD_VERSION }, outcome: { enum: [...APPROVAL_OUTCOMES] },
    target: { type: 'object', additionalProperties: false, required: ['kind', 'recordId', 'contentHash'], properties: { kind: { enum: [...APPROVAL_TARGET_KINDS] }, recordId: { type: 'string', pattern: RECORD_ID }, contentHash: { type: 'string', pattern: HEX64.source } } },
    reviewItemId: { anyOf: [{ type: 'null' }, itemProps.reviewItemId] }, campaignId: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^cmp_[0-9a-f]{32}$' }] },
    reasonCode: { anyOf: [{ type: 'null' }, { enum: [...ESCALATION_REASONS] }] }, reason: { anyOf: [{ type: 'null' }, { type: 'string' }] },
    separation: { enum: [...SEPARATION_FLAGS] }, independentApprovalEstablished: { type: 'boolean' }, requestFingerprint: { type: 'string', pattern: HEX64.source },
  },
});
export function validateApprovalPayload(p: Record<string, JsonValue>): string[] {
  const e = checkApproval(p);
  if (e.length > 0) return e;
  const a = p as unknown as ApprovalPayload;
  const bad: string[] = [];
  if (a.target.kind === 'DECISION') { if (!a.reviewItemId || a.campaignId !== null || !a.target.recordId.startsWith('dec_')) bad.push('APPROVAL_DECISION_TARGET_INVALID'); }
  else if (!a.campaignId || a.reviewItemId !== null || !a.target.recordId.startsWith('cmp_') || a.target.recordId !== a.campaignId) bad.push('APPROVAL_CAMPAIGN_TARGET_INVALID');
  if (a.outcome === 'APPROVED') { if (a.separation !== 'SEPARATED' && a.separation !== 'SINGLE_ADMIN') bad.push('APPROVAL_SEPARATION_FLAG_REQUIRED'); if (a.reasonCode !== null) bad.push('APPROVAL_REASON_CODE_NOT_ALLOWED'); }
  else if (a.separation !== 'NOT_APPLICABLE') bad.push('APPROVAL_SEPARATION_FLAG_NOT_APPLICABLE_REQUIRED');
  if (a.outcome === 'REJECTED') { const j = validateJustification(a.reason); if (!j.ok || j.text !== a.reason) bad.push('APPROVAL_REJECTION_REASON_INVALID'); if (a.reasonCode !== null) bad.push('APPROVAL_REASON_CODE_NOT_ALLOWED'); }
  if (a.outcome === 'ESCALATED' && a.reasonCode === null) bad.push('APPROVAL_ESCALATION_REASON_REQUIRED');
  if (a.outcome !== 'REJECTED' && a.reason !== null) bad.push('APPROVAL_REASON_TEXT_ONLY_FOR_REJECTION');
  if (a.independentApprovalEstablished !== (a.outcome === 'APPROVED' && a.separation === 'SEPARATED')) bad.push('APPROVAL_INDEPENDENCE_FLAG_INCONSISTENT');
  if (a.requestFingerprint !== approvalFingerprint(a)) bad.push('APPROVAL_FINGERPRINT_MISMATCH');
  return bad;
}

// ---- EXCEPTION -----------------------------------------------------------------------------------------------------------------------------------

export interface ExceptionPayload extends ItemBinding {
  payloadVersion: 1; scope: typeof EXCEPTION_SCOPE; decision: RecordRef; approval: RecordRef; separation: 'SEPARATED' | 'SINGLE_ADMIN'; independentApprovalEstablished: boolean; justification: string;
  startsAtUtc: string; expiresAtUtc: string; reviewByUtc: string; renewsRecordId: string | null; revoked: boolean; revokeReasonCode: string | null; evidence: EvidenceRef; policyVersion: PolicyRef; requestFingerprint: string;
}
export interface ExceptionFingerprintFields { reviewItemId: string; findingId: string; projectId: string; decisionRecordId: string; approvalRecordId: string; justification: string; expiresAtUtc: string; reviewByUtc: string; renewsRecordId: string | null; revoked: boolean; revokeReasonCode: string | null }
export const exceptionFingerprint = (f: ExceptionFingerprintFields): string =>
  contentHashOf({ k: 'EXCEPTION', reviewItemId: f.reviewItemId, findingId: f.findingId, projectId: f.projectId, decisionRecordId: f.decisionRecordId, approvalRecordId: f.approvalRecordId, justification: f.justification, expiresAtUtc: f.expiresAtUtc, reviewByUtc: f.reviewByUtc, renewsRecordId: f.renewsRecordId, revoked: f.revoked, revokeReasonCode: f.revokeReasonCode });

const checkException = compileStrict({
  type: 'object', additionalProperties: false,
  required: ['payloadVersion', ...itemRequired, 'scope', 'decision', 'approval', 'separation', 'independentApprovalEstablished', 'justification', 'startsAtUtc', 'expiresAtUtc', 'reviewByUtc', 'renewsRecordId', 'revoked', 'revokeReasonCode', 'evidence', 'policyVersion', 'requestFingerprint'],
  properties: {
    payloadVersion: { const: PAYLOAD_VERSION }, ...itemProps, scope: { const: EXCEPTION_SCOPE }, decision: RECORD_REF, approval: RECORD_REF, separation: { enum: ['SEPARATED', 'SINGLE_ADMIN'] }, independentApprovalEstablished: { type: 'boolean' },
    justification: { type: 'string' }, startsAtUtc: UTC, expiresAtUtc: UTC, reviewByUtc: UTC, renewsRecordId: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^exc_[0-9a-f]{32}$' }] }, revoked: { type: 'boolean' }, revokeReasonCode: { anyOf: [{ type: 'null' }, { type: 'string', pattern: CODE }] },
    evidence: { type: 'object' }, policyVersion: POLICY_REF, requestFingerprint: { type: 'string', pattern: HEX64.source },
  },
});
export function validateExceptionPayload(p: Record<string, JsonValue>): string[] {
  const e = checkException(p);
  if (e.length > 0) return e;
  const x = p as unknown as ExceptionPayload;
  const bad: string[] = [];
  const j = validateJustification(x.justification);
  if (!j.ok || j.text !== x.justification) bad.push('EXCEPTION_JUSTIFICATION_INVALID');
  if (!x.decision.recordId.startsWith('dec_') || !x.approval.recordId.startsWith('apr_')) bad.push('EXCEPTION_LINKS_INVALID');
  const s = ms(x.startsAtUtc), t = ms(x.expiresAtUtc), r = ms(x.reviewByUtc);
  if (!(t > s)) bad.push('EXCEPTION_EXPIRY_NOT_AFTER_START');
  else if (t - s > LIMITS.EXCEPTION_ABSOLUTE_MAX_DAYS * DAY_MS) bad.push('EXCEPTION_DURATION_EXCEEDS_ABSOLUTE_MAXIMUM');
  if (!(r > s && r <= t)) bad.push('EXCEPTION_REVIEW_DATE_OUT_OF_RANGE');
  if (x.independentApprovalEstablished !== (x.separation === 'SEPARATED')) bad.push('EXCEPTION_INDEPENDENCE_FLAG_INCONSISTENT');
  if (x.revoked !== (x.revokeReasonCode !== null)) bad.push('EXCEPTION_REVOCATION_FIELDS_INCONSISTENT');
  if (!evidenceOk(x.evidence)) bad.push('EXCEPTION_EVIDENCE_INVALID');
  if (x.requestFingerprint !== exceptionFingerprint({ ...x, decisionRecordId: x.decision.recordId, approvalRecordId: x.approval.recordId })) bad.push('EXCEPTION_FINGERPRINT_MISMATCH');
  return bad;
}

// ---- REMEDIATION ---------------------------------------------------------------------------------------------------------------------------------

export interface RemediationPayload extends ItemBinding {
  payloadVersion: 1; sequence: number; status: RemediationStatus; ownerSlot: string; deadlineUtc: string; priority: RemediationPriority; instructionsKey: string;
  decision: RecordRef; statusReasonCode: string | null; verification: RecordRef | null; evidence: EvidenceRef; policyVersion: PolicyRef; requestFingerprint: string;
}
export interface RemediationFingerprintFields { reviewItemId: string; findingId: string; projectId: string; status: string; ownerSlot: string; deadlineUtc: string; priority: string; instructionsKey: string; statusReasonCode: string | null; verificationRecordId: string | null }
export const remediationFingerprint = (f: RemediationFingerprintFields): string =>
  contentHashOf({ k: 'REMEDIATION', reviewItemId: f.reviewItemId, findingId: f.findingId, projectId: f.projectId, status: f.status, ownerSlot: f.ownerSlot, deadlineUtc: f.deadlineUtc, priority: f.priority, instructionsKey: f.instructionsKey, statusReasonCode: f.statusReasonCode, verificationRecordId: f.verificationRecordId });

const OWNER_SLOT = '^[a-z][a-z0-9_-]{1,40}$';
const INSTRUCTIONS_KEY = '^[a-z][a-z0-9._-]{2,80}$';
const checkRemediation = compileStrict({
  type: 'object', additionalProperties: false,
  required: ['payloadVersion', ...itemRequired, 'sequence', 'status', 'ownerSlot', 'deadlineUtc', 'priority', 'instructionsKey', 'decision', 'statusReasonCode', 'verification', 'evidence', 'policyVersion', 'requestFingerprint'],
  properties: {
    payloadVersion: { const: PAYLOAD_VERSION }, ...itemProps, sequence: { type: 'integer', minimum: 1, maximum: LIMITS.LEDGER_MAX_RECORDS },
    // OVERDUE is not in the enum on purpose: it is derived from the injected clock and can never be stored.
    status: { enum: [...REMEDIATION_STATUSES] }, ownerSlot: { type: 'string', pattern: OWNER_SLOT }, deadlineUtc: UTC, priority: { enum: [...REMEDIATION_PRIORITIES] },
    instructionsKey: { type: 'string', pattern: INSTRUCTIONS_KEY }, decision: RECORD_REF, statusReasonCode: { anyOf: [{ type: 'null' }, { type: 'string', pattern: CODE }] },
    verification: { anyOf: [{ type: 'null' }, RECORD_REF] }, evidence: { type: 'object' }, policyVersion: POLICY_REF, requestFingerprint: { type: 'string', pattern: HEX64.source },
  },
});
export function validateRemediationPayload(p: Record<string, JsonValue>): string[] {
  if (p && (p as { payloadType?: unknown }).payloadType === LINK_EVENT_TYPE) return validateLinkEventPayload(p);   // R74: remediation link history events (remediationHistory/payload.ts)
  if (p && (p as { status?: unknown }).status === 'OVERDUE') return ['REMEDIATION_OVERDUE_IS_DERIVED_NOT_STORABLE'];
  const e = checkRemediation(p);
  if (e.length > 0) return e;
  const r = p as unknown as RemediationPayload;
  const bad: string[] = [];
  if (!r.decision.recordId.startsWith('dec_')) bad.push('REMEDIATION_DECISION_LINK_INVALID');
  if ((r.status === 'VERIFIED' || r.status === 'FAILED_VERIFICATION') && (r.verification === null || !r.verification.recordId.startsWith('ver_'))) bad.push('REMEDIATION_STATUS_REQUIRES_VERIFICATION_RECORD');
  if (r.verification !== null && !r.verification.recordId.startsWith('ver_')) bad.push('REMEDIATION_VERIFICATION_LINK_INVALID');
  if (!evidenceOk(r.evidence)) bad.push('REMEDIATION_EVIDENCE_INVALID');
  if (r.requestFingerprint !== remediationFingerprint({ ...r, verificationRecordId: r.verification ? r.verification.recordId : null })) bad.push('REMEDIATION_FINGERPRINT_MISMATCH');
  return bad;
}

// ---- VERIFICATION --------------------------------------------------------------------------------------------------------------------------------

/** R75: how a verification was established. Optional on stored records (absent = derived from the record's actor, see verificationMode.ts); MACHINE_OBSERVED is only valid with the SYSTEM_JOB actor. */
export const VERIFICATION_MODES = ['MACHINE_OBSERVED', 'HUMAN_ATTESTED'] as const;
export type VerificationMode = typeof VERIFICATION_MODES[number];
export const LIFECYCLE_STATES = ['RISK_REMAINS', 'RESOLVED_VERIFIED', 'NOT_VISIBLE', 'COVERAGE_INCOMPLETE', 'VERIFICATION_FAILED'] as const;
export interface VerificationPayload extends ItemBinding {
  payloadVersion: 1; candidateSnapshotId: string; outcome: VerificationOutcome; reasonCodes: string[]; lifecycleState: typeof LIFECYCLE_STATES[number] | null;
  observedIn: { snapshotId: string; contentHash: string; collectedAtUtc: string }; evidence: EvidenceRef | null; policyVersion: PolicyRef;
  priorVerification: RecordRef | null; remediation: RecordRef | null; requestFingerprint: string;
  /** R75/R76 (optional, additive, inside the content hash): the historical ACTION CLASS, independent of the erasable actor. MACHINE_OBSERVED = recorded by the system from stored evidence; HUMAN_ATTESTED = a person's attestation (also after identity erasure). Absent on records written before R76. */
  verificationMode?: VerificationMode;
  /** R76b (optional, additive, inside the content hash): the verification policy this record was evaluated under and what it required of this finding (historical attribution; absent on older records). */
  verificationPolicy?: { source: 'DEFAULT' | 'CUSTOMER' | 'FALLBACK_STRICTEST'; policyId: string; version: number | null; contentHash: string | null; humanRequired: boolean; independenceRequired: boolean; controlClass: string };
  /** R76b (optional, hashed): reviewer independence as determined at attestation time from trusted identity refs; absent = NOT_ASSESSED. */
  reviewerIndependence?: 'INDEPENDENT' | 'SELF_REVIEW' | 'UNDETERMINABLE';
}
export interface VerificationFingerprintFields { reviewItemId: string; candidateSnapshotId: string }
export const verificationFingerprint = (f: VerificationFingerprintFields): string => contentHashOf({ k: 'VERIFICATION', reviewItemId: f.reviewItemId, candidateSnapshotId: f.candidateSnapshotId });

const checkVerification = compileStrict({
  type: 'object', additionalProperties: false,
  required: ['payloadVersion', ...itemRequired, 'candidateSnapshotId', 'outcome', 'reasonCodes', 'lifecycleState', 'observedIn', 'evidence', 'policyVersion', 'priorVerification', 'remediation', 'requestFingerprint'],
  properties: {
    payloadVersion: { const: PAYLOAD_VERSION }, ...itemProps, candidateSnapshotId: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$' }, outcome: { enum: [...VERIFICATION_OUTCOMES] }, reasonCodes: { type: 'array', maxItems: 20, items: { type: 'string', pattern: CODE } },
    lifecycleState: { anyOf: [{ type: 'null' }, { enum: [...LIFECYCLE_STATES] }] },
    observedIn: { type: 'object', additionalProperties: false, required: ['snapshotId', 'contentHash', 'collectedAtUtc'], properties: { snapshotId: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$' }, contentHash: { type: 'string', pattern: HEX64.source }, collectedAtUtc: UTC } },
    evidence: { anyOf: [{ type: 'null' }, { type: 'object' }] }, policyVersion: POLICY_REF, priorVerification: { anyOf: [{ type: 'null' }, RECORD_REF] }, remediation: { anyOf: [{ type: 'null' }, RECORD_REF] },
    requestFingerprint: { type: 'string', pattern: HEX64.source }, verificationMode: { enum: [...VERIFICATION_MODES] },
    reviewerIndependence: { enum: ['INDEPENDENT', 'SELF_REVIEW', 'UNDETERMINABLE'] },
    verificationPolicy: { type: 'object', additionalProperties: false, required: ['source', 'policyId', 'version', 'contentHash', 'humanRequired', 'independenceRequired', 'controlClass'], properties: {
      source: { enum: ['DEFAULT', 'CUSTOMER', 'FALLBACK_STRICTEST'] }, policyId: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' }, version: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 1, maximum: 1000000 }] },
      contentHash: { anyOf: [{ type: 'null' }, { type: 'string', pattern: HEX64.source }] }, humanRequired: { type: 'boolean' }, independenceRequired: { type: 'boolean' }, controlClass: { type: 'string', pattern: '^[A-Z_]{3,40}$' } } },
  },
});
export function validateVerificationPayload(p: Record<string, JsonValue>): string[] {
  const e = checkVerification(p);
  if (e.length > 0) return e;
  const v = p as unknown as VerificationPayload;
  const bad: string[] = [];
  if (!sortedUnique(v.reasonCodes)) bad.push('VERIFICATION_REASON_CODES_NOT_SORTED_UNIQUE');
  if (v.evidence !== null && !evidenceOk(v.evidence)) return [...bad, 'VERIFICATION_EVIDENCE_INVALID'];
  if (v.priorVerification !== null && !v.priorVerification.recordId.startsWith('ver_')) bad.push('VERIFICATION_PRIOR_LINK_INVALID');
  if (v.remediation !== null && !v.remediation.recordId.startsWith('rem_')) bad.push('VERIFICATION_REMEDIATION_LINK_INVALID');
  if (v.outcome === 'NOT_VERIFIABLE') {
    if (v.reasonCodes.length === 0) bad.push('NOT_VERIFIABLE_REQUIRES_REASON_CODES');
  } else {
    if (v.reasonCodes.length > 0) bad.push('CONCLUSIVE_OUTCOME_MUST_NOT_CARRY_REASON_CODES');
    // A conclusive outcome (VERIFIED, STILL_PRESENT, REGRESSED) is a claim about current Jira state: it needs sufficient evidence, re-checked on every read.
    if (v.evidence === null || !isEvidenceSufficient(v.evidence, 'VERIFY_REMEDIATION').sufficient) bad.push('CONCLUSIVE_OUTCOME_REQUIRES_SUFFICIENT_EVIDENCE');
    else {
      const seen = ms(v.observedIn.collectedAtUtc), got = ms(v.evidence.collectedAtUtc);
      if (!(got > seen)) bad.push('VERIFICATION_EVIDENCE_NOT_AFTER_OBSERVATION');
      if (v.evidence.snapshotId === v.observedIn.snapshotId || v.evidence.contentHash === v.observedIn.contentHash) bad.push('VERIFICATION_EVIDENCE_NOT_A_NEW_OBSERVATION');
    }
    if (v.outcome === 'VERIFIED' && v.lifecycleState !== 'RESOLVED_VERIFIED') bad.push('VERIFIED_REQUIRES_OBSERVED_CHANGE');
    if ((v.outcome === 'STILL_PRESENT' || v.outcome === 'REGRESSED') && v.lifecycleState !== 'RISK_REMAINS') bad.push('RISK_OUTCOME_REQUIRES_RISK_REMAINS');
    if (v.outcome === 'REGRESSED' && v.priorVerification === null) bad.push('REGRESSED_REQUIRES_PRIOR_VERIFICATION');
  }
  if (v.requestFingerprint !== verificationFingerprint(v)) bad.push('VERIFICATION_FINGERPRINT_MISMATCH');
  return bad;
}

/** Register with createGovernanceRecord / appendRecord / verifyLineage / validateGovernanceRecord so every stored record is re-validated by kind. */
/**
 * R76 PRIV4: a record rebuilt by the free-text redaction (freeTextRedaction.ts) carries `transformedFrom` INSIDE its hash. The strict per-kind schemas stay closed; this wrapper accepts exactly that one extra key,
 * with its exact shape, and validates the rest of the payload (including the fingerprint) unchanged.
 */
const TRANSFORMED_FROM_KEYS = ['originalContentSha256', 'originalSignatureStatus', 'recordId'];
const withTransformedFrom = (v: (p: Record<string, JsonValue>) => string[]) => (p: Record<string, JsonValue>): string[] => {
  const tf = p.transformedFrom as unknown;
  if (tf === undefined) return v(p);
  const o = tf as { [k: string]: unknown } | null;
  if (o === null || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).sort().join(',') !== TRANSFORMED_FROM_KEYS.join(',')
    || typeof o.recordId !== 'string' || !/^[a-z]{2,4}_[0-9a-f]{32}$/.test(o.recordId) || typeof o.originalContentSha256 !== 'string' || !HEX64.test(o.originalContentSha256)
    || o.originalSignatureStatus !== 'NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT') return ['TRANSFORMED_FROM_INVALID'];
  const { transformedFrom: _t, ...rest } = p;
  return v(rest);
};
export const PAYLOAD_VALIDATORS: PayloadValidators = Object.freeze({
  DECISION: withTransformedFrom(validateDecisionPayload), APPROVAL: withTransformedFrom(validateApprovalPayload), EXCEPTION: withTransformedFrom(validateExceptionPayload), REMEDIATION: withTransformedFrom(validateRemediationPayload), VERIFICATION: withTransformedFrom(validateVerificationPayload),
});

export const requiresApproval = (o: DecisionOutcome): boolean => APPROVAL_REQUIRED_OUTCOMES.includes(o);
