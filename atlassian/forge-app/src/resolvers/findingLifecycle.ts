/**
 * Finding lifecycle across two assessments (the "recheck").
 *
 * A finding is RESOLVED_VERIFIED only when the newer assessment read that SAME project (matched by Jira project ID, never by key) and the risky condition
 * is no longer there. A project that is absent from the newer inventory, or whose permission data could not be read, proves nothing about remediation: Jira
 * omits projects the app can no longer see without error, so "not listed" is indistinguishable from "deleted", "archived" or "access removed from the app".
 *
 *   RISK_REMAINS         the same finding is present for the same project ID in the newer assessment (a renamed key does not matter)
 *   RESOLVED_VERIFIED    project (same ID) still in the inventory, read successfully, finding gone, complete evidence on both sides
 *   NOT_VISIBLE          the project ID is absent from the newer inventory (hidden from the app, archived, deleted, key reused by another project): never resolved
 *   VERIFICATION_FAILED  project is in the inventory but its permission data could not be read in the newer assessment
 *   COVERAGE_INCOMPLETE  the comparison cannot be verified: no project identity recorded for the earlier finding, legacy/unavailable newer evidence, or schemes not read
 *
 * The history index keeps at most MAX_FINDING_KEYS keys per snapshot, so it is a summary, not evidence. The newer side is therefore read from the complete
 * stored snapshot, and a truncated earlier list is flagged: nothing is concluded from keys that may have been cut off.
 *
 * Pure functions: keys are "<finding id>:<project key>" as stored in the history index; project IDs are Jira project IDs (no account identifiers).
 */
export type FindingState = 'RISK_REMAINS' | 'RESOLVED_VERIFIED' | 'NOT_VISIBLE' | 'COVERAGE_INCOMPLETE' | 'VERIFICATION_FAILED';

export const MAX_FINDING_KEYS = 300;

/** The single definition of a finding's identity across assessments: "<finding id>:<Jira project ID>" (never the project key). */
export const findingIdentityOf = (findingId: string, projectId: string): string => `${findingId}:${projectId}`;

export const projectOfKey = (k: string): string => k.slice(k.indexOf(':') + 1);
export const findingOfKey = (k: string): string => k.slice(0, k.indexOf(':'));

/** What the history index stores for one snapshot: the (capped) finding keys, whether the cap cut any off, and the project ID of each project named. */
export function findingKeyIndex(accessGrants: any, idByKey: Map<string, string | null>): { findingKeys: string[]; findingKeysTruncated: boolean; findingProjectIds: Record<string, string> } {
  const all: string[] = ((accessGrants?.findings ?? []) as any[]).filter(f => f.severity !== 'INFO').flatMap(f => (f.appliesTo as string[]).map(k => `${f.id}:${k}`));
  const findingKeys = all.slice(0, MAX_FINDING_KEYS);
  const findingProjectIds: Record<string, string> = {};
  for (const k of findingKeys) { const id = idByKey.get(projectOfKey(k)); if (id) findingProjectIds[projectOfKey(k)] = id; }
  return { findingKeys, findingKeysTruncated: all.length > MAX_FINDING_KEYS, findingProjectIds };
}

export interface NewerEvidence {
  grantsStatus: string | null;
  hasCoverage: boolean;
  permissionSchemesState: string | null;
  identityComplete: boolean;                  // every listed project carries a project ID
  inventoryIds: Set<string>;                  // project IDs the newer assessment listed
  evaluatedIds: Set<string>;                  // project IDs whose permission data was read in the newer assessment
  findingIdentities: Set<string>;             // "<finding id>:<project ID>" present in the newer assessment (complete, from the stored snapshot)
}

export interface Classified { riskRemains: string[]; resolved: string[]; notVisible: string[]; coverageIncomplete: string[]; verificationFailed: string[] }

/** olderIds: project key -> project ID recorded with the earlier assessment (absent for legacy entries). */
export function classifyFindings(olderKeys: string[], olderIds: Record<string, string> | undefined, newer: NewerEvidence | null): Classified {
  const out: Classified = { riskRemains: [], resolved: [], notVisible: [], coverageIncomplete: [], verificationFailed: [] };
  for (const k of olderKeys) {
    const id = olderIds?.[projectOfKey(k)];
    if (!id || !newer) { out.coverageIncomplete.push(k); continue; }
    if (newer.findingIdentities.has(findingIdentityOf(findingOfKey(k), id))) { out.riskRemains.push(k); continue; }
    if (!newer.hasCoverage || !newer.identityComplete) out.coverageIncomplete.push(k);
    else if (!newer.inventoryIds.has(id)) out.notVisible.push(k);
    else if (newer.grantsStatus === 'NOT_EVALUATED' || !newer.evaluatedIds.has(id)) out.verificationFailed.push(k);
    else if (newer.permissionSchemesState !== 'COMPLETE') out.coverageIncomplete.push(k);
    else out.resolved.push(k);
  }
  return out;
}

/** Why a comparison cannot establish sufficient evidence. Disclosed to the administrator with the counts. */
export type IncompleteReason = 'EARLIER_HISTORY_TRUNCATED' | 'MISSING_PROJECT_IDENTITY' | 'NEWER_EVIDENCE_UNAVAILABLE' | 'NEWER_EVIDENCE_INSUFFICIENT';

