/**
 * R76d licence LAPSE POLICY: the ONE table that decides, per enterprise resolver key, what the entitlement state may do (owner directive R76 E: preserve essential privacy and existing-evidence
 * capabilities; deny NEW paid operations on stale / expired / inactive / malformed / unavailable entitlement unless a separately authorised policy permits the specific operation).
 * Pure: no I/O, no clock, no @forge import. Consumed by the central authorisation (`assurance/authorize.ts`, through the registry's per-key requirement) and enforced by `licenceWorkDecision`.
 *
 *   FREE_FLOOR / EVIDENCE_ACCESS / EVIDENCE_VERIFICATION / EVIDENCE_DELETION   never blocked by licence (free-tier keys, and PAID-class READS of already stored evidence: R76 M3)
 *   EVIDENCE_EXPORT                    export of EXISTING stored evidence (including the verifiable pack format 5 and its remediation history: R76 M2) survives a lapse, a stale or unavailable
 *                                      answer; refused only for an installation that was NEVER licensed (reason LICENSE_UNDEFINED)
 *   CONTINUE_AUTHORISED_WORK           finishing or closing work already in flight (record a decision, approve, revoke, confirm a link): allowed inside the stale window, denied on a lapse
 *   NEW_PAID_WORK                      starting something new (campaigns, exceptions, policy authoring, configuration, new discovery traversals): denied unless entitled and FRESH
 * A key with no row here is denied as NEW_PAID_WORK (fail closed); the test enumerates every shipped key, so a new key without a decision fails CI.
 */
import type { FeatureId } from './capabilityTiers';
import { LICENCE_WORK_CLASSES, type LicenceWorkClass } from './licenceFreshness';
import type { EntitlementAssessment } from './entitlement';

