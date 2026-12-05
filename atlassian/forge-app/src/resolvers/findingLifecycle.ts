/**
 * Finding lifecycle across two assessments (the "recheck").
 *
 * A finding is RESOLVED_VERIFIED only when the newer assessment read that project (its permission scheme and roles) and the risky condition is no longer
 * there. A project that is absent from the newer inventory, or whose permission data could not be read, proves nothing about remediation: Jira omits
 * projects the app can no longer see without error, so "not listed" is indistinguishable from "deleted", "archived" or "access removed from the app".
 *
 *   RISK_REMAINS         the same finding is present in the newer assessment
 *   RESOLVED_VERIFIED    project still in the inventory, read successfully, finding gone, newer snapshot carries computed coverage
 *   NOT_VISIBLE          project is absent from the newer inventory (hidden from the app, archived, deleted, ...): never resolved
 *   VERIFICATION_FAILED  project is in the inventory but its permission data could not be read in the newer assessment
 *   COVERAGE_INCOMPLETE  the newer assessment cannot support verification (legacy snapshot without coverage, or the permission schemes were not read)
 *
 * Pure function: keys are "<finding id>:<project key>" exactly as stored in the history index (no account identifiers).
 */
export type FindingState = 'RISK_REMAINS' | 'RESOLVED_VERIFIED' | 'NOT_VISIBLE' | 'COVERAGE_INCOMPLETE' | 'VERIFICATION_FAILED';

export interface NewerEvidence {
  grantsStatus: string | null;
  hasCoverage: boolean;
  permissionSchemesState: string | null;
  inventoryKeys: Set<string>;       // projects the newer assessment listed
  evaluatedKeys: Set<string>;       // projects whose permission data was read in the newer assessment
}

export interface Classified { riskRemains: string[]; resolved: string[]; notVisible: string[]; coverageIncomplete: string[]; verificationFailed: string[] }

export const projectOfKey = (k: string): string => k.slice(k.indexOf(':') + 1);

export function classifyFindings(olderKeys: string[], newerKeys: string[], newer: NewerEvidence | null): Classified {
  const out: Classified = { riskRemains: [], resolved: [], notVisible: [], coverageIncomplete: [], verificationFailed: [] };
  const present = new Set(newerKeys);
  for (const k of olderKeys) {
    const project = projectOfKey(k);
    if (present.has(k)) out.riskRemains.push(k);
    else if (!newer || !newer.hasCoverage) out.coverageIncomplete.push(k);
    else if (!newer.inventoryKeys.has(project)) out.notVisible.push(k);
    else if (newer.grantsStatus === 'NOT_EVALUATED' || !newer.evaluatedKeys.has(project)) out.verificationFailed.push(k);
    else if (newer.permissionSchemesState !== 'COMPLETE') out.coverageIncomplete.push(k);
    else out.resolved.push(k);
  }
  return out;
}

/** Builds comparison.findings from two history entries and the newer snapshot payload (null when it is not the one that was read). */
export function compareFindings(older: any, newer: any, newerPayload: any | null): { resolved: string[]; new: string[]; stillPresent: number; notVisible: string[]; verificationFailed: string[]; coverageIncomplete: string[] } | null {
  if (!Array.isArray(older?.findingKeys) || older.grantsStatus === 'NOT_EVALUATED' || !Array.isArray(newer?.findingKeys)) return null;
  const cov = newerPayload?.collection?.coverage;
  const evidence: NewerEvidence | null = newerPayload && newerPayload.snapshotId === newer.snapshotId
    ? {
        grantsStatus: newerPayload.accessGrants?.status ?? null,
        hasCoverage: !!cov && cov.version === 1,
        permissionSchemesState: cov?.permissionSchemes?.state ?? null,
        inventoryKeys: new Set<string>((newerPayload.projectInventory ?? []).map((p: any) => String(p.key))),
        evaluatedKeys: new Set<string>((newerPayload.accessGrants?.projects ?? []).map((p: any) => String(p.key))),
      }
    : null;
  const c = classifyFindings(older.findingKeys, newer.findingKeys, evidence);
  const olderSet = new Set<string>(older.findingKeys);
  return {
    resolved: c.resolved.slice(0, 100),
    new: newer.findingKeys.filter((k: string) => !olderSet.has(k)).slice(0, 100),
    stillPresent: c.riskRemains.length,
    notVisible: c.notVisible.slice(0, 100),
    verificationFailed: c.verificationFailed.slice(0, 100),
    coverageIncomplete: c.coverageIncomplete.slice(0, 100),
  };
}