/**
 * Policy (no presentation-only exception): when `incompleteComparison` is true, `resolved` and `new` are EMPTY (findings that could individually have been
 * verified are withheld in `coverageIncomplete`), and `stillPresent` is only a lower bound (`stillPresentIsLowerBound`): the findings that were positively
 * identified as present for the same project ID, not necessarily all that persist.
 */
export interface FindingComparison { resolved: string[]; new: string[]; stillPresent: number; stillPresentIsLowerBound: boolean; incompleteComparison: boolean; incompleteReasons: IncompleteReason[]; notVisible: string[]; verificationFailed: string[]; coverageIncomplete: string[] }

/** Builds comparison.findings from two history entries and the newer snapshot payload (null when it is not the snapshot being compared). */
export function compareFindings(older: any, newer: any, newerPayload: any | null): FindingComparison | null {
  if (!Array.isArray(older?.findingKeys) || older.grantsStatus === 'NOT_EVALUATED' || !Array.isArray(newer?.findingKeys)) return null;
  const olderTruncated = older.findingKeysTruncated === true || (older.findingKeysTruncated === undefined && older.findingKeys.length >= MAX_FINDING_KEYS);
  const olderIds: Record<string, string> | undefined = older.findingProjectIds && typeof older.findingProjectIds === 'object' ? older.findingProjectIds : undefined;
  const usable = !!newerPayload && newerPayload.snapshotId === newer.snapshotId;
  let evidence: NewerEvidence | null = null;
  let newerPairs: Array<{ finding: string; key: string; id: string | null }> = [];
  if (usable) {
    const cov = newerPayload.collection?.coverage;
    const inv: any[] = Array.isArray(newerPayload.projectInventory) ? newerPayload.projectInventory : [];
    const idByKey = new Map<string, string | null>(inv.map(p => [String(p.key), p.id !== undefined && p.id !== null && String(p.id) !== '' ? String(p.id) : null]));
    newerPairs = ((newerPayload.accessGrants?.findings ?? []) as any[]).filter(f => f.severity !== 'INFO').flatMap(f => (f.appliesTo as string[]).map(k => ({ finding: String(f.id), key: k, id: idByKey.get(k) ?? null })));
    evidence = {
      grantsStatus: newerPayload.accessGrants?.status ?? null,
      hasCoverage: !!cov && cov.version === 1,
      permissionSchemesState: cov?.permissionSchemes?.state ?? null,
      identityComplete: inv.length === 0 || [...idByKey.values()].every(v => v !== null),
      inventoryIds: new Set<string>([...idByKey.values()].filter((v): v is string => v !== null)),
      evaluatedIds: new Set<string>(((newerPayload.accessGrants?.projects ?? []) as any[]).map(p => idByKey.get(String(p.key))).filter((v): v is string => !!v)),
      findingIdentities: new Set<string>(newerPairs.filter(p => p.id).map(p => findingIdentityOf(p.finding, p.id as string))),
    };
  }
  const c = classifyFindings(older.findingKeys, olderIds, evidence);
  // A comparison is complete only when the earlier list is complete, every earlier finding has a project identity, and the newer evidence is available and
  // sufficient (computed coverage, every project identified, permission schemes read). Otherwise nothing is concluded from it beyond positively identified persistence.
  const olderMissingIdentity = older.findingKeys.some((k: string) => !olderIds?.[projectOfKey(k)]);
  const incompleteReasons: IncompleteReason[] = [];
  if (olderTruncated) incompleteReasons.push('EARLIER_HISTORY_TRUNCATED');
  if (olderMissingIdentity) incompleteReasons.push('MISSING_PROJECT_IDENTITY');
  if (!evidence) incompleteReasons.push('NEWER_EVIDENCE_UNAVAILABLE');
  else if (!evidence.hasCoverage || !evidence.identityComplete || evidence.permissionSchemesState !== 'COMPLETE') incompleteReasons.push('NEWER_EVIDENCE_INSUFFICIENT');
  const incompleteComparison = incompleteReasons.length > 0;
  // Withhold: entries that would individually verify as resolved are not claimed while the comparison is incomplete.
  const withheld = incompleteComparison ? c.resolved : [];
  const olderIdentities = new Set<string>(older.findingKeys.map((k: string) => findingIdentityOf(findingOfKey(k), olderIds?.[projectOfKey(k)] ?? '')));
  const fresh = incompleteComparison ? [] : newerPairs.filter(p => !p.id || !olderIdentities.has(findingIdentityOf(p.finding, p.id))).map(p => `${p.finding}:${p.key}`);
  return {
    resolved: incompleteComparison ? [] : c.resolved.slice(0, 100),
    new: fresh.slice(0, 100),
    stillPresent: c.riskRemains.length,
    stillPresentIsLowerBound: incompleteComparison,
    incompleteComparison,
    incompleteReasons,
    notVisible: c.notVisible.slice(0, 100),
    verificationFailed: c.verificationFailed.slice(0, 100),
    coverageIncomplete: [...c.coverageIncomplete, ...withheld].slice(0, 100),
  };
}
