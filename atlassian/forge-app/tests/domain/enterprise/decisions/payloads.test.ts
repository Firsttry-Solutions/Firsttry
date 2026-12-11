/** Lane 3B: payload validators re-checked on every stored record, and config validation. */
import { describe, it, expect } from 'vitest';
import { createGovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { PAYLOAD_VALIDATORS, validateDecisionConfig, resolveDecisionConfig, DEFAULT_DECISION_CONFIG, decisionFingerprint, exceptionFingerprint, remediationFingerprint, approvalFingerprint } from '../../../../src/domain/enterprise/decisions';
import { ACTOR_A, BASELINE, ITEM_1, POLICY, FRESH } from '../../../__mocks__/decisions-fixtures';
import { RAW_EMAIL } from '../../../__mocks__/enterprise-fixtures';

const mk = (kind: any, payload: Record<string, unknown>) => createGovernanceRecord({ kind, idempotencyKey: 'payload-key-0001', createdAtUtc: '2026-12-06T10:00:00.000Z', actor: ACTOR_A, payload }, { payloadValidators: PAYLOAD_VALIDATORS });
const ref = { recordId: `dec_${'1'.repeat(32)}`, contentHash: '1'.repeat(64) };
const exc = (over: Record<string, unknown> = {}) => {
  const p: any = { payloadVersion: 1, reviewItemId: ITEM_1, findingId: 'F', projectId: '1', scope: 'FINDING_IN_PROJECT', decision: ref, approval: { recordId: `apr_${'2'.repeat(32)}`, contentHash: '2'.repeat(64) }, separation: 'SEPARATED', independentApprovalEstablished: true, justification: 'Time-boxed exception while we migrate.', startsAtUtc: '2026-12-06T10:00:00.000Z', expiresAtUtc: '2027-01-06T10:00:00.000Z', reviewByUtc: '2026-12-20T10:00:00.000Z', renewsRecordId: null, revoked: false, revokeReasonCode: null, evidence: BASELINE, policyVersion: POLICY, ...over };
  p.requestFingerprint = exceptionFingerprint({ ...p, decisionRecordId: p.decision.recordId, approvalRecordId: p.approval.recordId });
  return p;
};
const rem = (over: Record<string, unknown> = {}) => {
  const p: any = { payloadVersion: 1, reviewItemId: ITEM_1, findingId: 'F', projectId: '1', sequence: 1, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: '2027-01-06T10:00:00.000Z', priority: 'HIGH', instructionsKey: 'remediation.f.v1', decision: ref, statusReasonCode: null, verification: null, evidence: BASELINE, policyVersion: POLICY, ...over };
  p.requestFingerprint = remediationFingerprint({ ...p, verificationRecordId: p.verification ? p.verification.recordId : null });
  return p;
};

describe('exception payload', () => {
  it('a well-formed payload is accepted', () => expect(mk('EXCEPTION', exc()).ok).toBe(true));
  it('refuses no expiry, expiry before start, over 365 days, review date outside range, inconsistent revocation, identifier text', () => {
    const { expiresAtUtc, ...noExpiry } = exc();
    expect(mk('EXCEPTION', noExpiry).errors).toEqual(expect.arrayContaining(['SCHEMA:/:required']));
    expect(mk('EXCEPTION', exc({ expiresAtUtc: '2026-12-01T00:00:00.000Z' })).errors).toContain('EXCEPTION_EXPIRY_NOT_AFTER_START');
    expect(mk('EXCEPTION', exc({ expiresAtUtc: '2028-01-06T10:00:00.000Z', reviewByUtc: '2026-12-20T10:00:00.000Z' })).errors).toContain('EXCEPTION_DURATION_EXCEEDS_ABSOLUTE_MAXIMUM');
    expect(mk('EXCEPTION', exc({ reviewByUtc: '2027-02-01T00:00:00.000Z' })).errors).toContain('EXCEPTION_REVIEW_DATE_OUT_OF_RANGE');
    expect(mk('EXCEPTION', exc({ revoked: true })).errors).toContain('EXCEPTION_REVOCATION_FIELDS_INCONSISTENT');
    expect(mk('EXCEPTION', exc({ justification: `Agreed with ${RAW_EMAIL} previously` })).ok).toBe(false);
    expect(mk('EXCEPTION', { ...exc(), requestFingerprint: '0'.repeat(64) }).errors).toContain('EXCEPTION_FINGERPRINT_MISMATCH');
    expect(mk('EXCEPTION', exc({ separation: 'NOT_APPLICABLE' })).ok).toBe(false);
    expect(mk('EXCEPTION', exc({ separation: 'SINGLE_ADMIN' })).errors).toContain('EXCEPTION_INDEPENDENCE_FLAG_INCONSISTENT');
    expect(mk('EXCEPTION', exc({ separation: 'SINGLE_ADMIN', independentApprovalEstablished: false })).ok).toBe(true);
  });
});

describe('remediation payload', () => {
  it('a well-formed payload is accepted; OVERDUE can never be stored', () => {
    expect(mk('REMEDIATION', rem()).ok).toBe(true);
    expect(mk('REMEDIATION', rem({ status: 'OVERDUE' })).errors).toEqual(['REMEDIATION_OVERDUE_IS_DERIVED_NOT_STORABLE']);
  });
  it('VERIFIED and FAILED_VERIFICATION need a verification link; slots and keys are label-shaped', () => {
    expect(mk('REMEDIATION', rem({ status: 'VERIFIED' })).errors).toContain('REMEDIATION_STATUS_REQUIRES_VERIFICATION_RECORD');
    expect(mk('REMEDIATION', rem({ status: 'VERIFIED', verification: { recordId: `ver_${'3'.repeat(32)}`, contentHash: '3'.repeat(64) } })).ok).toBe(true);
    expect(mk('REMEDIATION', rem({ ownerSlot: 'Jane Doe' })).ok).toBe(false);
    expect(mk('REMEDIATION', rem({ instructionsKey: 'Fix it now please' })).ok).toBe(false);
    expect(mk('REMEDIATION', { ...rem(), jiraIssueKey: 'ABC-1' }).ok).toBe(false);
  });
});

describe('decision and approval payloads', () => {
  const dec = (over: Record<string, unknown> = {}) => {
    const p: any = { payloadVersion: 1, reviewItemId: ITEM_1, findingId: 'F', projectId: '1', sequence: 1, outcome: 'DEFER', justification: 'Waiting for the vendor reply.', evidence: BASELINE, policyVersion: POLICY, proposedExpiresAtUtc: null, ...over };
    p.requestFingerprint = decisionFingerprint({ ...p, evidenceContentHash: p.evidence.contentHash });
    return p;
  };
  it('refuses insufficient baseline evidence, an expiry on a non-ACCEPT_RISK outcome and a missing one on ACCEPT_RISK', () => {
    expect(mk('DECISION', dec()).ok).toBe(true);
    expect(mk('DECISION', dec({ evidence: FRESH({ coverage: { ...BASELINE.coverage, historyTruncated: true } }) })).errors).toContain('DECISION_EVIDENCE_INSUFFICIENT_FOR_BASELINE');
    expect(mk('DECISION', dec({ proposedExpiresAtUtc: '2027-01-01T00:00:00.000Z' })).errors).toContain('DECISION_EXPIRY_MISMATCH_WITH_OUTCOME');
    expect(mk('DECISION', dec({ outcome: 'ACCEPT_RISK' })).errors).toContain('DECISION_EXPIRY_MISMATCH_WITH_OUTCOME');
    expect(mk('DECISION', dec({ outcome: 'MAYBE' })).ok).toBe(false);
    expect(mk('DECISION', dec({ justification: '  padded text that is not trimmed  ' })).errors).toContain('DECISION_JUSTIFICATION_INVALID');
  });
  it('approval payload rules: separation flag required for APPROVED, forbidden otherwise', () => {
    const t = { kind: 'DECISION', recordId: ref.recordId, contentHash: ref.contentHash };
    const apr = (over: Record<string, unknown> = {}) => { const p: any = { payloadVersion: 1, outcome: 'APPROVED', target: t, reviewItemId: ITEM_1, campaignId: null, reasonCode: null, reason: null, separation: 'SEPARATED', independentApprovalEstablished: true, ...over }; p.requestFingerprint = approvalFingerprint(p); return p; };
    expect(mk('APPROVAL', apr()).ok).toBe(true);
    expect(mk('APPROVAL', apr({ separation: 'NOT_APPLICABLE', independentApprovalEstablished: false })).errors).toContain('APPROVAL_SEPARATION_FLAG_REQUIRED');
    expect(mk('APPROVAL', apr({ separation: 'SINGLE_ADMIN' })).errors).toContain('APPROVAL_INDEPENDENCE_FLAG_INCONSISTENT');
    expect(mk('APPROVAL', apr({ separation: 'SINGLE_ADMIN', independentApprovalEstablished: false })).ok).toBe(true);
    expect(mk('APPROVAL', apr({ outcome: 'REJECTED', separation: 'SEPARATED', independentApprovalEstablished: false, reason: 'Not acceptable as written.' })).errors).toContain('APPROVAL_SEPARATION_FLAG_NOT_APPLICABLE_REQUIRED');
    expect(mk('APPROVAL', apr({ outcome: 'ESCALATED', separation: 'NOT_APPLICABLE', independentApprovalEstablished: false, reasonCode: null })).errors).toContain('APPROVAL_ESCALATION_REASON_REQUIRED');
    expect(mk('APPROVAL', apr({ target: { ...t, kind: 'CAMPAIGN_SIGNOFF' } })).errors).toContain('APPROVAL_CAMPAIGN_TARGET_INVALID');
  });
});

describe('validateDecisionConfig and the owner-approved product defaults (FirstTry defaults, not compliance claims)', () => {
  const ok = { sod: { mode: 'SEPARATION_REQUIRED', explicitOptIn: false, independentApprovalEstablished: false }, exceptionMaxDurationDays: 90, exceptionMaxReviewIntervalDays: 90, remediationMaxDays: 90, remediationDeadlineDaysBySeverity: {}, verificationMaxAgeMs: 86_400_000 };
  it('validateDecisionConfig needs every key and refuses unknown or malformed values', () => {
    expect(validateDecisionConfig(ok).ok).toBe(true);
    for (const k of Object.keys(ok)) { const { [k]: _omit, ...rest } = ok as any; expect(validateDecisionConfig(rest).ok, k).toBe(false); }
    for (const bad of [{ sod: {} }, { sod: { mode: 'ALLOW_ALL', explicitOptIn: false, independentApprovalEstablished: false } }, { sod: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: false, independentApprovalEstablished: false } }, { sod: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true, independentApprovalEstablished: true } }, { extra: 1 }, { exceptionMaxDurationDays: 1.5 }, { verificationMaxAgeMs: 1 }, { remediationDeadlineDaysBySeverity: { URGENT: 3 } }]) expect(validateDecisionConfig({ ...ok, ...bad }).ok, JSON.stringify(bad)).toBe(false);
  });
  it('values above the product maxima are refused (90 days exception, 90 days remediation, review not longer than duration)', () => {
    expect(validateDecisionConfig({ ...ok, exceptionMaxDurationDays: 91 }).ok).toBe(false);
    expect(validateDecisionConfig({ ...ok, remediationMaxDays: 91 }).ok).toBe(false);
    expect(validateDecisionConfig({ ...ok, exceptionMaxDurationDays: 30, exceptionMaxReviewIntervalDays: 31 }).errors).toEqual(['REVIEW_INTERVAL_EXCEEDS_MAX_DURATION']);
    expect(validateDecisionConfig({ ...ok, remediationMaxDays: 30, remediationDeadlineDaysBySeverity: { CRITICAL: 31 } }).errors).toEqual(['SEVERITY_DEADLINE_EXCEEDS_REMEDIATION_MAXIMUM']);
    expect(validateDecisionConfig({ ...ok, remediationMaxDays: 30, remediationDeadlineDaysBySeverity: { CRITICAL: 7, HIGH: 30 } }).ok).toBe(true);
  });
  it('resolveDecisionConfig supplies the documented defaults', () => {
    const d = resolveDecisionConfig({}).value!;
    expect(d).toMatchObject({ sod: { mode: 'SEPARATION_REQUIRED' }, exceptionMaxDurationDays: 90, exceptionMaxReviewIntervalDays: 90, remediationMaxDays: 90, remediationDeadlineDaysBySeverity: {}, verificationMaxAgeMs: 24 * 3_600_000 });
    expect(resolveDecisionConfig(undefined).value).toEqual(d);
    expect(DEFAULT_DECISION_CONFIG.sod.mode).toBe('SEPARATION_REQUIRED');
  });
  it('the review interval default follows a shorter exception maximum; explicit values are validated', () => {
    expect(resolveDecisionConfig({ exceptionMaxDurationDays: 30 }).value!.exceptionMaxReviewIntervalDays).toBe(30);
    expect(resolveDecisionConfig({ exceptionMaxDurationDays: 120 }).ok).toBe(false);
    expect(resolveDecisionConfig({ nope: 1 }).ok).toBe(false);
    expect(resolveDecisionConfig('x').ok).toBe(false);
    expect(resolveDecisionConfig([]).ok).toBe(false);
  });
  it('the single-administrator mode is an explicit opt-in value', () => {
    expect(resolveDecisionConfig({ sod: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true } }).value!.sod.mode).toBe('SINGLE_ADMIN_ALLOWED');
    expect(resolveDecisionConfig({}).value!.sod.mode).not.toBe('SINGLE_ADMIN_ALLOWED');
    expect(resolveDecisionConfig({ sod: { mode: 'SINGLE_ADMIN_ALLOWED' } }).ok).toBe(false);   // no opt-in flag, no single-administrator mode
    expect(resolveDecisionConfig({ sod: { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true } }).value!.sod).toEqual({ mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true, independentApprovalEstablished: false });
  });
});
