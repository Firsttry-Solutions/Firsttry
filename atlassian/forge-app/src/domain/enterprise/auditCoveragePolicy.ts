/**
 * Audit coverage policy (R76 AUDIT3, contract C1.4 / C6.7): EVERY mutating or privileged operation is classified exactly once. DATA, no I/O. The machine check is
 * tests/domain/enterprise/auditCoveragePolicyR76.test.ts (registry keys + legacy resolvers + system steps against this table, this table against the wiring in auditedKeys.ts and the
 * table in docs/enterprise/AUDIT_COVERAGE_POLICY_R76.md). A new resolver key fails that test until it is classified here.
 *
 *   MANDATORY    durable audit required: intent-first outbox (fail closed before the mutation; an interrupted or failed append is COMPLETED_AUDIT_PENDING, never success).
 *   BEST_EFFORT  appended after the operation; a failed append is counted and never changes the outcome (operational / presentation / delegated read activity).
 *   NOT_AUDITED  not persisted, with a stated basis. Routine reads are NOT persisted (that would flood the bounded trail); reads OF the audit trail never emit events (no recursion, C1.5).
 */
import { AUDIT_ONLY_WHEN, BEST_EFFORT_AUDIT_KEYS, MANDATORY_AUDIT_KEYS } from './auditedKeys';

export type AuditPolicyClass = 'MANDATORY' | 'BEST_EFFORT' | 'NOT_AUDITED';
export type AuditMechanism = 'INTENT_FIRST_OUTBOX' | 'BEST_EFFORT_APPEND' | 'SYSTEM_APPEND_WITH_OUTBOX' | 'DELETION_RECEIPT' | 'NONE';
export interface AuditPolicyRow { readonly key: string; readonly surface: 'REGISTRY' | 'LEGACY' | 'SYSTEM'; readonly cls: AuditPolicyClass; readonly mechanism: AuditMechanism; readonly kind: string | null; readonly basis: string }

