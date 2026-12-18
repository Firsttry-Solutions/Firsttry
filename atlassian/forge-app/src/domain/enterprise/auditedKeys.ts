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
  ft_identityConsentSet_v1: 'IDENTITY_CONSENT_CHANGED', ft_privacyEraseConfirm_v1: 'IDENTITY_ERASURE_REQUESTED', ft_privacyFreeText_v1: 'FREE_TEXT_REDACTION_REQUESTED', ft_storageDeleteRuns_v1: 'EVIDENCE_DELETION_REQUESTED',
  // R77 WRITE C2 (default OFF, not wired): every state-changing step of the governed field restore; the workflow additionally appends its own per-step events (WRITE_RESTORE_FIELD_*)
  ft_writeRestoreFieldPropose_v1: 'WRITE_RESTORE_PLAN_REQUESTED', ft_writeRestoreFieldApprove_v1: 'WRITE_RESTORE_APPROVAL_REQUESTED', ft_writeRestoreFieldExecute_v1: 'WRITE_RESTORE_EXECUTION_REQUESTED', ft_writeRestoreFieldCancel_v1: 'WRITE_RESTORE_CANCEL_REQUESTED',
  ft_writeRestoreFieldEnable_v1: 'WRITE_RESTORE_SWITCH_ON', ft_writeRestoreFieldDisable_v1: 'WRITE_RESTORE_SWITCH_OFF',
  // R77 WC-C1 create-task (default OFF, not wired); the workflow appends its own per-step events (WRITE_CREATE_TASK_*)
  ft_writeCreateTaskPropose_v1: 'WRITE_TASK_PLAN_REQUESTED', ft_writeCreateTaskApprove_v1: 'WRITE_TASK_APPROVAL_REQUESTED', ft_writeCreateTaskExecute_v1: 'WRITE_TASK_EXECUTION_REQUESTED', ft_writeCreateTaskReconcile_v1: 'WRITE_TASK_RECONCILE_REQUESTED', ft_writeCreateTaskCancel_v1: 'WRITE_TASK_CANCEL_REQUESTED',
  ft_writeCreateTaskEnable_v1: 'WRITE_TASK_SWITCH_ON', ft_writeCreateTaskDisable_v1: 'WRITE_TASK_SWITCH_OFF', ft_writeCreateTaskLink_v1: 'WRITE_TASK_LINK_REQUESTED',
  // R77 OPS-JOURNEY (default OFF, not wired): every state-changing step of the governed field clean-up journey; the workflow appends its own per-step events (WRITE_TRASH_FIELD_*)
  ft_opsJourneyPropose_v1: 'OPS_JOURNEY_PLAN_REQUESTED', ft_opsJourneyApprove_v1: 'OPS_JOURNEY_APPROVAL_REQUESTED', ft_opsJourneyExecute_v1: 'OPS_JOURNEY_EXECUTION_REQUESTED', ft_opsJourneyVerify_v1: 'OPS_JOURNEY_VERIFICATION_REQUESTED', ft_opsJourneyMonitor_v1: 'OPS_JOURNEY_MONITORING_REQUESTED',
  ft_opsJourneyCancel_v1: 'OPS_JOURNEY_CANCEL_REQUESTED', ft_opsJourneyEnable_v1: 'OPS_JOURNEY_SWITCH_ON', ft_opsJourneyDisable_v1: 'OPS_JOURNEY_SWITCH_OFF',
  // R77 OPS-JOURNEY 2: bulk clean-up (each chunk is its own governed plan with its own audit chain) and the recommendation inbox decisions
  ft_opsBulkPropose_v1: 'OPS_BULK_PLAN_REQUESTED', ft_opsBulkApprove_v1: 'OPS_BULK_APPROVAL_REQUESTED', ft_opsBulkExecute_v1: 'OPS_BULK_EXECUTION_REQUESTED', ft_opsBulkVerify_v1: 'OPS_BULK_VERIFICATION_REQUESTED',
  ft_opsInboxApprove_v1: 'OPS_INBOX_APPROVED', ft_opsInboxReject_v1: 'OPS_INBOX_REJECTED', ft_opsInboxCancel_v1: 'OPS_INBOX_CANCEL_REQUESTED',
  ft_opsRestorePropose_v1: 'OPS_RESTORE_PLAN_REQUESTED', ft_opsRestoreApprove_v1: 'OPS_RESTORE_APPROVAL_REQUESTED', ft_opsRestoreExecute_v1: 'OPS_RESTORE_EXECUTION_REQUESTED', ft_opsRestoreVerify_v1: 'OPS_RESTORE_VERIFICATION_REQUESTED', ft_opsRestoreMonitor_v1: 'OPS_RESTORE_MONITORING_REQUESTED',
  ft_opsRestoreCancel_v1: 'OPS_RESTORE_CANCEL_REQUESTED', ft_opsRestoreEnable_v1: 'OPS_RESTORE_SWITCH_ON', ft_opsRestoreDisable_v1: 'OPS_RESTORE_SWITCH_OFF',
  ft_opsAccessPropose_v1: 'OPS_ACCESS_PLAN_REQUESTED', ft_opsAccessApprove_v1: 'OPS_ACCESS_APPROVAL_REQUESTED', ft_opsAccessExecute_v1: 'OPS_ACCESS_EXECUTION_REQUESTED', ft_opsAccessVerify_v1: 'OPS_ACCESS_VERIFICATION_REQUESTED', ft_opsAccessMonitor_v1: 'OPS_ACCESS_MONITORING_REQUESTED',
  ft_opsAccessCancel_v1: 'OPS_ACCESS_CANCEL_REQUESTED', ft_opsAccessEnable_v1: 'OPS_ACCESS_SWITCH_ON', ft_opsAccessDisable_v1: 'OPS_ACCESS_SWITCH_OFF',
  ft_opsRecertPropose_v1: 'OPS_RECERT_PLAN_REQUESTED', ft_opsRecertApprove_v1: 'OPS_RECERT_APPROVAL_REQUESTED', ft_opsRecertExecute_v1: 'OPS_RECERT_EXECUTION_REQUESTED', ft_opsRecertVerify_v1: 'OPS_RECERT_VERIFICATION_REQUESTED', ft_opsRecertMonitor_v1: 'OPS_RECERT_MONITORING_REQUESTED',
  ft_opsRecertCancel_v1: 'OPS_RECERT_CANCEL_REQUESTED', ft_opsRecertEnable_v1: 'OPS_RECERT_SWITCH_ON', ft_opsRecertDisable_v1: 'OPS_RECERT_SWITCH_OFF',
  ft_opsBackupExport_v1: 'OPS_BACKUP_EXPORTED', ft_opsBackupRecommend_v1: 'OPS_BACKUP_RESTORE_QUEUED', ft_opsBackupRun_v1: 'OPS_BACKUP_SNAPSHOT_REQUESTED', ft_opsBackupSchedule_v1: 'OPS_BACKUP_SCHEDULE_GRANTED', ft_opsBackupScheduleOff_v1: 'OPS_BACKUP_SCHEDULE_REVOKED',
  ft_opsLicenceQueue_v1: 'OPS_LICENCE_REVIEW_QUEUED', ft_opsLicenceDecide_v1: 'OPS_LICENCE_REVIEW_DECIDED',
  ft_recertObserve_v1: 'RECERT_OBSERVATION_RECORDED', ft_recertDecide_v1: 'RECERT_DECISION_RECORDED', ft_recertApproveRisk_v1: 'RECERT_RISK_APPROVED',
  // R77 item 14 POLICY ENFORCEMENT: every state-changing key (the evaluation is a pump step that changes no configuration)
  ft_policyEnforceDefine_v1: 'POLICY_ENFORCE_POLICY_DEFINED', ft_policyEnforceExceptionRequest_v1: 'POLICY_ENFORCE_EXCEPTION_REQUESTED', ft_policyEnforceExceptionApprove_v1: 'POLICY_ENFORCE_EXCEPTION_APPROVED', ft_policyEnforcePropose_v1: 'POLICY_ENFORCE_PROPOSED_TO_JOURNEY',
  ft_opsDeployPropose_v1: 'OPS_DEPLOY_PLAN_REQUESTED', ft_opsDeployApprove_v1: 'OPS_DEPLOY_APPROVAL_REQUESTED', ft_opsDeployExecute_v1: 'OPS_DEPLOY_EXECUTION_REQUESTED', ft_opsDeployVerify_v1: 'OPS_DEPLOY_VERIFICATION_REQUESTED', ft_opsDeployMonitor_v1: 'OPS_DEPLOY_MONITORING_REQUESTED',
  ft_opsDeployImport_v1: 'OPS_DEPLOY_SOURCE_IMPORT_REQUESTED', ft_opsDeployImportRevoke_v1: 'OPS_DEPLOY_SOURCE_IMPORT_REVOKED',
  ft_opsDeployCancel_v1: 'OPS_DEPLOY_CANCEL_REQUESTED', ft_opsDeployEnable_v1: 'OPS_DEPLOY_SWITCH_ON', ft_opsDeployDisable_v1: 'OPS_DEPLOY_SWITCH_OFF',
  // R76 AUDIT3: the remaining privileged mutations and exports of the coverage policy (docs/enterprise/AUDIT_COVERAGE_POLICY_R76.md)
  ft_auditorRevoke_v1: 'DELEGATION_REVOKED', ft_auditorScopeReduce_v1: 'DELEGATION_SCOPE_REDUCED', ft_exportOpen_v1: 'EVIDENCE_EXPORT_OPENED',
  ft_reportSettings_v1: 'REPORT_SETTINGS_CHANGED', ft_storageRunRetention_v1: 'EVIDENCE_RETENTION_RUN_REQUESTED', ft_setCollectionFlags_v1: 'COLLECTION_FLAGS_CHANGED', ft_auditRetention_v1: 'AUDIT_RETENTION_CHANGED', ft_manageSigningKey_v1: 'SIGNING_KEY_CHANGED', ft_evidenceRetention_v1: 'EVIDENCE_RETENTION_CHANGED',
  // R77 WS1 G11: sealing and attesting a review are mandatory-class governance writes
  ft_alertConfig_v1: 'ALERT_DESTINATION_CHANGED', ft_alertConfigClear_v1: 'ALERT_DESTINATION_CLEARED',   // LMR-03: non-identifying; no URL, host or secret is ever in the event
  ft_abandonCollectionJob_v1: 'COLLECTION_JOB_ABANDONED',   // CORRECTIVE: an administrator ending a collection is a privileged state change (intent-first; the job record also keeps terminal reason ADMINISTRATOR)
  ft_sealReview_v1: 'ATTESTATION_SEALED', ft_attestSeal_v1: 'ATTESTATION_DECIDED',
});

