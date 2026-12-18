/**
 * Change attribution DTO (R77): WHO changed Jira configuration, according to the Jira audit-record API, with an explicit coverage statement. PURE. Owned by PERMS; consumed by DEV5.
 * Truthfulness rules: attribution exists only for records the app actually read inside `window`; "no record seen" is never "nothing changed"; events Jira does not record are never listed
 * as seen; retention of the Jira audit log is UNVERIFIED in this repository and is therefore stated as such, not as a number. Authors are pseudonyms (ActorRef), never account ids or names.
 */
import type { ActorRef } from './actorRef';

export const CHANGE_ATTRIBUTION_SCHEMA = 'ft.changeAttribution@1' as const;
export type AttributionState = 'COMPLETE_WINDOW' | 'PARTIAL' | 'NOT_PERMITTED' | 'UNKNOWN' | 'DISABLED';
export interface AttributionEntry {
  readonly recordId: string; readonly createdUtc: string; readonly category: string; readonly eventSource: string | null; readonly summary: string; readonly objectType: string | null; readonly actor: ActorRef;
}
export interface ChangeAttribution {
  readonly schema: typeof CHANGE_ATTRIBUTION_SCHEMA;
  readonly state: AttributionState; readonly reason: string | null;
  /** The span for which every record was read (state COMPLETE_WINDOW) or the last fully read span (PARTIAL); null when nothing was read. */
  readonly window: { readonly fromUtc: string; readonly toUtc: string } | null;
  readonly eventsSeen: number; readonly categoriesSeen: ReadonlyArray<{ readonly category: string; readonly count: number }>;
  readonly entries: ReadonlyArray<AttributionEntry>; readonly entriesTruncated: boolean;
  readonly jiraRetention: 'UNVERIFIED'; readonly notSeen: readonly string[]; readonly statement: string;
}
export const MAX_ATTRIBUTION_ENTRIES = 200;
export const NOT_SEEN_STATEMENTS: readonly string[] = Object.freeze([
  'Changes made before the coverage window, or older than Jira keeps its audit log (retention not verified here), are not seen.',
  'Which configuration changes Jira writes an audit record for is not verified here; a change that Jira does not record cannot appear.',
  'Changes made by the app itself or by automation may carry no individual author.',
  'The author is shown as a pseudonym; the person behind it is known only to someone who can link it.',
]);
export const ATTRIBUTION_STATEMENTS: Readonly<Record<AttributionState, string>> = Object.freeze({
  COMPLETE_WINDOW: 'Every audit record Jira returned for the window was read. Records outside the window, and changes Jira does not record, are not covered.',
  PARTIAL: 'Only part of the window could be read. Absence of a record means nothing.',
  NOT_PERMITTED: 'FirstTry does not have permission to read the Jira audit log. Who changed what is not known.',
  UNKNOWN: 'The audit log could not be read or understood. Who changed what is not known.',
  DISABLED: 'Reading the Jira audit log is switched off. Who changed what is not known.',
});
export function emptyAttribution(state: Exclude<AttributionState, 'COMPLETE_WINDOW'>, reason: string | null): ChangeAttribution {
  return { schema: CHANGE_ATTRIBUTION_SCHEMA, state, reason, window: null, eventsSeen: 0, categoriesSeen: [], entries: [], entriesTruncated: false, jiraRetention: 'UNVERIFIED', notSeen: NOT_SEEN_STATEMENTS, statement: ATTRIBUTION_STATEMENTS[state] };
}
export function buildChangeAttribution(i: { state: AttributionState; reason: string | null; window: ChangeAttribution['window']; entries: readonly AttributionEntry[] }): ChangeAttribution {
  const sorted = [...i.entries].sort((a, b) => (a.createdUtc === b.createdUtc ? (a.recordId < b.recordId ? 1 : -1) : a.createdUtc < b.createdUtc ? 1 : -1));
  const cat = new Map<string, number>(); for (const e of sorted) cat.set(e.category, (cat.get(e.category) ?? 0) + 1);
  const shown = sorted.slice(0, MAX_ATTRIBUTION_ENTRIES);
  return { schema: CHANGE_ATTRIBUTION_SCHEMA, state: i.state, reason: i.reason, window: i.window, eventsSeen: sorted.length, categoriesSeen: [...cat].map(([category, count]) => ({ category, count })).sort((a, b) => (a.category < b.category ? -1 : 1)), entries: shown, entriesTruncated: sorted.length > shown.length, jiraRetention: 'UNVERIFIED', notSeen: NOT_SEEN_STATEMENTS, statement: ATTRIBUTION_STATEMENTS[i.state] };
}
/** Entries for one category inside the window. An empty result carries the explicit "not seen is not proof" sentence. */
export function attributionFor(a: ChangeAttribution, q: { category?: string }): { readonly entries: readonly AttributionEntry[]; readonly note: string | null } {
  const entries = q.category ? a.entries.filter((e) => e.category === q.category) : a.entries;
  return { entries, note: entries.length === 0 ? (a.state === 'COMPLETE_WINDOW' ? 'No record was seen in the coverage window. That does not show nothing changed: see notSeen.' : a.statement) : null };
}