export const KEY_LAPSE_CLASS: Readonly<Record<string, LicenceWorkClass>> = Object.freeze({
  // storage
  ft_storagePublishStatus_v1: 'EVIDENCE_ACCESS',
  ft_storageRunRetention_v1: 'EVIDENCE_DELETION',
  ft_storageDeleteRuns_v1: 'EVIDENCE_DELETION',
  ft_storageReconcileDrafts_v1: 'FREE_FLOOR',
  // collection
  ft_startCollectionJob_v1: 'FREE_FLOOR',
  ft_resumeCollectionJob_v1: 'FREE_FLOOR',
  ft_abandonCollectionJob_v1: 'FREE_FLOOR',
  ft_getCollectionJobStatus_v1: 'EVIDENCE_ACCESS',
  ft_getCollectionStatus_v1: 'EVIDENCE_ACCESS',
  ft_getCollectionPreflight_v1: 'EVIDENCE_ACCESS',
  ft_getFirstRunGuide_v1: 'EVIDENCE_ACCESS',
  ft_getFirstResultChecklist_v1: 'EVIDENCE_ACCESS',
  ft_getSupportDetails_v1: 'EVIDENCE_ACCESS',
  // R76f: never blocked at the gate: disabling / reducing optional monitoring must work in EVERY licence state. Premium ACTIVATION is decided inside the handler by the typed table in collection/monitoringConfigPolicy.ts.
  ft_setCollectionFlags_v1: 'FREE_FLOOR',
  // campaigns
  ft_campCreateTemplate_v1: 'NEW_PAID_WORK',
  ft_campListTemplates_v1: 'EVIDENCE_ACCESS',
  ft_campCreateCampaign_v1: 'NEW_PAID_WORK',
  ft_campMaterialize_v1: 'NEW_PAID_WORK',
  ft_campTransition_v1: 'CONTINUE_AUTHORISED_WORK',
  ft_campAdvanceRecurrence_v1: 'CONTINUE_AUTHORISED_WORK',
  ft_campAssign_v1: 'NEW_PAID_WORK',
  ft_campRevise_v1: 'NEW_PAID_WORK',
  ft_campGet_v1: 'EVIDENCE_ACCESS',
  ft_campList_v1: 'EVIDENCE_ACCESS',
  ft_campListItems_v1: 'EVIDENCE_ACCESS',
  ft_campProgress_v1: 'EVIDENCE_ACCESS',
  ft_campCompletion_v1: 'EVIDENCE_ACCESS',
  ft_campVerifyIntegrity_v1: 'EVIDENCE_VERIFICATION',
  // decisions
  ft_assignRole_v1: 'NEW_PAID_WORK',
  ft_revokeRole_v1: 'FREE_FLOOR',                 // R76f owner directive: revoking delegated access works in ANY licence state
  ft_recordDecision_v1: 'CONTINUE_AUTHORISED_WORK',
  ft_recordApproval_v1: 'CONTINUE_AUTHORISED_WORK',
  ft_createException_v1: 'NEW_PAID_WORK',
  ft_renewException_v1: 'NEW_PAID_WORK',
  ft_revokeException_v1: 'FREE_FLOOR',            // R76f: reducing optional activity / revoking an exception works in ANY licence state
  ft_saveRemediation_v1: 'CONTINUE_AUTHORISED_WORK',
  ft_submitVerification_v1: 'CONTINUE_AUTHORISED_WORK',
  ft_getExceptionRegister_v1: 'EVIDENCE_ACCESS',
  ft_listRoles_v1: 'EVIDENCE_ACCESS',
  ft_listRemediation_v1: 'EVIDENCE_ACCESS',
  ft_getItemStatus_v1: 'EVIDENCE_ACCESS',
  ft_queryHistory_v1: 'EVIDENCE_ACCESS',
  ft_getOutcomeEvidenceRow_v1: 'EVIDENCE_ACCESS',
  // reporting
  ft_getGovernanceDashboard_v1: 'EVIDENCE_ACCESS',
  ft_getExceptionsView_v1: 'EVIDENCE_ACCESS',      // R76d REACH: reads the stored exceptions ledger
  ft_getBriefing_v1: 'EVIDENCE_ACCESS',            // R76d REACH: re-authorised view of a stored briefing
  ft_downloadBriefing_v1: 'FREE_FLOOR',       // R76d REACH: download of an existing stored briefing (audited)
  ft_listGovernanceRisks_v1: 'EVIDENCE_ACCESS',
  ft_listGovernanceCampaigns_v1: 'EVIDENCE_ACCESS',
  ft_listGovernanceDecisions_v1: 'EVIDENCE_ACCESS',
  ft_listGovernanceExceptions_v1: 'EVIDENCE_ACCESS',
  ft_listGovernanceRemediation_v1: 'EVIDENCE_ACCESS',
  ft_listGovernanceAudit_v1: 'EVIDENCE_ACCESS',
  ft_exportOpen_v1: 'EVIDENCE_EXPORT',
  ft_exportPage_v1: 'EVIDENCE_EXPORT',
  // policy
  ft_createPolicyVersion_v1: 'NEW_PAID_WORK',
  ft_listPolicyVersions_v1: 'EVIDENCE_ACCESS',
  ft_getControlEvidenceMap_v1: 'EVIDENCE_ACCESS',
  ft_selectEvaluationPolicy_v1: 'NEW_PAID_WORK',
  ft_getEvaluationPolicy_v1: 'EVIDENCE_ACCESS',
  // inventory
  ft_getEffectiveAccessReview_v1: 'EVIDENCE_ACCESS',
  ft_getHygieneView_v1: 'EVIDENCE_ACCESS',
  ft_collectInventory_v1: 'FREE_FLOOR',
  ft_listInventorySnapshots_v1: 'EVIDENCE_ACCESS',
  ft_getInventorySnapshot_v1: 'EVIDENCE_ACCESS',
  ft_diffInventory_v1: 'EVIDENCE_ACCESS',
  ft_getDependencyImpact_v1: 'EVIDENCE_ACCESS',
  ft_getDriftMonitor_v1: 'EVIDENCE_ACCESS',
  ft_getHealthQueue_v1: 'EVIDENCE_ACCESS',
  ft_exportInventorySnapshot_v1: 'FREE_FLOOR',
  ft_verifyInventoryDocument_v1: 'EVIDENCE_VERIFICATION',
  ft_compareInventoryDocument_v1: 'EVIDENCE_VERIFICATION',
  ft_getReviewViews_v1: 'EVIDENCE_ACCESS',
  ft_saveReviewViews_v1: 'NEW_PAID_WORK',
  // R77 CR-14/A9/A10: the list reads stored committed evidence (readable in every licence state); designation and acknowledgement are new governance writes
  ft_getChangesSinceReview_v1: 'EVIDENCE_ACCESS', ft_designateBaseline_v1: 'NEW_PAID_WORK', ft_acknowledgeChanges_v1: 'NEW_PAID_WORK',
  // R77 WS1 G11: the ledger is stored evidence (readable and exportable in every licence state); sealing and attesting are new governance writes
  ft_getAttestationLedger_v1: 'EVIDENCE_ACCESS', ft_sealReview_v1: 'NEW_PAID_WORK', ft_attestSeal_v1: 'NEW_PAID_WORK', ft_exportAttestationLedger_v1: 'FREE_FLOOR',
  ft_getBeforeAfter_v1: 'EVIDENCE_ACCESS',
  ft_planChange_v1: 'EVIDENCE_ACCESS',
  ft_getLicenceCandidates_v1: 'EVIDENCE_ACCESS',
  ft_getSharingInventory_v1: 'NEW_PAID_WORK',   // R77-L2: reads filters and dashboards LIVE from Jira (no stored version): fresh collection, not access to stored evidence. Its stored counterpart is ft_getReviewReport_v1 (FREE_FLOOR).
  ft_getProjectReview_v1: 'EVIDENCE_ACCESS',
  ft_getReviewReport_v1: 'FREE_FLOOR',
  ft_getAppDisclosure_v1: 'EVIDENCE_ACCESS',
  // R77 migration readiness (B12/B13/B16): document-based computation over two files in the request, like ft_compareInventoryDocument_v1; no stored evidence read, flag default OFF
  ft_getMigrationReadiness_v1: 'EVIDENCE_VERIFICATION', ft_getMigrationPlan_v1: 'EVIDENCE_VERIFICATION', ft_getMigrationIdRemap_v1: 'EVIDENCE_VERIFICATION',
  ft_getConfigDocumentation_v1: 'FREE_FLOOR',
  ft_searchInventory_v1: 'EVIDENCE_ACCESS',
  // R77 access intelligence: reads of stored committed evidence only (no collection, no Jira call): readable in every licence state; the export is an export of existing evidence (free floor)
  ft_getEffectiveAccess_v1: 'EVIDENCE_ACCESS', ft_getAccessAsOf_v1: 'EVIDENCE_ACCESS', ft_compareAccessConfig_v1: 'EVIDENCE_ACCESS', ft_getUtilisationReview_v1: 'EVIDENCE_ACCESS', ft_getAccessCoverage_v1: 'EVIDENCE_ACCESS', ft_exportAccessIntelligence_v1: 'FREE_FLOOR', ft_getLicenceReview_v1: 'EVIDENCE_ACCESS', ft_exportLicenceReview_v1: 'FREE_FLOOR',
  // R77 EFFCOV-DEEPER: live reads of one person's groups and of project security levels (fresh analysis, not stored evidence): paid work, refused with zero Jira calls after a lapse
  ft_getPersonAccess_v1: 'NEW_PAID_WORK', ft_getIssueSecurityOverview_v1: 'NEW_PAID_WORK', ft_getGroupMembers_v1: 'NEW_PAID_WORK',
  // R77 (flag-gated, default OFF; reads only)
  ft_getExtendedCoverage_v1: 'EVIDENCE_ACCESS',
  ft_getChangeAttribution_v1: 'EVIDENCE_ACCESS',
  // R77 CFG-CMP (flag ENTERPRISE_CONFIG_COMPARISON, default OFF): reads two stored captures only, no collection, no Jira call
  ft_compareExtendedDatasets_v1: 'EVIDENCE_ACCESS',
  ft_collectExtendedDatasets_v1: 'FREE_FLOOR',
  // R77 verified configuration snapshots (flag ENTERPRISE_SNAPSHOT_COLLECTOR, default OFF): collection is a bounded read of the customer's own configuration (free floor like ft_collectExtendedDatasets_v1); listing and verification read stored evidence
  ft_collectConfigSnapshot_v1: 'FREE_FLOOR', ft_listConfigSnapshots_v1: 'EVIDENCE_ACCESS', ft_verifyConfigSnapshot_v1: 'EVIDENCE_VERIFICATION', ft_previewConfigSnapshotRestore_v1: 'EVIDENCE_ACCESS',
  // R77 WRITE C2 (restore a trashed field; default OFF, not wired in production): the table is WRITE_RESOLVER_LAPSE_CLASS in writes/writePort.ts, pinned equal by a test
  ft_writeRestoreFieldPropose_v1: 'NEW_PAID_WORK', ft_writeRestoreFieldApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_writeRestoreFieldExecute_v1: 'NEW_PAID_WORK', ft_writeRestoreFieldEnable_v1: 'NEW_PAID_WORK', ft_writeRestoreFieldDisable_v1: 'FREE_FLOOR', ft_writeRestoreFieldCancel_v1: 'FREE_FLOOR', ft_writeRestoreFieldGet_v1: 'EVIDENCE_ACCESS',
  // R77 WC-C1 create-task (default OFF, not wired in production): the table is WRITE_CREATE_TASK_LAPSE_CLASS in resolvers/enterprise/modules/writeCreateTask.ts, pinned equal by a test
  ft_writeCreateTaskPropose_v1: 'NEW_PAID_WORK', ft_writeCreateTaskApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_writeCreateTaskExecute_v1: 'NEW_PAID_WORK', ft_writeCreateTaskReconcile_v1: 'CONTINUE_AUTHORISED_WORK', ft_writeCreateTaskCancel_v1: 'FREE_FLOOR', ft_writeCreateTaskGet_v1: 'EVIDENCE_ACCESS', ft_writeCreateTaskEnable_v1: 'NEW_PAID_WORK', ft_writeCreateTaskDisable_v1: 'FREE_FLOOR', ft_writeCreateTaskLink_v1: 'CONTINUE_AUTHORISED_WORK',
  // R77 OPS-JOURNEY (unused/duplicate field journey; default OFF, not wired in production): the table is OPS_JOURNEY_LAPSE_CLASS in resolvers/enterprise/modules/opsJourney.ts, pinned equal by a test
  ft_opsJourneyCollect_v1: 'FREE_FLOOR', ft_opsJourneyGet_v1: 'EVIDENCE_ACCESS', ft_opsJourneyPropose_v1: 'NEW_PAID_WORK', ft_opsJourneyApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsJourneyExecute_v1: 'NEW_PAID_WORK', ft_opsJourneyVerify_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsJourneyMonitor_v1: 'NEW_PAID_WORK', ft_opsJourneyEnable_v1: 'NEW_PAID_WORK', ft_opsJourneyDisable_v1: 'FREE_FLOOR', ft_opsJourneyCancel_v1: 'FREE_FLOOR',
  // R77 OPS-JOURNEY 2: bulk clean-up and the recommendation inbox (tables OPS_BULK_LAPSE_CLASS / OPS_INBOX_LAPSE_CLASS in resolvers/enterprise/modules/, pinned equal by a test). Deciding NOT to act (reject, cancel) and the list stay free.
  ft_opsBulkPropose_v1: 'NEW_PAID_WORK', ft_opsBulkApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsBulkExecute_v1: 'NEW_PAID_WORK', ft_opsBulkVerify_v1: 'CONTINUE_AUTHORISED_WORK',
  ft_opsInboxList_v1: 'EVIDENCE_ACCESS', ft_opsInboxApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsInboxReject_v1: 'FREE_FLOOR', ft_opsInboxCancel_v1: 'FREE_FLOOR',
  // R77 OPS-RESTORE / OPS-ACCESS / OPS-RECERT (default OFF, not wired in production): tables are OPS_*_LAPSE_CLASS in resolvers/enterprise/modules/ops{Restore,Access,Recert}.ts, pinned equal by a test
  ft_opsRestoreCollect_v1: 'FREE_FLOOR', ft_opsRestoreGet_v1: 'EVIDENCE_ACCESS', ft_opsRestorePropose_v1: 'NEW_PAID_WORK', ft_opsRestoreApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsRestoreExecute_v1: 'NEW_PAID_WORK', ft_opsRestoreVerify_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsRestoreMonitor_v1: 'NEW_PAID_WORK', ft_opsRestoreEnable_v1: 'NEW_PAID_WORK', ft_opsRestoreDisable_v1: 'FREE_FLOOR', ft_opsRestoreCancel_v1: 'FREE_FLOOR',
  ft_opsAccessCollect_v1: 'FREE_FLOOR', ft_opsAccessGet_v1: 'EVIDENCE_ACCESS', ft_opsAccessPropose_v1: 'NEW_PAID_WORK', ft_opsAccessApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsAccessExecute_v1: 'NEW_PAID_WORK', ft_opsAccessVerify_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsAccessMonitor_v1: 'NEW_PAID_WORK', ft_opsAccessEnable_v1: 'NEW_PAID_WORK', ft_opsAccessDisable_v1: 'FREE_FLOOR', ft_opsAccessCancel_v1: 'FREE_FLOOR',
  ft_opsRecertCollect_v1: 'FREE_FLOOR', ft_opsRecertGet_v1: 'EVIDENCE_ACCESS', ft_opsRecertPropose_v1: 'NEW_PAID_WORK', ft_opsRecertApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsRecertExecute_v1: 'NEW_PAID_WORK', ft_opsRecertVerify_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsRecertMonitor_v1: 'NEW_PAID_WORK', ft_opsRecertEnable_v1: 'NEW_PAID_WORK', ft_opsRecertDisable_v1: 'FREE_FLOOR', ft_opsRecertCancel_v1: 'FREE_FLOOR',
  // R77 OPS-BACKUP / OPS-LICENCE (default OFF, not wired in production): tables are OPS_BACKUP_LAPSE_CLASS and OPS_LICENCE_LAPSE_CLASS in resolvers/enterprise/modules/ops{Backup,Licence}.ts, pinned equal by a test
  ft_opsBackupCoverage_v1: 'FREE_FLOOR', ft_opsBackupPoints_v1: 'EVIDENCE_ACCESS', ft_opsBackupExport_v1: 'FREE_FLOOR', ft_opsBackupDifferences_v1: 'EVIDENCE_ACCESS', ft_opsBackupRecommend_v1: 'NEW_PAID_WORK', ft_opsBackupRun_v1: 'NEW_PAID_WORK', ft_opsBackupSchedule_v1: 'NEW_PAID_WORK', ft_opsBackupScheduleOff_v1: 'FREE_FLOOR',
  ft_opsLicenceReport_v1: 'EVIDENCE_ACCESS', ft_opsLicenceQueue_v1: 'NEW_PAID_WORK', ft_opsLicenceGet_v1: 'EVIDENCE_ACCESS', ft_opsLicenceDecide_v1: 'CONTINUE_AUTHORISED_WORK',
  // R77 OPINTEL recertification data source (table OPS_RECERT_SOURCE_LAPSE_CLASS in resolvers/enterprise/modules/opsRecertSource.ts, pinned equal by a test)
  ft_recertObserve_v1: 'FREE_FLOOR', ft_recertStatus_v1: 'EVIDENCE_ACCESS', ft_recertDecide_v1: 'NEW_PAID_WORK', ft_recertApproveRisk_v1: 'CONTINUE_AUTHORISED_WORK',
  // R77 OPINTEL recertification data source (table OPS_RECERT_LAPSE_CLASS in resolvers/enterprise/modules/opsRecert.ts, pinned equal by a test)
  // R77 item 14 POLICY ENFORCEMENT: the table is POLICY_ENFORCE_LAPSE_CLASS in resolvers/enterprise/modules/policyEnforce.ts, pinned equal by a test
  ft_policyEnforceGet_v1: 'EVIDENCE_ACCESS', ft_policyEnforceDefine_v1: 'NEW_PAID_WORK', ft_policyEnforceExceptionRequest_v1: 'NEW_PAID_WORK', ft_policyEnforceExceptionApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_policyEnforcePropose_v1: 'NEW_PAID_WORK',
  // R77 OPS-DEPLOY (cross-environment deployment journey; default OFF, not wired in production): table is OPS_DEPLOY_LAPSE_CLASS in resolvers/enterprise/modules/opsDeploy.ts, pinned equal by a test
  ft_opsDeployCollect_v1: 'FREE_FLOOR', ft_opsDeployGet_v1: 'EVIDENCE_ACCESS', ft_opsDeployPropose_v1: 'NEW_PAID_WORK', ft_opsDeployApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsDeployExecute_v1: 'NEW_PAID_WORK', ft_opsDeployVerify_v1: 'CONTINUE_AUTHORISED_WORK', ft_opsDeployMonitor_v1: 'NEW_PAID_WORK', ft_opsDeployEnable_v1: 'NEW_PAID_WORK', ft_opsDeployDisable_v1: 'FREE_FLOOR', ft_opsDeployCancel_v1: 'FREE_FLOOR',
  // R77 OPS-DEPLOY snapshot import (table is OPS_DEPLOY_IMPORT_LAPSE_CLASS in resolvers/enterprise/modules/opsDeployImport.ts, pinned equal by a test)
  ft_opsDeployPostCheck_v1: 'EVIDENCE_ACCESS', ft_opsDeployImport_v1: 'NEW_PAID_WORK', ft_opsDeployImports_v1: 'EVIDENCE_ACCESS', ft_opsDeployImportRevoke_v1: 'FREE_FLOOR',
  // remediation
  ft_remDiscover_v1: 'NEW_PAID_WORK',
  ft_remRefresh_v1: 'NEW_PAID_WORK',
  ft_remConfirmLink_v1: 'CONTINUE_AUTHORISED_WORK',
  ft_remRejectLink_v1: 'CONTINUE_AUTHORISED_WORK',
  // privacy
  ft_privacyEraseList_v1: 'EVIDENCE_DELETION',
  ft_privacyErasePreview_v1: 'EVIDENCE_DELETION',
  ft_privacyEraseConfirm_v1: 'EVIDENCE_DELETION',
  ft_privacyEraseContinue_v1: 'EVIDENCE_DELETION',
  ft_privacyEraseStatus_v1: 'EVIDENCE_DELETION',
  ft_privacyFreeText_v1: 'EVIDENCE_DELETION',   // R76 PRIV4: privacy is independent of the licence
  // G20 delegated auditor access (R76G, reviewed key by key; docs/enterprise/G20_DELEGATED_AUDITOR_ACCESS.md section 5). After a lapse: existing evidence access, verification, export, revocation and scope REDUCTION stay available;
  // NEW grants (and, by construction, scope expansion and grant extension, which are only possible as a new grant) need a valid entitlement. The auditor guard performs no licence read at all.
  ft_auditorGrant_v1: 'NEW_PAID_WORK',        // creates new delegated access: entitlement required (registry feature AUDIT_HISTORY)
  ft_auditorRevoke_v1: 'FREE_FLOOR',          // reduces access
  ft_auditorScopeReduce_v1: 'FREE_FLOOR',     // narrows access only (atomic revoke + narrower grant, same expiry): never a paid action
  ft_auditorGrantList_v1: 'EVIDENCE_ACCESS',  // lists stored grants
  ft_auditorMyAccess_v1: 'EVIDENCE_ACCESS',
  ft_auditorSnapshots_v1: 'EVIDENCE_ACCESS', ft_auditorPacks_v1: 'EVIDENCE_ACCESS', ft_auditorAudit_v1: 'EVIDENCE_ACCESS', ft_auditorDecisions_v1: 'EVIDENCE_ACCESS', ft_auditorRemediation_v1: 'EVIDENCE_ACCESS',
  ft_auditorExportOpen_v1: 'FREE_FLOOR',      // export of stored evidence: any licence state including never licensed (EVIDENCE_EXPORT would refuse LICENSE_UNDEFINED)
  ft_auditorExportPage_v1: 'FREE_FLOOR',
  ft_identityConsentGet_v1: 'FREE_FLOOR',   // R76 IDENT: the customer's privacy setting is readable and withdrawable in EVERY licence state
  ft_identityConsentSet_v1: 'FREE_FLOOR',
  ft_manageSigningKey_v1: 'FREE_FLOOR',   // R77 B17: revoking or rotating a compromised staging key must work in every licence state
  ft_getSigningKeys_v1: 'FREE_FLOOR',   // R76H: the fingerprint of the key that signs delivered evidence is readable in every licence state (public data only, read only)
  ft_reportSettings_v1: 'FREE_FLOOR',   // R77 P08/P12: choosing what an export of existing evidence states is the same free-floor authority as exporting it
  ft_evidenceRetention_v1: 'FREE_FLOOR',   // R77: viewing and REDUCING the raw-evidence retention is a privacy-preserving act in every licence state; an increase is refused inside the handler without an entitlement
  ft_auditRetention_v1: 'FREE_FLOOR',   // R76 AUDIT3: viewing and REDUCING the audit retention is a privacy-preserving act in every licence state; an increase is refused inside the handler without an entitlement
  // LMR-03 alerting: the in-product inbox of EXISTING alerts and the clear (privacy) are free floor; storing an external destination is new premium work
  ft_alertInbox_v1: 'EVIDENCE_ACCESS', ft_alertConfig_v1: 'NEW_PAID_WORK', ft_alertConfigClear_v1: 'EVIDENCE_DELETION',
  // verification-policy
  ft_getVerificationPolicy_v1: 'EVIDENCE_ACCESS',
  ft_setVerificationPolicy_v1: 'NEW_PAID_WORK',
  // policy-upgrade
  ft_getPolicyUpgradeNotice_v1: 'EVIDENCE_ACCESS',
  ft_getPolicyUpgradePreview_v1: 'EVIDENCE_ACCESS',
  ft_acceptPolicyUpgrade_v1: 'NEW_PAID_WORK',
  ft_declinePolicyUpgrade_v1: 'NEW_PAID_WORK',
});

