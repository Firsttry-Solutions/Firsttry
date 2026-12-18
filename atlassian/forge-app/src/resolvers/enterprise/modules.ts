import { policyEnforceModule } from './modules/policyEnforce';
import { opsLicenceModule } from './modules/opsLicence';
import { opsBackupModule } from './modules/opsBackup';
/**
 * The enterprise resolver modules registered by src/gadget-resolver.ts (R67 integration): storage/publication/deletion, collection, campaigns, decisions, reporting.
 * The lane modules declare class and capability; THIS file declares, per key, the two facts only the integration can decide centrally:
 *   attribution  NONE (reads and the free floor: never blocked by identity gating, no actor stored) or PERSON_ATTRIBUTED_WRITE (decisions, approvals, exceptions,
 *                remediation, verification, campaign mutations: refused with IDENTITY_PERSISTENCE_NOT_APPROVED unless an actor may be persisted);
 *   feature      the PAID variant of a free capability (pack format 5 export, drift/comparison), which can only raise the tier;
 *   separation   the APPROVE hook (Lane 3B's approvalSeparationCheck bound to the registry deps).
 * `enterpriseGaps(ENTERPRISE_MODULES)` must be empty (a test): no key without a declared attribution, no APPROVE key without a separation hook.
 */
import type { EnterpriseKeyClassification, EnterpriseResolverModule, SeparationHook } from './registry';
import type { FeatureId } from '../../domain/enterprise/capabilityTiers';
import { storageModule } from './modules/storage';
import { collectionModule } from './modules/collection';
import { createCampaignsModule } from './modules/campaigns';
import { decisionsModule, approvalSeparationCheck, type DecisionsDeps } from './modules/decisions';
import { reportingModule } from './modules/reporting';
import { reportSettingsModule } from './modules/reportSettings';
import { policyModule } from './modules/policy';
import { inventoryModule } from './modules/inventory';
import { changesSinceReviewModule } from './modules/changesSinceReview';
import { attestationModule } from './modules/attestation';
import { accessIntelligenceModule } from './modules/accessIntelligence';
import { accessDeepeningModule } from './modules/accessDeepening';
import { licenceReviewModule } from './modules/licenceReview';
import { migrationModule } from './modules/migration';
import { extendedDatasetsModule } from './modules/extendedDatasets';
import { configSnapshotsModule } from './modules/configSnapshots';
import { writeRestoreFieldModule } from './modules/writeRestoreField';
import { writeCreateTaskModule } from './modules/writeCreateTask';
import { opsJourneyModule } from './modules/opsJourney';
import { opsRestoreModule } from './modules/opsRestore';
import { opsDeployModule } from './modules/opsDeploy';
import { opsDeployImportModule } from './modules/opsDeployImport';
import { opsAccessModule } from './modules/opsAccess';
import { opsBulkModule } from './modules/opsBulk';
import { opsInboxModule } from './modules/opsInbox';
import { remediationModule } from './modules/remediation';
import { privacyModule } from './modules/privacy';
import { verificationPolicyModule } from './modules/verificationPolicy';
import { policyUpgradeModule } from './modules/policyUpgrade';
import { governanceViewsModule } from './modules/governanceViews';
import { auditorAccessModule } from './modules/auditorAccess';
import { roleAdminModule } from './modules/roleAdmin';
import { auditRetentionModule } from './modules/auditRetention';
import { evidenceRetentionModule } from './modules/evidenceRetention';
import { signingKeysModule } from './modules/signingKeys';
import { alertingModule } from './modules/alerting';
import { opsRecertModule } from './modules/opsRecert';
import { opsRecertSourceModule } from './modules/opsRecertSource';