const NOT_AUDITED_BASIS: Readonly<Record<string, string>> = Object.freeze({
  ft_alertInbox_v1: 'INBOX_BOOKKEEPING: list/status reads and an acknowledgement flag on a derived alert; no evidence leaves and no governance decision changes (the destination changes are MANDATORY-audited via ft_alertConfig_v1 / ft_alertConfigClear_v1)',
  ft_storageReconcileDrafts_v1: 'HOUSEKEEPING_OF_OWN_DRAFTS: finishes or abandons the app\'s own incomplete publication drafts; the publication state record is the trace, no evidence or governance state changes',
  ft_remDiscover_v1: 'READ_THROUGH_CACHE: reads Jira issue status as the viewer and refreshes a derived cache; no governance state', ft_remRefresh_v1: 'READ_THROUGH_CACHE: reads Jira issue status as the viewer and refreshes a derived cache; no governance state',
  ft_privacyEraseContinue_v1: 'STEP_OF_AUDITED_OPERATION: resumes an erasure whose confirmation step (ft_privacyEraseConfirm_v1) is MANDATORY-audited; attribution erasure emits exactly one AUDIT_ATTRIBUTION_ERASED event',
  ft_exportPage_v1: 'PAGE_OF_AUDITED_SESSION: a page of an export whose open (ft_exportOpen_v1) is MANDATORY-audited', ft_auditorExportPage_v1: 'PAGE_OF_AUDITED_SESSION: a page of an export whose open (ft_auditorExportOpen_v1) is MANDATORY-audited; every page is re-authorised',
  ft_auditorAudit_v1: 'READS_AUDIT_TRAIL_NO_RECURSION: reading the audit trail emits no audit event (C1.5)', ft_listGovernanceAudit_v1: 'READS_AUDIT_TRAIL_NO_RECURSION: reading the audit trail emits no audit event (C1.5)',
  ft_auditorMyAccess_v1: 'SELF_INTROSPECTION: the caller reads its own grant; no evidence leaves', ft_auditorGrantList_v1: 'LEDGER_READ: administrator read of the grant ledger (the grants themselves are MANDATORY-audited when changed)',
  ft_resumeCollectionJob_v1: 'STEP_OF_AUDITED_OPERATION: drives the already-admitted administrator collection job one more step (same state machine and checkpoints as ft_startCollectionJob_v1, which is BEST_EFFORT-audited); no new governance state',
  ft_abandonCollectionJob_v1: 'JOB_RECORD_IS_THE_TRACE: ends the administrator\'s own collection job; the job record keeps the terminal state and reason ADMINISTRATOR (state-machine transition audit emitted by the runner); committed evidence is untouched',
  ft_planChange_v1: 'PLANNING_ONLY: computes a change plan; applies nothing',
});
const ROUTINE_READ_KEYS: readonly string[] = Object.freeze(Array.from(new Set<string>([   // R77: a Set, because merged lines list some read keys more than once (each key must have exactly one policy row)
  'ft_alertInbox_v1', 'ft_resumeCollectionJob_v1', 'ft_abandonCollectionJob_v1', 'ft_auditorAudit_v1', 'ft_auditorExportPage_v1', 'ft_auditorGrantList_v1', 'ft_auditorMyAccess_v1',
  'ft_campCompletion_v1', 'ft_campGet_v1', 'ft_campListItems_v1', 'ft_campListTemplates_v1',
  'ft_campList_v1', 'ft_campProgress_v1', 'ft_campVerifyIntegrity_v1', 'ft_compareInventoryDocument_v1',
  'ft_compareAccessConfig_v1', 'ft_diffInventory_v1', 'ft_exportPage_v1', 'ft_getAppDisclosure_v1', 'ft_getBeforeAfter_v1',
  'ft_getAttestationLedger_v1', 'ft_getBriefing_v1', 'ft_getChangesSinceReview_v1', 'ft_getCollectionJobStatus_v1', 'ft_getCollectionPreflight_v1', 'ft_getCollectionStatus_v1', 'ft_getFirstResultChecklist_v1',
  'ft_getControlEvidenceMap_v1', 'ft_getDependencyImpact_v1', 'ft_getDriftMonitor_v1', 'ft_getEffectiveAccessReview_v1', 'ft_getAccessAsOf_v1', 'ft_getEffectiveAccess_v1', 'ft_getUtilisationReview_v1', 'ft_getLicenceReview_v1',
  'ft_getEvaluationPolicy_v1', 'ft_getExceptionRegister_v1', 'ft_getExceptionsView_v1', 'ft_getExtendedCoverage_v1', 'ft_compareExtendedDatasets_v1', 'ft_listConfigSnapshots_v1', 'ft_verifyConfigSnapshot_v1', 'ft_previewConfigSnapshotRestore_v1', 'ft_getChangeAttribution_v1', 'ft_writeRestoreFieldGet_v1', 'ft_writeCreateTaskGet_v1', 'ft_getFirstRunGuide_v1',
  'ft_getAccessCoverage_v1', 'ft_getPersonAccess_v1', 'ft_getIssueSecurityOverview_v1', 'ft_getGroupMembers_v1',
  'ft_getGovernanceDashboard_v1', 'ft_getHealthQueue_v1', 'ft_getHygieneView_v1', 'ft_getInventorySnapshot_v1', 'ft_getMigrationIdRemap_v1', 'ft_getMigrationPlan_v1', 'ft_getMigrationReadiness_v1',
  'ft_getItemStatus_v1', 'ft_getLicenceCandidates_v1', 'ft_getOutcomeEvidenceRow_v1', 'ft_getPolicyUpgradeNotice_v1',
  'ft_getPolicyUpgradePreview_v1', 'ft_getProjectReview_v1', 'ft_getReviewViews_v1', 'ft_getSharingInventory_v1', 'ft_getSigningKeys_v1',
  'ft_getSupportDetails_v1', 'ft_getVerificationPolicy_v1', 'ft_identityConsentGet_v1', 'ft_listGovernanceAudit_v1',
  'ft_listGovernanceCampaigns_v1', 'ft_listGovernanceDecisions_v1', 'ft_listGovernanceExceptions_v1', 'ft_listGovernanceRemediation_v1',
  'ft_listGovernanceRisks_v1', 'ft_listInventorySnapshots_v1', 'ft_listPolicyVersions_v1', 'ft_listRemediation_v1',
  'ft_listRoles_v1', 'ft_planChange_v1', 'ft_privacyEraseContinue_v1', 'ft_privacyEraseList_v1',
  'ft_privacyErasePreview_v1', 'ft_privacyEraseStatus_v1', 'ft_queryHistory_v1', 'ft_remDiscover_v1',
  'ft_remRefresh_v1', 'ft_searchInventory_v1', 'ft_storagePublishStatus_v1', 'ft_storageReconcileDrafts_v1',
  'ft_verifyInventoryDocument_v1',
  // R77 OPS-JOURNEY: identification and viewing read the customer's own configuration and stored records; nothing is persisted by them
  'ft_opsJourneyCollect_v1', 'ft_opsJourneyGet_v1', 'ft_opsInboxList_v1',
  'ft_opsRestoreCollect_v1', 'ft_opsRestoreGet_v1', 'ft_opsAccessCollect_v1', 'ft_opsAccessGet_v1', 'ft_opsRecertCollect_v1', 'ft_opsRecertGet_v1', 'ft_opsBackupCoverage_v1', 'ft_opsBackupPoints_v1', 'ft_opsBackupDifferences_v1', 'ft_opsLicenceReport_v1', 'ft_opsLicenceGet_v1',
  'ft_recertStatus_v1',
  'ft_opsDeployCollect_v1', 'ft_opsDeployGet_v1', 'ft_opsDeployImports_v1', 'ft_opsDeployPostCheck_v1',
  // R77 item 14: viewing the policy, its newest evaluation, violations and exceptions reads stored records; nothing is persisted
  'ft_policyEnforceGet_v1',
])));
/** Legacy resolvers of src/gadget-resolver.ts (outside the enterprise registry). */
const LEGACY_NOT_AUDITED: readonly string[] = Object.freeze([
  'getStatusSnapshot', 'getBuildInfo', 'getBackendBuildIdentity', 'debugSnapshotState',
  'getSnapshotDebug', 'getSnapshotVariant', 'ping', 'ensureFirstSnapshot',
  'probe', 'getDashboardSnapshotV1', 'ft_getDashboardState_v1', 'ft_setUiBuildSha_v1',
  'ft_contractProof_dashEnvelope_v1', 'ft_getInstallMarker_v1', 'ft_getSnapshotAnchor_v1', 'ft_getRuntimeProof_v1',
  'ft_getTrustPanelProof_v1', 'ft_getEnterpriseGovernanceState_v1',
  'ft_getEnterpriseSellabilityPanels_v1', 'ft_smokeIdentity_v1',
]);
const LEGACY_BASIS: Readonly<Record<string, string>> = Object.freeze({
  ensureFirstSnapshot: 'BOOTSTRAP: idempotent first-load creation of the first snapshot; the snapshot ledger and hash chain are the record', ft_setUiBuildSha_v1: 'BUILD_MARKER: writes the UI build identity marker; no governance or evidence state',
});