/** The class of a NAMED feature when it is decided inside a handler (the export handler asks `authorizeFeature('EXPORT_PACK_V5')` itself); a feature without a row is NEW_PAID_WORK. */
export const FEATURE_LAPSE_CLASS: Readonly<Partial<Record<FeatureId, LicenceWorkClass>>> = Object.freeze({
  EXPORT_PACK_V5: 'EVIDENCE_EXPORT', COMPARISON_DRIFT: 'EVIDENCE_ACCESS', AUDIT_HISTORY: 'EVIDENCE_ACCESS',
  REMEDIATION_TRACKING: 'CONTINUE_AUTHORISED_WORK', REMEDIATION_DISCOVERY: 'NEW_PAID_WORK', RETENTION_CONFIGURATION: 'NEW_PAID_WORK',
  REVIEW_WORKFLOW: 'CONTINUE_AUTHORISED_WORK', APPROVAL_WORKFLOW: 'CONTINUE_AUTHORISED_WORK', EXCEPTION_WORKFLOW: 'NEW_PAID_WORK', COLLECT_SCHEDULED: 'NEW_PAID_WORK',
});

export const lapseClassOfKey = (key: string): LicenceWorkClass => (Object.prototype.hasOwnProperty.call(KEY_LAPSE_CLASS, key) ? KEY_LAPSE_CLASS[key] : 'NEW_PAID_WORK');
const isWorkClass = (c: unknown): c is LicenceWorkClass => (LICENCE_WORK_CLASSES as readonly string[]).includes(c as string);
export const isKnownWorkClass = isWorkClass;

