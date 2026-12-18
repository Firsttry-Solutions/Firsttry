/**
 * FIRST COMPLETE CUSTOMER JOURNEY (R77 OPS-JOURNEY): unused / duplicate custom field -> finding with coverage limits -> proposal with impact assessment -> independent approval -> confirmed execution
 * (governed trash workflow C3, through a variant adapter) -> independent read-back verification -> proof -> recurrence monitoring. PURE glue over EXISTING engines: no new engine, no I/O, no clock.
 *   - classification and candidate rules: recommendFieldCleanup (writes/bulkCleanup.ts);
 *   - lifecycle: the OPINTEL control engine (controlEngine.ts), where only an independent read-back after an APPLIED execution counts as remediation;
 *   - execution and its own read-back: the C3 workflow (writes/trashField.ts).
 * Nothing here says a field was cleaned up unless a fresh read shows it TRASHED. Identification, approval and a successful write call are never remediation.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import type { FieldTrashWritePort } from '../writes/trashField';
import type { PortOutcome } from '../writes/writePort';
import { recommendFieldCleanup, NOT_INSPECTED, UNKNOWN_EFFECTS, type FieldDependencyPort, type CleanupCandidate, type CleanupExclusion, type ExclusionReason, type FieldInventoryEntry } from '../writes/bulkCleanup';

export const MAX_INVENTORY_FIELDS = 200;
/** The port the journey needs: the C3 trash port plus one paged READ of the custom-field list. Implemented only by the variant adapter (and fakes). */
export interface ListedField { readonly fieldId: string; readonly name: string; readonly fieldType: string }
export interface JourneyPort extends FieldTrashWritePort { /** saved-filter reference scan (complete or UNKNOWN; only the filters the acting person can see) */ readonly dependencies: FieldDependencyPort; listFields(): Promise<PortOutcome<{ readonly fields: readonly ListedField[]; readonly truncated: boolean }>> }
export const EXCLUSION_TEXT: Readonly<Record<ExclusionReason, string>> = Object.freeze({
  NOT_A_CUSTOM_FIELD_ID: 'Not a custom field; never proposed.',
  ALREADY_TRASHED: 'Already in the trash; nothing to do.',
  ASSOCIATIONS_UNKNOWN: 'Where this field is used could not be read, so it is NOT assumed unused.',
  ASSOCIATIONS_TRUNCATED: 'The usage lists were cut at the read limit, so it is NOT assumed unused.',
  IN_USE: 'Used by at least one context, project or screen.',
  DUPLICATE_GROUP_ALL_UNUSED_REVIEW_ONLY: 'Same name and type as other unused fields: nothing would keep serving the name, so a person must decide. Not proposed.',
  PERSON_DATA_IN_NAME: 'The name looks like it contains personal data; it is never copied into a proposal.',
  LIVE_RECHECK_IN_USE: 'Became used since it was identified.',
  LIVE_RECHECK_UNKNOWN: 'Usage could not be re-read.',
  LIVE_RECHECK_REFERENCED_BY_FILTER: 'A saved filter refers to this field.',
  LIVE_RECHECK_DEPENDENCY_UNKNOWN: 'The saved-filter scan could not be completed, so the field is NOT assumed unreferenced.',
});
export const CANDIDATE_TEXT: Readonly<Record<CleanupCandidate['reason'], string>> = Object.freeze({
  UNUSED_NO_ASSOCIATIONS: 'No context, project or screen uses this field.',
  DUPLICATE_NAME_AND_TYPE_UNUSED_SIBLING_IN_USE: 'Another field with the same name and type is in use; this one is not.',
});

export interface Finding {
  readonly schema: 'ft.opsJourney.finding@1'; readonly inventoryHash: string; readonly fieldsRead: number; readonly truncated: boolean;
  readonly candidates: readonly (CleanupCandidate & { readonly explanation: string })[]; readonly excluded: readonly (Omit<CleanupExclusion, 'reason'> & { readonly reason: string; readonly explanation: string })[];
  readonly excludedByReason: Readonly<Record<string, number>>;
  /** What this finding does NOT cover. Always present, shown next to the finding. */
  readonly coverageLimitations: readonly string[]; readonly identification: 'IDENTIFICATION_ONLY_NOT_REMEDIATION';
}

