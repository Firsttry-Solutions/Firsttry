/**
 * Honest BACKUP COVERAGE (R77 OPS-BACKUP). PURE and platform-neutral: what the product can actually put back, per dataset, and what it cannot. Three classes, never blended:
 *   RESTORABLE    a governed restore capability exists for the objects of this dataset AND (effective view) the newest snapshot is COMPLETE for it, SIGNED by a trusted key and the trust source is configured.
 *   COMPARE_ONLY  the dataset is collected and compared (drift, evidence) but no restore capability exists, or a precondition of RESTORABLE is missing. Comparison is not recovery.
 *   NOT_COVERED   the product does not read this data at all.
 * A portable inventory export is evidence in a portable format. It is COMPARE_ONLY by construction and is never presented as a restorable backup. FirstTry is not a backup product.
 */
import { RESTORE_DATASET_OF } from './configRestore';
import { COLLECTABLE_DATASETS } from './snapshotCollector';

export type CoverageClass = 'RESTORABLE' | 'COMPARE_ONLY' | 'NOT_COVERED';
export interface CoverageRow { readonly id: string; readonly label: string; readonly capability: CoverageClass; readonly restorableWhat: string | null; readonly reasons: readonly string[] }
export interface EffectiveRow extends CoverageRow { readonly effective: CoverageClass; readonly effectiveReasons: readonly string[]; readonly snapshotCoverage: string | null }
export interface LatestSnapshotFacts { readonly snapshotId: string; readonly collectedAtUtc: string; readonly provenance: 'SIGNED' | 'UNSIGNED_COMPARISON_ONLY'; readonly coverage: Readonly<Record<string, string>> }

const RESTORABLE_ROWS: Readonly<Record<string, Omit<CoverageRow, 'id' | 'capability'>>> = Object.freeze({
  fields: { label: 'Custom fields', restorableWhat: 'A custom field that is still in the platform trash can be restored from it.', reasons: ['Permanently deleted fields cannot be restored.', 'Values stored on issues are never read, so they are never restored.', 'System fields are out of scope.'] },
  permissionSchemes: { label: 'Permission grants', restorableWhat: 'A grant held by a group, a project role or an application role can be re-created in its permission scheme.', reasons: ['Grants held by a person are counted and dropped, never stored or restored.', 'A grant of an administrator-class permission is refused (privilege escalation).', 'A scheme that no longer exists cannot be restored into.', 'Who is a member of a holder group is not read.'] },
  projectRoleActors: { label: 'Project role actors', restorableWhat: 'A group actor can be re-added to a project role.', reasons: ['Person actors are counted and dropped, never stored or restored.', 'A project or role that no longer exists cannot be restored into.'] },
});
const COMPARE_LABEL: Readonly<Record<string, string>> = Object.freeze({ workflows: 'Workflows', workflowSchemes: 'Workflow schemes', issueTypeSchemes: 'Issue type schemes', screens: 'Screens', screenSchemes: 'Screen schemes', fieldContexts: 'Field contexts', notificationSchemes: 'Notification schemes' });
const NOT_COVERED: ReadonlyArray<readonly [string, string, string]> = Object.freeze([
  ['issues', 'Issues, comments and field values', 'Issue content is never read.'], ['attachments', 'Attachments', 'Files are never read.'], ['people', 'People and group membership', 'Person data is not stored by design; group membership is not read.'],
  ['licenceSeats', 'Licence and seat data', 'Counted for reporting only and excluded from snapshots: counts of people are not configuration.'], ['automation', 'Automation rules', 'Not read.'], ['filtersDashboards', 'Saved filters and dashboards', 'Not read into a snapshot.'],
  ['apps', 'Marketplace app data and configuration', 'Not read.'], ['projectSettings', 'Project settings, components, versions and boards', 'Not read.'],
]);

/** The static capability table: every collectable dataset, the portable export, and what is not covered at all. */
export function backupCoverageTable(): readonly CoverageRow[] {
  const restorable = new Set(Object.values(RESTORE_DATASET_OF));
  const rows: CoverageRow[] = [];
  for (const id of COLLECTABLE_DATASETS) {
    if (restorable.has(id)) { const r = RESTORABLE_ROWS[id]; rows.push({ id, label: r.label, capability: 'RESTORABLE', restorableWhat: r.restorableWhat, reasons: r.reasons }); }
    else rows.push({ id, label: COMPARE_LABEL[id] ?? id, capability: 'COMPARE_ONLY', restorableWhat: null, reasons: ['Collected and compared for drift and evidence.', 'No restore capability exists for this dataset.'] });
  }
  rows.push({ id: 'portableInventoryExport', label: 'Portable inventory export', capability: 'COMPARE_ONLY', restorableWhat: null, reasons: ['A portable export is evidence in a portable format, not a backup.', 'It is not signed for restore and no restore reads it.'] });
  for (const [id, label, why] of NOT_COVERED) rows.push({ id, label, capability: 'NOT_COVERED', restorableWhat: null, reasons: [why] });
  return Object.freeze(rows);
}

/** The effective view: a RESTORABLE row stays RESTORABLE only when every precondition holds. Each missing precondition is named. */
export function effectiveBackupCoverage(latest: LatestSnapshotFacts | null, trustConfigured: boolean): readonly EffectiveRow[] {
  return backupCoverageTable().map((r) => {
    const cov = latest ? latest.coverage[r.id] ?? null : null;
    if (r.capability !== 'RESTORABLE') return { ...r, effective: r.capability, effectiveReasons: [], snapshotCoverage: cov };
    const missing: string[] = [];
    if (!latest) missing.push('NO_SNAPSHOT_COLLECTED');
    else { if (cov !== 'COMPLETE') missing.push(`SNAPSHOT_DATASET_${cov ?? 'ABSENT'}`); if (latest.provenance !== 'SIGNED') missing.push('SNAPSHOT_UNSIGNED'); }
    if (!trustConfigured) missing.push('TRUST_SOURCE_NOT_CONFIGURED');
    return { ...r, effective: missing.length === 0 ? 'RESTORABLE' : 'COMPARE_ONLY', effectiveReasons: missing, snapshotCoverage: cov };
  });
}