const PERSON_ATTRIBUTED_KEYS: ReadonlySet<string> = new Set([
  'ft_assignRole_v1', 'ft_revokeRole_v1', 'ft_recordDecision_v1', 'ft_recordApproval_v1', 'ft_createException_v1', 'ft_renewException_v1', 'ft_revokeException_v1', 'ft_saveRemediation_v1', 'ft_submitVerification_v1', 'ft_remConfirmLink_v1', 'ft_setVerificationPolicy_v1', 'ft_remRejectLink_v1',
  'ft_campCreateTemplate_v1', 'ft_campCreateCampaign_v1', 'ft_campMaterialize_v1', 'ft_campTransition_v1', 'ft_campAssign_v1', 'ft_campRevise_v1', 'ft_campAdvanceRecurrence_v1',
  'ft_acceptPolicyUpgrade_v1', 'ft_auditorGrant_v1', 'ft_auditorRevoke_v1', 'ft_auditorScopeReduce_v1',
  // R77 OPS-JOURNEY / OPS-JOURNEY 2: the governed clean-up journey, its bulk form and the recommendation inbox decide and write as an identified person (refused while identity persistence is off)
  'ft_opsJourneyPropose_v1', 'ft_opsJourneyApprove_v1', 'ft_opsJourneyExecute_v1', 'ft_opsJourneyVerify_v1', 'ft_opsJourneyMonitor_v1', 'ft_opsJourneyCancel_v1', 'ft_opsJourneyEnable_v1', 'ft_opsJourneyDisable_v1',
  'ft_sealReview_v1', 'ft_attestSeal_v1',   // attestation: the module declares PERSON_ATTRIBUTED_WRITE but declareWiring overrides the declaration
  'ft_writeRestoreFieldPropose_v1', 'ft_writeRestoreFieldApprove_v1', 'ft_writeRestoreFieldExecute_v1', 'ft_writeRestoreFieldEnable_v1', 'ft_writeRestoreFieldDisable_v1', 'ft_writeRestoreFieldCancel_v1',
  // R77 WC-C1 create-task: every governed step is a person-attributed write (Get is a read and stays NONE)
  'ft_writeCreateTaskPropose_v1', 'ft_writeCreateTaskApprove_v1', 'ft_writeCreateTaskExecute_v1', 'ft_writeCreateTaskReconcile_v1', 'ft_writeCreateTaskCancel_v1', 'ft_writeCreateTaskEnable_v1', 'ft_writeCreateTaskDisable_v1', 'ft_writeCreateTaskLink_v1',
  'ft_opsBulkPropose_v1', 'ft_opsBulkApprove_v1', 'ft_opsBulkExecute_v1', 'ft_opsBulkVerify_v1', 'ft_opsInboxApprove_v1', 'ft_opsInboxReject_v1', 'ft_opsInboxCancel_v1', 'ft_recertDecide_v1', 'ft_recertApproveRisk_v1',
  // R77 OPS-RESTORE / OPS-ACCESS / OPS-RECERT / OPS-BACKUP / OPS-LICENCE: every write step is a person-attributed write (identity gating; collect/get/coverage/differences/report/export are reads and stay NONE)
  'ft_opsRestorePropose_v1', 'ft_opsRestoreApprove_v1', 'ft_opsRestoreExecute_v1', 'ft_opsRestoreVerify_v1', 'ft_opsRestoreMonitor_v1', 'ft_opsRestoreCancel_v1', 'ft_opsRestoreEnable_v1', 'ft_opsRestoreDisable_v1', 'ft_opsAccessPropose_v1', 'ft_opsAccessApprove_v1', 'ft_opsAccessExecute_v1', 'ft_opsAccessVerify_v1', 'ft_opsAccessMonitor_v1', 'ft_opsAccessCancel_v1', 'ft_opsAccessEnable_v1', 'ft_opsAccessDisable_v1', 'ft_opsRecertPropose_v1', 'ft_opsRecertApprove_v1', 'ft_opsRecertExecute_v1', 'ft_opsRecertVerify_v1', 'ft_opsRecertMonitor_v1', 'ft_opsRecertCancel_v1', 'ft_opsRecertEnable_v1', 'ft_opsRecertDisable_v1',
  // R77 OPS-DEPLOY: every governed step is a person-attributed write; snapshot import and its revoke store no actor (default-deny admin config; revoke is free floor) and stay NONE
  'ft_opsDeployPropose_v1', 'ft_opsDeployApprove_v1', 'ft_opsDeployExecute_v1', 'ft_opsDeployVerify_v1', 'ft_opsDeployMonitor_v1', 'ft_opsDeployCancel_v1', 'ft_opsDeployEnable_v1', 'ft_opsDeployDisable_v1',
  // R77 item 14 POLICY ENFORCEMENT: define / exception request / exception approve / propose-from-violation are writes by a named administrator (Get is a read)
  'ft_policyEnforceDefine_v1', 'ft_policyEnforceExceptionRequest_v1', 'ft_policyEnforceExceptionApprove_v1', 'ft_policyEnforcePropose_v1',
  'ft_opsBackupRecommend_v1', 'ft_opsBackupRun_v1', 'ft_opsBackupSchedule_v1', 'ft_opsBackupScheduleOff_v1', 'ft_opsLicenceQueue_v1', 'ft_opsLicenceDecide_v1',
]);
/** Paid variants of free capabilities. The class becomes ADMIN_LICENSED (the registry refuses a PAID tier under the free class). */
const FEATURE_OF_KEY: Readonly<Record<string, FeatureId>> = Object.freeze({
  ft_auditorGrant_v1: 'AUDIT_HISTORY',   // R76G: a NEW delegated-access grant is premium (valid entitlement required); revoke and scope REDUCTION are never mapped here (free floor)
  ft_listGovernanceRisks_v1: 'COMPARISON_DRIFT',   // R76 final closure: ft_exportOpen_v1 / ft_exportPage_v1 (format 5 export of EXISTING evidence) are FREE FLOOR, so they are deliberately NOT mapped here and stay class ADMIN with no paid feature
});
const plainPayload = (request: unknown): unknown => (request !== null && typeof request === 'object' ? (request as { payload?: unknown }).payload : undefined);
const SEPARATION: Readonly<Record<string, SeparationHook>> = Object.freeze({
  ft_recordApproval_v1: ({ request, actor, deps }) => approvalSeparationCheck(deps as DecisionsDeps, plainPayload(request), actor, undefined, request),
});