/** Bounded, non-leaky reason code shown to an ADMINISTRATOR who was refused for the licence (never to a non-administrator: the central decision reads the licence only after the administrator check). */
export type LicenceDenialCode = 'LICENCE_STALE' | 'LICENCE_MISSING' | 'LICENCE_UNAVAILABLE' | 'LICENCE_EXPIRED' | 'LICENCE_INACTIVE' | 'LICENCE_MALFORMED' | 'LICENCE_UNKNOWN' | 'LICENSE_REQUIRED';
export function licenceDenialCode(a: Pick<EntitlementAssessment, 'reason'>): LicenceDenialCode {
  switch (a.reason) {
    case 'LICENCE_STALE': return 'LICENCE_STALE';
    case 'LICENCE_MISSING': return 'LICENCE_MISSING';
    case 'LICENCE_UNAVAILABLE': return 'LICENCE_UNAVAILABLE';
    case 'EXPIRED': return 'LICENCE_EXPIRED';
    case 'INACTIVE': return 'LICENCE_INACTIVE';
    case 'MALFORMED_LICENSE': return 'LICENCE_MALFORMED';
    case 'ACTIVE_FLAG_MISSING': return 'LICENCE_UNKNOWN';
    default: return 'LICENSE_REQUIRED';
  }
}

