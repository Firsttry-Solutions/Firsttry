/**
 * SHARED capability classification (R66 integration owner; moved verbatim from the Lane 5 licensing adapter, which re-exports it). The explicit FREE / PAID table that
 * the central authorisation (`assurance/authorize.ts`) and the licensed-capability wrapper (`resolvers/enterprise/licensedAdminOnly.ts`) consume. Every shared
 * capability has exactly one base tier; a capability added to sharedContracts without a decision here fails type checking AND the load-time guard below.
 * PAID means "needs an active or trial entitlement"; FREE is the never-paywalled floor (r63 3.4), also after a lapse.
 */
import { CAPABILITIES, type Capability } from './sharedContracts';

export type Tier = 'FREE' | 'PAID';

/**
 * Base tier of each shared capability. `COLLECT`, `EXPORT_EVIDENCE` and `VIEW_EVIDENCE` are the free floor; a PAID variant of a free capability (format-5
 * export, scheduled collection) is expressed through FEATURE_POLICY and can only RAISE the tier at authorisation time, never lower it.
 * `CONFIGURE` is the enterprise configuration capability (retention, cadence, policies); existing free `getMonitoringConfig` / `saveMonitoringConfig`
 * keep their `adminOnly` (free) wrapper and are not mapped to it.
 */
export const CAPABILITY_TIER: Readonly<Record<Capability, Tier>> = Object.freeze({
  VIEW_PUBLIC_STATUS: 'FREE', VIEW_EVIDENCE: 'FREE', COLLECT: 'FREE', EXPORT_EVIDENCE: 'FREE', DELETE_EVIDENCE: 'FREE',
  CONFIGURE: 'PAID', VIEW_CAMPAIGNS: 'PAID', MANAGE_CAMPAIGNS: 'PAID', REVIEW: 'PAID', APPROVE: 'PAID', MANAGE_EXCEPTIONS: 'PAID', MANAGE_REMEDIATION: 'PAID', VIEW_AUDIT_HISTORY: 'PAID',
});

export const FEATURE_IDS = [
  'COLLECT_MANUAL', 'COVERAGE_VIEW', 'RECHECK_LIFECYCLE', 'EXPORT_PACK_V4', 'DELETE_STORED_EVIDENCE', 'READ_STORED_EVIDENCE', 'EXPORT_STORED_EVIDENCE', 'OFFLINE_VERIFICATION',
  'EXPORT_PACK_V5', 'COLLECT_SCHEDULED', 'COMPARISON_DRIFT', 'REVIEW_WORKFLOW', 'APPROVAL_WORKFLOW', 'EXCEPTION_WORKFLOW', 'REMEDIATION_TRACKING', 'AUDIT_HISTORY', 'RETENTION_CONFIGURATION', 'REMEDIATION_DISCOVERY',
] as const;
export type FeatureId = typeof FEATURE_IDS[number];
export interface FeaturePolicy { readonly capability: Capability | null; readonly tier: Tier; readonly description: string }

const f = (capability: Capability | null, tier: Tier, description: string): FeaturePolicy => Object.freeze({ capability, tier, description });
export const FEATURE_POLICY: Readonly<Record<FeatureId, FeaturePolicy>> = Object.freeze({
  COLLECT_MANUAL: f('COLLECT', 'FREE', 'Administrator-initiated collection (free floor)'),
  COVERAGE_VIEW: f('VIEW_EVIDENCE', 'FREE', 'Coverage state per dataset (free floor)'),
  RECHECK_LIFECYCLE: f('COLLECT', 'FREE', 'Finding recheck lifecycle, RESOLVED_VERIFIED etc. (free floor)'),
  EXPORT_PACK_V4: f('EXPORT_EVIDENCE', 'FREE', 'Evidence pack format 4 (free floor)'),
  DELETE_STORED_EVIDENCE: f('DELETE_EVIDENCE', 'FREE', 'Deletion of all stored evidence: DPA obligation, never paywalled'),
  READ_STORED_EVIDENCE: f('VIEW_EVIDENCE', 'FREE', 'Reading evidence already stored, including paid-class records after a lapse'),
  EXPORT_STORED_EVIDENCE: f('EXPORT_EVIDENCE', 'FREE', 'Exporting evidence already stored, including paid-class records after a lapse'),
  OFFLINE_VERIFICATION: f(null, 'FREE', 'Offline verification: a standalone file, no server call, no capability'),
  EXPORT_PACK_V5: f('EXPORT_EVIDENCE', 'FREE', 'Enterprise evidence pack format 5: export of EXISTING stored evidence is free floor in every licence state (R76 final closure); it never starts collection, analysis or governance work'),
  COLLECT_SCHEDULED: f('COLLECT', 'PAID', 'Scheduled / continuous collection (no user context; gated on entitlement only)'),
  COMPARISON_DRIFT: f('VIEW_EVIDENCE', 'PAID', 'Comparison and drift detection across snapshots'),
  REVIEW_WORKFLOW: f('REVIEW', 'PAID', 'Access review campaigns and review decisions'),
  APPROVAL_WORKFLOW: f('APPROVE', 'PAID', 'Approval and sign-off by a different actor'),
  EXCEPTION_WORKFLOW: f('MANAGE_EXCEPTIONS', 'PAID', 'Accepted-risk exceptions with expiry'),
  REMEDIATION_TRACKING: f('MANAGE_REMEDIATION', 'PAID', 'Remediation plans and verification records'),
  AUDIT_HISTORY: f('VIEW_AUDIT_HISTORY', 'PAID', 'Audit-period history of governed records'),
  RETENTION_CONFIGURATION: f('CONFIGURE', 'PAID', 'Audit-period retention and cadence configuration (bounded values)'),
  REMEDIATION_DISCOVERY: f('VIEW_CAMPAIGNS', 'PAID', 'Read-only discovery and reuse of existing corrective Jira tasks for a finding (viewer-authority reads; confirmation and rejection use REMEDIATION_TRACKING)'),
});

/** The never-paywalled floor (r63 3.4). Derived from the table so the two cannot drift. */
export const FREE_FLOOR_FEATURES: readonly FeatureId[] = Object.freeze(FEATURE_IDS.filter((id) => FEATURE_POLICY[id].tier === 'FREE'));
export const isFreeFloorFeature = (id: FeatureId): boolean => FEATURE_POLICY[id]?.tier === 'FREE';

// Every shared capability must have a base tier: a capability added to sharedContracts without a decision here fails type checking and this guard.
for (const c of CAPABILITIES) {
  if (CAPABILITY_TIER[c] !== 'FREE' && CAPABILITY_TIER[c] !== 'PAID') throw new Error('CAPABILITY_TIER_MISSING');
}
