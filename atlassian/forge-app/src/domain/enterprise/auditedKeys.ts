/**
 * Resolver keys whose execution is a MANDATORY-class audit event (R76 C1.4): governance decisions / approvals / exceptions, policy changes, role grants and revocations, delegation grant / revoke / use,
 * privacy operations (consent change, erasure, deletion). Kind codes are fixed, non-identifying. The registry wraps exactly these keys with the intent-first audit helper (one hook, modules unchanged).
 * Reads and best-effort keys are not listed: they emit no persisted event (counters only).
 */
export const MANDATORY_AUDIT_KEYS: Readonly<Record<string, string>> = Object.freeze({
  ft_recordDecision_v1: 'DECISION_RECORDED', ft_recordApproval_v1: 'APPROVAL_RECORDED', ft_submitVerification_v1: 'VERIFICATION_SUBMITTED', ft_saveRemediation_v1: 'REMEDIATION_SAVED',
  ft_createException_v1: 'EXCEPTION_CREATED', ft_renewException_v1: 'EXCEPTION_RENEWED', ft_revokeException_v1: 'EXCEPTION_REVOKED',
  ft_createPolicyVersion_v1: 'POLICY_VERSION_CREATED', ft_selectEvaluationPolicy_v1: 'POLICY_SELECTED', ft_setVerificationPolicy_v1: 'VERIFICATION_POLICY_SET', ft_acceptPolicyUpgrade_v1: 'POLICY_UPGRADE_ACCEPTED', ft_declinePolicyUpgrade_v1: 'POLICY_UPGRADE_DECLINED',
  ft_assignRole_v1: 'ROLE_GRANTED', ft_revokeRole_v1: 'ROLE_REVOKED',
  ft_auditorGrant_v1: 'DELEGATION_GRANT_CHANGED', ft_auditorExportOpen_v1: 'DELEGATION_USED_EXPORT',
  ft_identityConsentSet_v1: 'IDENTITY_CONSENT_CHANGED', ft_privacyEraseConfirm_v1: 'IDENTITY_ERASURE_REQUESTED', ft_storageDeleteRuns_v1: 'EVIDENCE_DELETION_REQUESTED',
});

/** Privacy operations are recorded WITHOUT attribution: an erasure must not re-create the identity it erases (the one event is non-identifying, C1.5). */
export const UNATTRIBUTED_AUDIT_KEYS: ReadonlySet<string> = new Set(['ft_privacyEraseConfirm_v1', 'ft_storageDeleteRuns_v1']);