/**
 * Customer-visible text and recovery code per licence denial (a refusal is NEVER an empty successful result: the envelope is ok:false with these fields). The gadget renders `licenceCode` distinctly
 * (contract only, the gadget files belong to another agent): RETRY = nothing is wrong with the subscription as far as we can tell; CHECK_SUBSCRIPTION = an administrator acts in Jira Settings > Apps.
 */
export type LicenceRecovery = 'RETRY' | 'CHECK_SUBSCRIPTION';
export const LICENCE_DENIAL_TEXT: Readonly<Record<LicenceDenialCode, { reason: string; nextStep: string; recovery: LicenceRecovery }>> = Object.freeze({
  LICENCE_STALE: { reason: 'The licence status could not be refreshed, so new premium work is paused. Stored evidence, collection, export and deletion remain available.', nextStep: 'Try again in a few minutes. If it continues, ask a Jira administrator to check the app subscription (Settings > Apps > Manage apps) or contact support.', recovery: 'RETRY' },
  LICENCE_MISSING: { reason: 'No licence status was supplied for this installation, so new premium work is paused. Stored evidence, collection, export and deletion remain available.', nextStep: 'Try again in a few minutes. If it continues, ask a Jira administrator to check the app subscription (Settings > Apps > Manage apps) or contact support.', recovery: 'RETRY' },
  LICENCE_UNAVAILABLE: { reason: 'The licence status could not be obtained from Atlassian, so new premium work is paused. Stored evidence, collection, export and deletion remain available.', nextStep: 'Try again in a few minutes; the status is refreshed automatically. If it continues, contact support with the time of the attempt.', recovery: 'RETRY' },
  LICENCE_UNKNOWN: { reason: 'The licence status could not be determined, so new premium work is paused. Stored evidence, collection, export and deletion remain available.', nextStep: 'Try again in a few minutes. If it continues, ask a Jira administrator to check the app subscription or contact support.', recovery: 'RETRY' },
  LICENCE_MALFORMED: { reason: 'The licence status was not understood, so new premium work is paused. Stored evidence, collection, export and deletion remain available.', nextStep: 'Try again in a few minutes. If it continues, contact support with the time of the attempt.', recovery: 'RETRY' },
  LICENCE_EXPIRED: { reason: 'The FirstTry subscription has expired, so new premium work is paused. Stored evidence, collection, export and deletion remain available.', nextStep: 'A Jira administrator can renew the subscription in Jira Settings > Apps > Manage apps.', recovery: 'CHECK_SUBSCRIPTION' },
  LICENCE_INACTIVE: { reason: 'The FirstTry subscription is not active, so new premium work is paused. Stored evidence, collection, export and deletion remain available.', nextStep: 'A Jira administrator can reactivate the subscription in Jira Settings > Apps > Manage apps.', recovery: 'CHECK_SUBSCRIPTION' },
  LICENSE_REQUIRED: { reason: 'This feature needs an active FirstTry subscription. Stored evidence, collection, export and deletion remain available.', nextStep: 'An administrator can check the app subscription in Jira Settings > Apps > Manage apps.', recovery: 'CHECK_SUBSCRIPTION' },
});