/** Returns the module with attribution, feature and separation declared for its keys (a new object; the lane's own module is not mutated). */
export function declareWiring(m: EnterpriseResolverModule): EnterpriseResolverModule {
  const classification: Record<string, EnterpriseKeyClassification> = {};
  for (const k of Object.keys(m.classification)) {
    const c = m.classification[k]; const feature = FEATURE_OF_KEY[k];
    classification[k] = { ...c, ...(feature ? { feature, class: 'ADMIN_LICENSED' as const } : {}), attribution: PERSON_ATTRIBUTED_KEYS.has(k) ? 'PERSON_ATTRIBUTED_WRITE' : 'NONE' };
  }
  const separation: Record<string, SeparationHook> = { ...(m.separation ?? {}) };
  for (const k of Object.keys(m.resolvers)) if (SEPARATION[k]) separation[k] = SEPARATION[k];
  return Object.freeze({ ...m, classification: Object.freeze(classification), separation: Object.freeze(separation) });
}

export const ENTERPRISE_MODULES: readonly EnterpriseResolverModule[] = Object.freeze([storageModule, collectionModule, createCampaignsModule({ identityPersistence: true }), decisionsModule, reportingModule, policyModule, inventoryModule, extendedDatasetsModule, configSnapshotsModule, writeRestoreFieldModule, writeCreateTaskModule, migrationModule, changesSinceReviewModule, accessIntelligenceModule, licenceReviewModule, remediationModule, privacyModule, verificationPolicyModule, policyUpgradeModule, governanceViewsModule, auditorAccessModule, roleAdminModule, auditRetentionModule, evidenceRetentionModule, signingKeysModule, attestationModule, alertingModule, opsJourneyModule, opsBulkModule, opsInboxModule, opsRestoreModule, opsAccessModule, opsRecertModule, accessDeepeningModule, opsBackupModule, opsLicenceModule, opsRecertSourceModule, policyEnforceModule, opsDeployModule, opsDeployImportModule, reportSettingsModule].map(declareWiring));