/** BEST_EFFORT class: appended after the operation; a failure is counted and never changes the outcome. Same single hook as the MANDATORY keys. */
export const BEST_EFFORT_AUDIT_KEYS: Readonly<Record<string, string>> = Object.freeze({
  ft_campCreateTemplate_v1: 'CAMPAIGN_TEMPLATE_CREATED', ft_campCreateCampaign_v1: 'CAMPAIGN_CREATED', ft_campMaterialize_v1: 'CAMPAIGN_MATERIALISED', ft_campTransition_v1: 'CAMPAIGN_TRANSITIONED',
  ft_campAssign_v1: 'CAMPAIGN_ASSIGNED', ft_campRevise_v1: 'CAMPAIGN_REVISED', ft_campAdvanceRecurrence_v1: 'CAMPAIGN_RECURRENCE_ADVANCED',
  ft_remConfirmLink_v1: 'REMEDIATION_LINK_CONFIRMED', ft_remRejectLink_v1: 'REMEDIATION_LINK_REJECTED',
  ft_resumeCollectionJob_v1: 'COLLECTION_JOB_RESUMED', ft_startCollectionJob_v1: 'COLLECTION_JOB_STARTED', ft_collectInventory_v1: 'INVENTORY_COLLECTED', ft_saveReviewViews_v1: 'REVIEW_VIEWS_SAVED', ft_collectExtendedDatasets_v1: 'EXTENDED_DATASETS_COLLECTED', ft_collectConfigSnapshot_v1: 'CONFIG_SNAPSHOT_COLLECTED', ft_designateBaseline_v1: 'REVIEW_BASELINE_DESIGNATED', ft_acknowledgeChanges_v1: 'DRIFT_ACKNOWLEDGED',
  ft_exportInventorySnapshot_v1: 'INVENTORY_EXPORTED', ft_getConfigDocumentation_v1: 'CONFIG_DOCUMENTATION_EXPORTED', ft_getReviewReport_v1: 'REVIEW_REPORT_EXPORTED', ft_exportAccessIntelligence_v1: 'ACCESS_INTELLIGENCE_EXPORTED', ft_exportLicenceReview_v1: 'LICENCE_REVIEW_EXPORTED', ft_downloadBriefing_v1: 'BRIEFING_DOWNLOADED',
  ft_auditorDecisions_v1: 'DELEGATION_READ_DECISIONS', ft_auditorPacks_v1: 'DELEGATION_READ_PACKS', ft_auditorRemediation_v1: 'DELEGATION_READ_REMEDIATION', ft_auditorSnapshots_v1: 'DELEGATION_READ_SNAPSHOTS',
  ft_exportAttestationLedger_v1: 'ATTESTATION_LEDGER_EXPORTED',
  refreshNow: 'COLLECTION_REFRESH_REQUESTED', exportTrustSnapshot: 'SNAPSHOT_EXPORTED',   // legacy resolvers, same hook
});