/**
 * R77-L3: the typed refusal fields (bounded `licenceCode`, customer text, recovery) for an in-handler licence refusal, exactly as the central decision emits them. A missing or unrecognised code yields LICENSE_REQUIRED
 * (the generic bounded code: a refusal is never untyped and never carries a free-text reason from the licence).
 */
export function licenceRefusalFields(code: unknown): { licenceCode: LicenceDenialCode; reason: string; nextStep: string; recoveryCode: LicenceRecovery } {
  const c: LicenceDenialCode = typeof code === 'string' && Object.prototype.hasOwnProperty.call(LICENCE_DENIAL_TEXT, code) ? (code as LicenceDenialCode) : 'LICENSE_REQUIRED';
  const t = LICENCE_DENIAL_TEXT[c];
  return { licenceCode: c, reason: t.reason, nextStep: t.nextStep, recoveryCode: t.recovery };
}

/** The nine policy classes of the owner directive, mapped onto the work classes the engine implements (one place, so the vocabulary cannot drift). */
export const POLICY_CLASS_OF: Readonly<Record<LicenceWorkClass, string>> = Object.freeze({
  FREE_FLOOR: 'FREE_FLOOR', EVIDENCE_ACCESS: 'FREE_FLOOR', NEW_PAID_WORK: 'NEW_PREMIUM_WORK', CONTINUE_AUTHORISED_WORK: 'AUTHORISED_CONTINUATION',
  INTEGRITY_CRITICAL: 'ESSENTIAL_MAINTENANCE/RECOVERY', EVIDENCE_EXPORT: 'EXPORT', EVIDENCE_VERIFICATION: 'VERIFICATION', EVIDENCE_DELETION: 'PRIVACY/DELETION',
});