/** DISCOVER + ANALYSE: classify an inventory read from Jira. `truncated` means the inventory itself was cut at MAX_INVENTORY_FIELDS: candidates are then refused wholesale. */
export function assessInventory(inventory: readonly FieldInventoryEntry[], truncated: boolean, incompleteReason: string | null = null): Finding {
  const rec = recommendFieldCleanup(inventory);
  const by: Record<string, number> = {}; for (const e of rec.excluded) by[e.reason] = (by[e.reason] ?? 0) + 1;
  const limits = [
    ...UNKNOWN_EFFECTS.map((e) => `NOT READ: ${e}`),
    ...NOT_INSPECTED.map((e) => `NOT INSPECTED: ${e}`),
    'Only contexts, projects and screens are read. A field can still matter to issue data, saved filters, automation rules, dashboards or apps.',
    ...(truncated ? [`INVENTORY INCOMPLETE: ${incompleteReason ?? `more than ${MAX_INVENTORY_FIELDS} fields exist`}; no candidate is offered because completeness cannot be shown.`] : []),
    ...((by.ASSOCIATIONS_UNKNOWN ?? 0) > 0 ? [`${by.ASSOCIATIONS_UNKNOWN} field(s) were left out because their usage could not be read.`] : []),
  ];
  const cands = truncated ? [] : rec.candidates;
  return {
    schema: 'ft.opsJourney.finding@1', inventoryHash: sha256Hex(canonicalJson({ r: rec.recommendationHash, t: truncated, n: inventory.length })), fieldsRead: inventory.length, truncated,
    candidates: cands.map((c) => ({ ...c, explanation: CANDIDATE_TEXT[c.reason] })), excluded: rec.excluded.map((e) => ({ ...e, explanation: EXCLUSION_TEXT[e.reason] ?? 'Excluded.' })),
    excludedByReason: by, coverageLimitations: limits, identification: 'IDENTIFICATION_ONLY_NOT_REMEDIATION',
  };
}

export interface Impact {
  readonly fieldId: string; readonly observed: { readonly contexts: number | null; readonly projects: number | null; readonly screens: number | null }; readonly savedFilters: { readonly referencing: number | null; readonly scope: 'FILTERS_VISIBLE_TO_THE_ACTING_USER' }; readonly notRead: readonly string[];
  readonly verdict: 'NO_OBSERVED_DEPENDENCY' | 'OBSERVED_DEPENDENCY' | 'INSUFFICIENT_DATA'; readonly statement: string;
}
const n = (l: readonly string[] | null): number | null => (l === null ? null : l.length);
/** Dependency / impact assessment from the live association read taken when the change was planned. It never says "safe". */
export function impactOf(fieldId: string, a: { readonly contextIds: readonly string[] | null; readonly projectIds: readonly string[] | null; readonly screenIds: readonly string[] | null }, filterRefs: number | null = null): Impact {
  const o = { contexts: n(a.contextIds), projects: n(a.projectIds), screens: n(a.screenIds) };
  const unknown = o.contexts === null || o.projects === null || o.screens === null || filterRefs === null; const used = [o.contexts, o.projects, o.screens, filterRefs].some((x) => x !== null && x > 0);
  const verdict = unknown ? 'INSUFFICIENT_DATA' : used ? 'OBSERVED_DEPENDENCY' : 'NO_OBSERVED_DEPENDENCY';
  return { fieldId, observed: o, savedFilters: { referencing: filterRefs, scope: 'FILTERS_VISIBLE_TO_THE_ACTING_USER' }, notRead: [...UNKNOWN_EFFECTS, ...NOT_INSPECTED], verdict, statement: verdict === 'NO_OBSERVED_DEPENDENCY' ? 'No context, project, screen or visible saved filter uses it. This is NOT proof that nothing else depends on it.' : verdict === 'OBSERVED_DEPENDENCY' ? 'It is used. Do not trash it.' : 'Usage could not be read. Do not trash it.' };
}

export interface RecurrenceReport {
  readonly fieldId: string; readonly fieldState: 'TRASHED' | 'ACTIVE' | 'ABSENT'; readonly conditionStillHolds: boolean;
  readonly lookAlikeCandidates: readonly string[]; readonly status: 'HOLDS' | 'REGRESSED_FIELD_ACTIVE_AGAIN' | 'HOLDS_BUT_NEW_LOOKALIKE_CANDIDATES'; readonly statement: string;
}
/** MONITOR: compare a fresh inventory with the cleaned field. A NEW unused field with the same name and type is a recurrence signal (identification only, never an automatic action). */
export function monitorRecurrence(fieldId: string, cleaned: { readonly name: string; readonly fieldType: string }, state: 'TRASHED' | 'ACTIVE' | 'ABSENT', finding: Finding): RecurrenceReport {
  const key = `${cleaned.name.trim().toLowerCase()}\n${cleaned.fieldType}`;
  const alikes = finding.candidates.filter((c) => c.fieldId !== fieldId && `${c.name.trim().toLowerCase()}\n${c.fieldType}` === key).map((c) => c.fieldId);
  const holds = state !== 'ACTIVE';
  const status = !holds ? 'REGRESSED_FIELD_ACTIVE_AGAIN' : alikes.length > 0 ? 'HOLDS_BUT_NEW_LOOKALIKE_CANDIDATES' : 'HOLDS';
  return { fieldId, fieldState: state, conditionStillHolds: holds, lookAlikeCandidates: alikes, status, statement: !holds ? 'The field is active again. The earlier clean-up no longer counts.' : alikes.length > 0 ? 'The field is still gone, but a new unused field with the same name and type appeared. Review it; nothing is changed automatically.' : 'The field is still in the trash. Monitoring shows no recurrence in the fields read.' };
}

/** Evidence hash of an independent read-back (field id + state + name digest). */
export const readBackHash = (fieldId: string, state: string, name: string): string => sha256Hex(canonicalJson({ fieldId, state, nameDigest: sha256Hex(name) }));