const mk = (key: string, surface: AuditPolicyRow['surface'], cls: AuditPolicyClass, mechanism: AuditMechanism, kind: string | null, basis: string): AuditPolicyRow => Object.freeze({ key, surface, cls, mechanism, kind, basis });
const LEGACY_KEYS: ReadonlySet<string> = new Set(['refreshNow', 'exportTrustSnapshot']);
const MAND_BASIS = 'Governance state, policy, role, delegation, privacy or privileged export: durable audit required';
const BEST_BASIS = 'Operational, presentation or delegated-read activity: recorded when possible, never blocks';

export const AUDIT_POLICY: readonly AuditPolicyRow[] = Object.freeze([
  ...Object.entries(MANDATORY_AUDIT_KEYS).map(([k, kind]) => mk(k, LEGACY_KEYS.has(k) ? 'LEGACY' : 'REGISTRY', 'MANDATORY', 'INTENT_FIRST_OUTBOX', kind, AUDIT_ONLY_WHEN[k] ? `${MAND_BASIS} (only the mutating mode is audited)` : MAND_BASIS)),
  mk('ft_deleteSnapshots_v1', 'LEGACY', 'MANDATORY', 'DELETION_RECEIPT', null, 'Delete-all of stored evidence. The audit family is part of the deleted dataset: writing an event between the authorised preview and the verification pass would create unauthorised residue, so the durable record is the signed deletion receipt (deletionReceipt.ts), not an audit event'),
  ...Object.entries(BEST_EFFORT_AUDIT_KEYS).map(([k, kind]) => mk(k, LEGACY_KEYS.has(k) ? 'LEGACY' : 'REGISTRY', 'BEST_EFFORT', 'BEST_EFFORT_APPEND', kind, BEST_BASIS)),
  ...ROUTINE_READ_KEYS.map((k) => mk(k, 'REGISTRY', 'NOT_AUDITED', 'NONE', null, NOT_AUDITED_BASIS[k] ?? 'ROUTINE_READ: not persisted (persisting every routine read would flood the bounded trail)')),
  ...LEGACY_NOT_AUDITED.map((k) => mk(k, 'LEGACY', 'NOT_AUDITED', 'NONE', null, LEGACY_BASIS[k] ?? 'ROUTINE_READ_OR_DIAGNOSTIC: not persisted')),
]);