/** Every scheduled step of the pump (src/infra/enterprise/pumpMaintenance.ts PUMP_STEP_TIERS): the test pins this table to that one and to the manifest. */
export const PUMP_STEP_LAPSE_CLASS: Readonly<Record<string, LicenceWorkClass>> = Object.freeze({
  'R.sweepRetention': 'INTEGRITY_CRITICAL', 'A.reconcileDrafts': 'INTEGRITY_CRITICAL', 'D.expireDueExceptions': 'INTEGRITY_CRITICAL', 'H.reconcileRemediationHistory': 'INTEGRITY_CRITICAL',
  'P.privacyMaintenance': 'EVIDENCE_DELETION', 'P.backfillPriorityIndex': 'INTEGRITY_CRITICAL',
  'D.reevaluateAfterCollection': 'NEW_PAID_WORK', 'V.recordObservedVerification': 'NEW_PAID_WORK', 'E.evaluateExceptions': 'NEW_PAID_WORK', 'B.generateBriefings': 'NEW_PAID_WORK', 'C.advanceDueRecurrences': 'NEW_PAID_WORK', 'N.deliverAlerts': 'NEW_PAID_WORK', 'K.scheduledBackup': 'NEW_PAID_WORK',
});
/**
 * Every manifest function / trigger / consumer and what the licence does to it. The pump ADMITS new collection only when entitled and FRESH (`scheduledRunGate`); the queue consumer is
 * AUTHORISED_CONTINUATION of a job the pump admitted (it stops on an explicit lapse and carries on when the licence is merely stale or not carried; bounded by the job deadline, after which the pump EXPIRES it);
 * the resolver function enforces KEY_LAPSE_CLASS per key.
 */
export const SURFACE_LAPSE_CLASS: Readonly<Record<string, LicenceWorkClass>> = Object.freeze({
  'ft-collection-pump-fn': 'NEW_PAID_WORK', 'ft-collect-consumer-fn': 'CONTINUE_AUTHORISED_WORK',
  'get-status-snapshot-fn': 'FREE_FLOOR',   // the gadget / admin-page resolver function: the per-key table KEY_LAPSE_CLASS applies inside it
});