/** Delegated READ keys are recorded at most once per hour per key (bucketed operation id): a paging auditor must not flood the bounded trail. */
export const HOURLY_BUCKET_AUDIT_KEYS: ReadonlySet<string> = new Set(['ft_resumeCollectionJob_v1', 'ft_auditorDecisions_v1', 'ft_auditorPacks_v1', 'ft_auditorRemediation_v1', 'ft_auditorSnapshots_v1']);

/** Keys whose handler also serves a read-only PLAN/PREVIEW mode: only the mutating mode is audited (a plan changes nothing and records nothing). */
export const AUDIT_ONLY_WHEN: Readonly<Record<string, (payload: Record<string, unknown>) => boolean>> = Object.freeze({
  ft_storageDeleteRuns_v1: (p) => p.action === 'EXECUTE',
  ft_storageRunRetention_v1: (p) => p.mode === 'EXECUTE',
  ft_auditRetention_v1: (p) => p.action === 'SET',
  ft_writeRestoreFieldExecute_v1: (p) => p.mode === 'EXECUTE',
  ft_writeCreateTaskExecute_v1: (p) => p.mode === 'EXECUTE',
  ft_opsJourneyExecute_v1: (p) => p.mode === 'EXECUTE',
  ft_opsBulkExecute_v1: (p) => p.mode === 'EXECUTE',
  ft_opsRestoreExecute_v1: (p) => p.mode === 'EXECUTE',
  ft_opsAccessExecute_v1: (p) => p.mode === 'EXECUTE',
  ft_opsRecertExecute_v1: (p) => p.mode === 'EXECUTE',
  ft_opsDeployExecute_v1: (p) => p.mode === 'EXECUTE',
  ft_evidenceRetention_v1: (p) => p.action === 'SET',
  ft_reportSettings_v1: (p) => p.action === 'SET',
  ft_privacyFreeText_v1: (p) => p.action === 'REDACT',
});

/** Privacy operations are recorded WITHOUT attribution: an erasure must not re-create the identity it erases (the one event is non-identifying, C1.5). */
export const UNATTRIBUTED_AUDIT_KEYS: ReadonlySet<string> = new Set(['ft_privacyEraseConfirm_v1', 'ft_privacyFreeText_v1', 'ft_storageDeleteRuns_v1']);