/** Scheduled / pump / consumer operations (src/infra/enterprise/pumpMaintenance.ts step names; the collection pump and consumer). `counter` extracts the number of governance mutations from the step detail. */
export interface SystemAuditRow extends AuditPolicyRow { readonly counter: RegExp | null }
const sys = (key: string, cls: AuditPolicyClass, kind: string | null, counter: RegExp | null, basis: string): SystemAuditRow => Object.freeze({ key, surface: 'SYSTEM', cls, mechanism: cls === 'MANDATORY' ? 'SYSTEM_APPEND_WITH_OUTBOX' as const : 'NONE' as const, kind, basis, counter });
export const SYSTEM_AUDIT_POLICY: readonly SystemAuditRow[] = Object.freeze([
  sys('D.expireDueExceptions', 'MANDATORY', 'EXCEPTION_EXPIRED_SYSTEM', /\bapplied=(\d+)/, 'An exception stops suppressing: a governance state change made by the system'),
  sys('D.reevaluateAfterCollection', 'MANDATORY', 'REEVALUATION_APPLIED_SYSTEM', /\bapplied=(\d+)/, 'System re-evaluation appends governance records (risk status changes)'),
  sys('V.recordObservedVerification', 'MANDATORY', 'VERIFICATION_RECORDED_SYSTEM', /\bMACHINE_VERIFIED=(\d+)/, 'Machine-observed verification records change remediation state'),
  sys('C.advanceDueRecurrences', 'MANDATORY', 'CAMPAIGN_RECURRENCE_CREATED_SYSTEM', /\bcreated=(\d+)/, 'New campaign instances are created by the schedule'),
  sys('R.sweepRetention', 'MANDATORY', 'RETENTION_SWEEP_DELETED_SYSTEM', /\bdeleted=(\d+)/, 'Evidence past the audit period is deleted by the system (privacy / deletion operation)'),
  sys('A.reconcileDrafts', 'NOT_AUDITED', null, null, 'HOUSEKEEPING_OF_OWN_DRAFTS: publication state record is the trace'),
  sys('H.reconcileRemediationHistory', 'NOT_AUDITED', null, null, 'Heals stored history and reconciles/trims the audit trail itself: emits no audit events (C1.5), counters only'),
  sys('P.privacyMaintenance', 'NOT_AUDITED', null, null, 'STEP_OF_AUDITED_OPERATION: resumes an erasure whose request is MANDATORY-audited; attribution erasure emits one AUDIT_ATTRIBUTION_ERASED event'),
  sys('P.backfillPriorityIndex', 'NOT_AUDITED', null, null, 'DERIVED_CACHE: ordering facts derived from existing records'),
  sys('E.evaluateExceptions', 'NOT_AUDITED', null, null, 'DERIVED_ANALYSIS: ledger run reproducible from stored evidence; no decision is made'),
  sys('B.generateBriefings', 'NOT_AUDITED', null, null, 'DERIVED_DOCUMENT: briefing generated from existing records'),
  sys('N.deliverAlerts', 'NOT_AUDITED', null, null, 'DERIVED_NOTIFICATION: harvests alerts from existing briefing/ledger records into the in-product inbox (idempotent) and, only when egress is enabled, delivers minimised payloads; outcome counters are the trace'),
  sys('K.scheduledBackup', 'NOT_AUDITED', null, null, 'STEP_OF_AUDITED_OPERATION: the tick appends its own MANDATORY SCHEDULED_BACKUP_STARTED and SCHEDULED_BACKUP_FINISHED events (SYSTEM_JOB attribution); no unattended work runs without the start event'),
  sys('S.pumpStatus', 'NOT_AUDITED', null, null, 'VISIBILITY_RECORD: the status record is itself the trace of the pump'),
  sys('collection-pump', 'NOT_AUDITED', null, null, 'ROUTINE_COLLECTION: each run leaves its SCHEDULE_RUN record and hash-chain entry (the authoritative per-run record)'),
  sys('collection-consumer', 'NOT_AUDITED', null, null, 'ROUTINE_COLLECTION: continuation of an authorised collection; the job and run records are the trace'),
]);

export const policyOf = (key: string): AuditPolicyRow | null => AUDIT_POLICY.find((r) => r.key === key) ?? null;

/**
 * C6.7: the ONE predicate that decides whether a mutation outcome may be treated as COMPLETE for assurance, receipts, status or ledgers. A response carrying COMPLETED_AUDIT_PENDING (or assuranceComplete false /
 * auditPending true anywhere in its data) is NEVER assurance success, even though the mutation was applied.
 */
export function isAssuranceSuccess(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const r = result as { ok?: unknown; code?: unknown; assuranceComplete?: unknown; completed?: unknown; data?: unknown };
  if (r.ok !== true) return false;
  if (r.code === 'COMPLETED_AUDIT_PENDING' || r.assuranceComplete === false) return false;
  const d = r.data as { assuranceComplete?: unknown; auditPending?: unknown } | null | undefined;
  if (d && typeof d === 'object' && (d.assuranceComplete === false || d.auditPending === true)) return false;
  return true;
}
