# Audit coverage policy (R76 AUDIT3, contract C1.4 / C6.7)

Status labels: IMPLEMENTED and LOCALLY_REACHABLE only (unit, integration and hostile tests against the in-memory stores). No HOSTED, PRODUCTION or CUSTOMER claim.

The policy is DATA (`src/domain/enterprise/auditCoveragePolicy.ts`) and is machine-checked against the registry, the legacy resolvers, the pump steps and the wiring (`tests/domain/enterprise/auditCoveragePolicyR76.test.ts`). The table below is generated from it and the test fails when they differ.

## Classes

| Class | Meaning | Mechanism |
|---|---|---|
| MANDATORY | Governance decisions, policy, role, delegation, privacy, deletion, privileged export, retention and monitoring configuration. A durable audit record is required. | INTENT_FIRST_OUTBOX: the intent is written BEFORE the mutation (failure refuses the operation: `AUDIT_UNAVAILABLE`, nothing changed); the event is appended after; if the append fails the caller gets `COMPLETED_AUDIT_PENDING` (never success) and the maintenance reconciles it. System steps: SYSTEM_APPEND_WITH_OUTBOX (below). |
| BEST_EFFORT | Operational, presentation and delegated-read activity. | BEST_EFFORT_APPEND: appended after a successful operation; a failed append is counted and never changes the outcome. Delegated auditor reads are recorded at most once per key per hour (bucketed operation id). |
| NOT_AUDITED | Routine reads and non-state-changing calls. Persisting every routine read would flood the bounded trail (5,000 events by default), so it is deliberately not done. Reads OF the audit trail never emit events (C1.5, no recursion). | none |

## One hook

All registry keys and the three legacy resolvers that need it go through the single `runWithMandatoryAudit` hook (`src/resolvers/enterprise/registry.ts`); no new infrastructure. `AUDIT_ONLY_WHEN` restricts keys with a read-only PLAN/PREVIEW/GET mode to their mutating mode (a plan records nothing).

## Legacy delete-all (`ft_deleteSnapshots_v1`)

Classified MANDATORY with the DELETION_RECEIPT mechanism. The audit family is part of the dataset the tool deletes: an audit event written between the authorised preview (whose fingerprint and per-family population cover the audit family) and the verification pass would be an unauthorised record that survives the deletion, so the delete-all would no longer be `DELETED`. The durable record of a delete-all is the signed deletion receipt (`deletionReceipt.ts`), which the administrator downloads. No unauthorised residue is the invariant; the source is checked to contain no audit write.

## Scheduled / pump / consumer mutations

Only steps that change governance state record an event: D.expireDueExceptions, D.reevaluateAfterCollection, V.recordObservedVerification, C.advanceDueRecurrences and R.sweepRetention. ONE event per step run with a count (`reasonCode COUNT:n`), unattributed (the system is the actor), appended after the step. The mutations are themselves durable immutable records (system actor, deterministic idempotency keys), so the failed append is parked in the OUTBOX with its KNOWN outcome (`auditStore.outbox`): the existing maintenance appends it as ALLOWED (reason RECONCILED_FROM_OUTBOX), never as INTERRUPTED. While unrecorded, the pump step reports FAILED `COMPLETED_AUDIT_PENDING`, not DONE. Derived outputs (briefings, exception ledger run, priority index) and housekeeping are NOT_AUDITED with the stated basis.

## A pending audit never satisfies an assurance claim (C6.7)

`pendingAuditEnvelope` is the one shape: `ok:false`, `code COMPLETED_AUDIT_PENDING`, `assuranceComplete:false` (also inside `data`, with `auditPending:true`), message "Do not repeat the change". `isAssuranceSuccess(result)` is the one predicate for "may be treated as complete for assurance, receipts, status or ledgers". The gadget renders `ok:false` as a refusal/error state (never success); a one-time artefact in `data` (for example a receipt) is kept but marked not-assurance-complete. Pack coverage declares the pending count (`auditPending`) in its manifest. Tests cover an interrupted operation per mutation class (decision, role, retention, system step).

## Limitations

* A key that is MANDATORY but called without an idempotency key or invocation id runs unaudited (legacy paths always have an invocation id).
* The legacy delete-all leaves no audit event by design (receipt only).
* Legacy resolvers have no attributed actor: their events are unattributed.
* The in-flight intent of an export open is counted as pending while the export runs; a pack manifest built in the same call may therefore show `auditPending` 1 for its own open (PACKINTEG may exclude its own operation).

## Table

<!-- POLICY_TABLE_BEGIN -->
| Key | Surface | Class | Mechanism | Event kind | Basis |
|---|---|---|---|---|---|
| `ft_recordDecision_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | DECISION_RECORDED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_recordApproval_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | APPROVAL_RECORDED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_submitVerification_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | VERIFICATION_SUBMITTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_saveRemediation_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | REMEDIATION_SAVED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_createException_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | EXCEPTION_CREATED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_renewException_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | EXCEPTION_RENEWED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_revokeException_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | EXCEPTION_REVOKED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_createPolicyVersion_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | POLICY_VERSION_CREATED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_selectEvaluationPolicy_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | POLICY_SELECTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_setVerificationPolicy_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | VERIFICATION_POLICY_SET | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_acceptPolicyUpgrade_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | POLICY_UPGRADE_ACCEPTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_declinePolicyUpgrade_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | POLICY_UPGRADE_DECLINED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_assignRole_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | ROLE_GRANTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_revokeRole_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | ROLE_REVOKED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_auditorGrant_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | DELEGATION_GRANT_CHANGED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_auditorExportOpen_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | DELEGATION_USED_EXPORT | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_identityConsentSet_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | IDENTITY_CONSENT_CHANGED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_privacyEraseConfirm_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | IDENTITY_ERASURE_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_privacyFreeText_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | FREE_TEXT_REDACTION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_storageDeleteRuns_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | EVIDENCE_DELETION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_writeRestoreFieldPropose_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_RESTORE_PLAN_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_writeRestoreFieldApprove_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_RESTORE_APPROVAL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_writeRestoreFieldExecute_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_RESTORE_EXECUTION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_writeRestoreFieldCancel_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_RESTORE_CANCEL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_writeRestoreFieldEnable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_RESTORE_SWITCH_ON | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_writeRestoreFieldDisable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_RESTORE_SWITCH_OFF | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_writeCreateTaskPropose_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_TASK_PLAN_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_writeCreateTaskApprove_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_TASK_APPROVAL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_writeCreateTaskExecute_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_TASK_EXECUTION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_writeCreateTaskReconcile_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_TASK_RECONCILE_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_writeCreateTaskCancel_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_TASK_CANCEL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_writeCreateTaskEnable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_TASK_SWITCH_ON | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_writeCreateTaskDisable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_TASK_SWITCH_OFF | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_writeCreateTaskLink_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | WRITE_TASK_LINK_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsJourneyPropose_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_JOURNEY_PLAN_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsJourneyApprove_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_JOURNEY_APPROVAL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsJourneyExecute_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_JOURNEY_EXECUTION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_opsJourneyVerify_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_JOURNEY_VERIFICATION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsJourneyMonitor_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_JOURNEY_MONITORING_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsJourneyCancel_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_JOURNEY_CANCEL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsJourneyEnable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_JOURNEY_SWITCH_ON | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsJourneyDisable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_JOURNEY_SWITCH_OFF | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsBulkPropose_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_BULK_PLAN_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsBulkApprove_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_BULK_APPROVAL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsBulkExecute_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_BULK_EXECUTION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_opsBulkVerify_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_BULK_VERIFICATION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsInboxApprove_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_INBOX_APPROVED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsInboxReject_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_INBOX_REJECTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsInboxCancel_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_INBOX_CANCEL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRestorePropose_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RESTORE_PLAN_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRestoreApprove_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RESTORE_APPROVAL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRestoreExecute_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RESTORE_EXECUTION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_opsRestoreVerify_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RESTORE_VERIFICATION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRestoreMonitor_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RESTORE_MONITORING_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRestoreCancel_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RESTORE_CANCEL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRestoreEnable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RESTORE_SWITCH_ON | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRestoreDisable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RESTORE_SWITCH_OFF | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsAccessPropose_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_ACCESS_PLAN_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsAccessApprove_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_ACCESS_APPROVAL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsAccessExecute_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_ACCESS_EXECUTION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_opsAccessVerify_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_ACCESS_VERIFICATION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsAccessMonitor_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_ACCESS_MONITORING_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsAccessCancel_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_ACCESS_CANCEL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsAccessEnable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_ACCESS_SWITCH_ON | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsAccessDisable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_ACCESS_SWITCH_OFF | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRecertPropose_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RECERT_PLAN_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRecertApprove_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RECERT_APPROVAL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRecertExecute_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RECERT_EXECUTION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_opsRecertVerify_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RECERT_VERIFICATION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRecertMonitor_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RECERT_MONITORING_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRecertCancel_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RECERT_CANCEL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRecertEnable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RECERT_SWITCH_ON | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsRecertDisable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_RECERT_SWITCH_OFF | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsBackupExport_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_BACKUP_EXPORTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsBackupRecommend_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_BACKUP_RESTORE_QUEUED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsBackupRun_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_BACKUP_SNAPSHOT_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsBackupSchedule_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_BACKUP_SCHEDULE_GRANTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsBackupScheduleOff_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_BACKUP_SCHEDULE_REVOKED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsLicenceQueue_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_LICENCE_REVIEW_QUEUED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsLicenceDecide_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_LICENCE_REVIEW_DECIDED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_recertObserve_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | RECERT_OBSERVATION_RECORDED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_recertDecide_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | RECERT_DECISION_RECORDED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_recertApproveRisk_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | RECERT_RISK_APPROVED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_policyEnforceDefine_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | POLICY_ENFORCE_POLICY_DEFINED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_policyEnforceExceptionRequest_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | POLICY_ENFORCE_EXCEPTION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_policyEnforceExceptionApprove_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | POLICY_ENFORCE_EXCEPTION_APPROVED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_policyEnforcePropose_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | POLICY_ENFORCE_PROPOSED_TO_JOURNEY | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsDeployPropose_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_DEPLOY_PLAN_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsDeployApprove_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_DEPLOY_APPROVAL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsDeployExecute_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_DEPLOY_EXECUTION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_opsDeployVerify_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_DEPLOY_VERIFICATION_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsDeployMonitor_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_DEPLOY_MONITORING_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsDeployImport_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_DEPLOY_SOURCE_IMPORT_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsDeployImportRevoke_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_DEPLOY_SOURCE_IMPORT_REVOKED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsDeployCancel_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_DEPLOY_CANCEL_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsDeployEnable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_DEPLOY_SWITCH_ON | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_opsDeployDisable_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | OPS_DEPLOY_SWITCH_OFF | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_auditorRevoke_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | DELEGATION_REVOKED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_auditorScopeReduce_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | DELEGATION_SCOPE_REDUCED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_exportOpen_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | EVIDENCE_EXPORT_OPENED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_reportSettings_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | REPORT_SETTINGS_CHANGED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_storageRunRetention_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | EVIDENCE_RETENTION_RUN_REQUESTED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_setCollectionFlags_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | COLLECTION_FLAGS_CHANGED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_auditRetention_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | AUDIT_RETENTION_CHANGED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_manageSigningKey_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | SIGNING_KEY_CHANGED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_evidenceRetention_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | EVIDENCE_RETENTION_CHANGED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required (only the mutating mode is audited) |
| `ft_alertConfig_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | ALERT_DESTINATION_CHANGED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_alertConfigClear_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | ALERT_DESTINATION_CLEARED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_sealReview_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | ATTESTATION_SEALED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_attestSeal_v1` | REGISTRY | MANDATORY | INTENT_FIRST_OUTBOX | ATTESTATION_DECIDED | Governance state, policy, role, delegation, privacy or privileged export: durable audit required |
| `ft_deleteSnapshots_v1` | LEGACY | MANDATORY | DELETION_RECEIPT | - | Delete-all of stored evidence. The audit family is part of the deleted dataset: writing an event between the authorised preview and the verification pass would create unauthorised residue, so the durable record is the signed deletion receipt (deletionReceipt.ts), not an audit event |
| `ft_campCreateTemplate_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | CAMPAIGN_TEMPLATE_CREATED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_campCreateCampaign_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | CAMPAIGN_CREATED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_campMaterialize_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | CAMPAIGN_MATERIALISED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_campTransition_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | CAMPAIGN_TRANSITIONED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_campAssign_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | CAMPAIGN_ASSIGNED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_campRevise_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | CAMPAIGN_REVISED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_campAdvanceRecurrence_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | CAMPAIGN_RECURRENCE_ADVANCED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_remConfirmLink_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | REMEDIATION_LINK_CONFIRMED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_remRejectLink_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | REMEDIATION_LINK_REJECTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_startCollectionJob_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | COLLECTION_JOB_STARTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_collectInventory_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | INVENTORY_COLLECTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_saveReviewViews_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | REVIEW_VIEWS_SAVED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_collectExtendedDatasets_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | EXTENDED_DATASETS_COLLECTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_collectConfigSnapshot_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | CONFIG_SNAPSHOT_COLLECTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_designateBaseline_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | REVIEW_BASELINE_DESIGNATED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_acknowledgeChanges_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | DRIFT_ACKNOWLEDGED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_exportInventorySnapshot_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | INVENTORY_EXPORTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_getConfigDocumentation_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | CONFIG_DOCUMENTATION_EXPORTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_getReviewReport_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | REVIEW_REPORT_EXPORTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_exportAccessIntelligence_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | ACCESS_INTELLIGENCE_EXPORTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_exportLicenceReview_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | LICENCE_REVIEW_EXPORTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_downloadBriefing_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | BRIEFING_DOWNLOADED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_auditorDecisions_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | DELEGATION_READ_DECISIONS | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_auditorPacks_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | DELEGATION_READ_PACKS | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_auditorRemediation_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | DELEGATION_READ_REMEDIATION | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_auditorSnapshots_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | DELEGATION_READ_SNAPSHOTS | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_exportAttestationLedger_v1` | REGISTRY | BEST_EFFORT | BEST_EFFORT_APPEND | ATTESTATION_LEDGER_EXPORTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `refreshNow` | LEGACY | BEST_EFFORT | BEST_EFFORT_APPEND | COLLECTION_REFRESH_REQUESTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `exportTrustSnapshot` | LEGACY | BEST_EFFORT | BEST_EFFORT_APPEND | SNAPSHOT_EXPORTED | Operational, presentation or delegated-read activity: recorded when possible, never blocks |
| `ft_alertInbox_v1` | REGISTRY | NOT_AUDITED | NONE | - | INBOX_BOOKKEEPING: list/status reads and an acknowledgement flag on a derived alert; no evidence leaves and no governance decision changes (the destination changes are MANDATORY-audited via ft_alertConfig_v1 / ft_alertConfigClear_v1) |
| `ft_resumeCollectionJob_v1` | REGISTRY | NOT_AUDITED | NONE | - | STEP_OF_AUDITED_OPERATION: drives the already-admitted administrator collection job one more step (same state machine and checkpoints as ft_startCollectionJob_v1, which is BEST_EFFORT-audited); no new governance state |
| `ft_abandonCollectionJob_v1` | REGISTRY | NOT_AUDITED | NONE | - | JOB_RECORD_IS_THE_TRACE: ends the administrator's own collection job; the job record keeps the terminal state and reason ADMINISTRATOR (state-machine transition audit emitted by the runner); committed evidence is untouched |
| `ft_auditorAudit_v1` | REGISTRY | NOT_AUDITED | NONE | - | READS_AUDIT_TRAIL_NO_RECURSION: reading the audit trail emits no audit event (C1.5) |
| `ft_auditorExportPage_v1` | REGISTRY | NOT_AUDITED | NONE | - | PAGE_OF_AUDITED_SESSION: a page of an export whose open (ft_auditorExportOpen_v1) is MANDATORY-audited; every page is re-authorised |
| `ft_auditorGrantList_v1` | REGISTRY | NOT_AUDITED | NONE | - | LEDGER_READ: administrator read of the grant ledger (the grants themselves are MANDATORY-audited when changed) |
| `ft_auditorMyAccess_v1` | REGISTRY | NOT_AUDITED | NONE | - | SELF_INTROSPECTION: the caller reads its own grant; no evidence leaves |
| `ft_campCompletion_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_campGet_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_campListItems_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_campListTemplates_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_campList_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_campProgress_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_campVerifyIntegrity_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_compareInventoryDocument_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_compareAccessConfig_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_diffInventory_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_exportPage_v1` | REGISTRY | NOT_AUDITED | NONE | - | PAGE_OF_AUDITED_SESSION: a page of an export whose open (ft_exportOpen_v1) is MANDATORY-audited |
| `ft_getAppDisclosure_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getBeforeAfter_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getAttestationLedger_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getBriefing_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getChangesSinceReview_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getCollectionJobStatus_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getCollectionPreflight_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getCollectionStatus_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getFirstResultChecklist_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getControlEvidenceMap_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getDependencyImpact_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getDriftMonitor_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getEffectiveAccessReview_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getAccessAsOf_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getEffectiveAccess_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getUtilisationReview_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getLicenceReview_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getEvaluationPolicy_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getExceptionRegister_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getExceptionsView_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getExtendedCoverage_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_compareExtendedDatasets_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_listConfigSnapshots_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_verifyConfigSnapshot_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_previewConfigSnapshotRestore_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getChangeAttribution_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_writeRestoreFieldGet_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_writeCreateTaskGet_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getFirstRunGuide_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getAccessCoverage_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getPersonAccess_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getIssueSecurityOverview_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getGroupMembers_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getGovernanceDashboard_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getHealthQueue_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getHygieneView_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getInventorySnapshot_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getMigrationIdRemap_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getMigrationPlan_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getMigrationReadiness_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getItemStatus_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getLicenceCandidates_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getOutcomeEvidenceRow_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getPolicyUpgradeNotice_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getPolicyUpgradePreview_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getProjectReview_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getReviewViews_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getSharingInventory_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getSigningKeys_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getSupportDetails_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_getVerificationPolicy_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_identityConsentGet_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_listGovernanceAudit_v1` | REGISTRY | NOT_AUDITED | NONE | - | READS_AUDIT_TRAIL_NO_RECURSION: reading the audit trail emits no audit event (C1.5) |
| `ft_listGovernanceCampaigns_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_listGovernanceDecisions_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_listGovernanceExceptions_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_listGovernanceRemediation_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_listGovernanceRisks_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_listInventorySnapshots_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_listPolicyVersions_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_listRemediation_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_listRoles_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_planChange_v1` | REGISTRY | NOT_AUDITED | NONE | - | PLANNING_ONLY: computes a change plan; applies nothing |
| `ft_privacyEraseContinue_v1` | REGISTRY | NOT_AUDITED | NONE | - | STEP_OF_AUDITED_OPERATION: resumes an erasure whose confirmation step (ft_privacyEraseConfirm_v1) is MANDATORY-audited; attribution erasure emits exactly one AUDIT_ATTRIBUTION_ERASED event |
| `ft_privacyEraseList_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_privacyErasePreview_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_privacyEraseStatus_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_queryHistory_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_remDiscover_v1` | REGISTRY | NOT_AUDITED | NONE | - | READ_THROUGH_CACHE: reads Jira issue status as the viewer and refreshes a derived cache; no governance state |
| `ft_remRefresh_v1` | REGISTRY | NOT_AUDITED | NONE | - | READ_THROUGH_CACHE: reads Jira issue status as the viewer and refreshes a derived cache; no governance state |
| `ft_searchInventory_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_storagePublishStatus_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_storageReconcileDrafts_v1` | REGISTRY | NOT_AUDITED | NONE | - | HOUSEKEEPING_OF_OWN_DRAFTS: finishes or abandons the app's own incomplete publication drafts; the publication state record is the trace, no evidence or governance state changes |
| `ft_verifyInventoryDocument_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsJourneyCollect_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsJourneyGet_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsInboxList_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsRestoreCollect_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsRestoreGet_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsAccessCollect_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsAccessGet_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsRecertCollect_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsRecertGet_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsBackupCoverage_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsBackupPoints_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsBackupDifferences_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsLicenceReport_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsLicenceGet_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_recertStatus_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsDeployCollect_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsDeployGet_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsDeployImports_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_opsDeployPostCheck_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `ft_policyEnforceGet_v1` | REGISTRY | NOT_AUDITED | NONE | - | ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail) |
| `getStatusSnapshot` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `getBuildInfo` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `getBackendBuildIdentity` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `debugSnapshotState` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `getSnapshotDebug` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `getSnapshotVariant` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `ping` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `ensureFirstSnapshot` | LEGACY | NOT_AUDITED | NONE | - | BOOTSTRAP: idempotent first-load creation of the first snapshot; the snapshot ledger and hash chain are the record |
| `probe` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `getDashboardSnapshotV1` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `ft_getDashboardState_v1` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `ft_setUiBuildSha_v1` | LEGACY | NOT_AUDITED | NONE | - | BUILD_MARKER: writes the UI build identity marker; no governance or evidence state |
| `ft_contractProof_dashEnvelope_v1` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `ft_getInstallMarker_v1` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `ft_getSnapshotAnchor_v1` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `ft_getRuntimeProof_v1` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `ft_getTrustPanelProof_v1` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `ft_getEnterpriseGovernanceState_v1` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `ft_getEnterpriseSellabilityPanels_v1` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `ft_smokeIdentity_v1` | LEGACY | NOT_AUDITED | NONE | - | ROUTINE_READ_OR_DIAGNOSTIC: not persisted |
| `D.expireDueExceptions` | SYSTEM | MANDATORY | SYSTEM_APPEND_WITH_OUTBOX | EXCEPTION_EXPIRED_SYSTEM | An exception stops suppressing: a governance state change made by the system |
| `D.reevaluateAfterCollection` | SYSTEM | MANDATORY | SYSTEM_APPEND_WITH_OUTBOX | REEVALUATION_APPLIED_SYSTEM | System re-evaluation appends governance records (risk status changes) |
| `V.recordObservedVerification` | SYSTEM | MANDATORY | SYSTEM_APPEND_WITH_OUTBOX | VERIFICATION_RECORDED_SYSTEM | Machine-observed verification records change remediation state |
| `C.advanceDueRecurrences` | SYSTEM | MANDATORY | SYSTEM_APPEND_WITH_OUTBOX | CAMPAIGN_RECURRENCE_CREATED_SYSTEM | New campaign instances are created by the schedule |
| `R.sweepRetention` | SYSTEM | MANDATORY | SYSTEM_APPEND_WITH_OUTBOX | RETENTION_SWEEP_DELETED_SYSTEM | Evidence past the audit period is deleted by the system (privacy / deletion operation) |
| `A.reconcileDrafts` | SYSTEM | NOT_AUDITED | NONE | - | HOUSEKEEPING_OF_OWN_DRAFTS: publication state record is the trace |
| `H.reconcileRemediationHistory` | SYSTEM | NOT_AUDITED | NONE | - | Heals stored history and reconciles/trims the audit trail itself: emits no audit events (C1.5), counters only |
| `P.privacyMaintenance` | SYSTEM | NOT_AUDITED | NONE | - | STEP_OF_AUDITED_OPERATION: resumes an erasure whose request is MANDATORY-audited; attribution erasure emits one AUDIT_ATTRIBUTION_ERASED event |
| `P.backfillPriorityIndex` | SYSTEM | NOT_AUDITED | NONE | - | DERIVED_CACHE: ordering facts derived from existing records |
| `E.evaluateExceptions` | SYSTEM | NOT_AUDITED | NONE | - | DERIVED_ANALYSIS: ledger run reproducible from stored evidence; no decision is made |
| `B.generateBriefings` | SYSTEM | NOT_AUDITED | NONE | - | DERIVED_DOCUMENT: briefing generated from existing records |
| `N.deliverAlerts` | SYSTEM | NOT_AUDITED | NONE | - | DERIVED_NOTIFICATION: harvests alerts from existing briefing/ledger records into the in-product inbox (idempotent) and, only when egress is enabled, delivers minimised payloads; outcome counters are the trace |
| `K.scheduledBackup` | SYSTEM | NOT_AUDITED | NONE | - | STEP_OF_AUDITED_OPERATION: the tick appends its own MANDATORY SCHEDULED_BACKUP_STARTED and SCHEDULED_BACKUP_FINISHED events (SYSTEM_JOB attribution); no unattended work runs without the start event |
| `S.pumpStatus` | SYSTEM | NOT_AUDITED | NONE | - | VISIBILITY_RECORD: the status record is itself the trace of the pump |
| `collection-pump` | SYSTEM | NOT_AUDITED | NONE | - | ROUTINE_COLLECTION: each run leaves its SCHEDULE_RUN record and hash-chain entry (the authoritative per-run record) |
| `collection-consumer` | SYSTEM | NOT_AUDITED | NONE | - | ROUTINE_COLLECTION: continuation of an authorised collection; the job and run records are the trace |
<!-- POLICY_TABLE_END -->
