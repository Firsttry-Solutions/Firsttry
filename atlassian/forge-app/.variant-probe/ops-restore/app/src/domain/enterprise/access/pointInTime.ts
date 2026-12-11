/**
 * Point-in-time access verdict (R77 AI-2). Pure. "Who had access to project X on date D" can be answered only from the committed collections that exist: a collection is an OBSERVATION at its collection time,
 * never a continuous record. The verdict therefore names the nearest observations, the gap, and what is NOT known between them. It never says a state held on D unless a collection was made on D.
 * D is a UTC calendar day.
 */
export type AsOfVerdict =
  | 'OBSERVED_ON_DATE' | 'OBSERVED_ON_DATE_WITH_CHANGE' | 'BRACKETED_UNCHANGED' | 'BRACKETED_CHANGED' | 'BRACKETED_INCOMPARABLE'
  | 'LAST_OBSERVED_BEFORE' | 'FIRST_OBSERVED_AFTER' | 'NOT_EVALUATED_IN_SNAPSHOT' | 'NO_SNAPSHOT_IN_RETENTION';
export interface Obs { readonly runId: string; readonly collectedAtMs: number; readonly collectedAtUtc: string; /** null when the project was not evaluated in that run (a read failed or the project was not visible). */ readonly factsHash: string | null }
export interface AsOfInput { readonly dayStartMs: number; readonly onDay: readonly Obs[]; readonly before: Obs | null; readonly after: Obs | null; readonly retentionDays: number; readonly historyTruncated: boolean }
export interface AsOfResult { readonly verdict: AsOfVerdict; readonly certainty: 'OBSERVED' | 'BRACKETED' | 'LAST_KNOWN' | 'NONE'; readonly gapBeforeDays: number | null; readonly gapAfterDays: number | null; readonly statement: string; readonly basis: readonly Obs[] }

export const DAY_MS = 86_400_000;
export const DEFAULT_RETENTION_DAYS = 90;
const days = (ms: number) => Math.round((ms / DAY_MS) * 10) / 10;
export const AS_OF_LIMITATIONS: readonly string[] = Object.freeze([
  'A collection is an observation at its own time. Access can change between two collections and change back; such a change is not visible.',
  'Only committed collections still inside the retention period (raw evidence expires after 90 days unless the owner configures otherwise) can be used; older ones cannot be reconstructed.',
  'Group membership, issue-level security and app-based permissions are not stored, so this is project permission configuration, not proof of what a person could open.',
]);

/** The UTC day [start, end) of an ISO date `YYYY-MM-DD`; null when the text is not a real calendar date. */
export function dayOf(text: unknown): { startMs: number; endMs: number; iso: string } | null {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const ms = Date.parse(`${text}T00:00:00.000Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== text) return null;
  return { startMs: ms, endMs: ms + DAY_MS, iso: text };
}

export function decideAsOf(i: AsOfInput): AsOfResult {
  const dayEnd = i.dayStartMs + DAY_MS;
  const gb = i.before ? days(i.dayStartMs - i.before.collectedAtMs) : null, ga = i.after ? days(i.after.collectedAtMs - dayEnd) : null;
  const trunc = i.historyTruncated ? ' Some older collections could not be read, so an earlier observation than the ones shown may exist.' : '';
  const res = (verdict: AsOfVerdict, certainty: AsOfResult['certainty'], statement: string, basis: readonly Obs[]): AsOfResult => ({ verdict, certainty, gapBeforeDays: gb, gapAfterDays: ga, statement: statement + trunc, basis });
  if (i.onDay.length > 0) {
    const sorted = [...i.onDay].sort((a, b) => a.collectedAtMs - b.collectedAtMs);
    if (sorted.some((o) => o.factsHash === null)) return res('NOT_EVALUATED_IN_SNAPSHOT', 'NONE', 'A collection was made on this date but the project was not evaluated in it (its permissions could not be read), so its access on that date is UNKNOWN.', sorted);
    const same = sorted.every((o) => o.factsHash === sorted[0].factsHash);
    return same
      ? res('OBSERVED_ON_DATE', 'OBSERVED', `The project's access was observed in ${sorted.length} collection(s) on this date and was identical each time (first ${sorted[0].collectedAtUtc}, last ${sorted[sorted.length - 1].collectedAtUtc}). Only the moments of collection were observed.`, sorted)
      : res('OBSERVED_ON_DATE_WITH_CHANGE', 'OBSERVED', 'The project\'s access changed between collections made on this date; the state at any other moment of the day is UNKNOWN.', sorted);
  }
  if (!i.before && !i.after) return res('NO_SNAPSHOT_IN_RETENTION', 'NONE', `No retained collection exists before or after this date (retention ${i.retentionDays} days). The access on this date cannot be established from stored evidence.`, []);
  if (i.before && !i.after) return i.before.factsHash === null
    ? res('NOT_EVALUATED_IN_SNAPSHOT', 'NONE', 'The latest collection before this date did not evaluate the project, so its access is UNKNOWN.', [i.before])
    : res('LAST_OBSERVED_BEFORE', 'LAST_KNOWN', `The last observation is ${gb} day(s) before this date (${i.before.collectedAtUtc}). No later collection exists, so nothing shows whether the access was still the same on this date.`, [i.before]);
  if (!i.before && i.after) return res('FIRST_OBSERVED_AFTER', 'NONE', `The first retained collection is ${ga} day(s) after this date (${i.after.collectedAtUtc}). Nothing earlier is retained, so the access on this date is UNKNOWN; the later observation is not evidence for it.`, [i.after]);
  const b = i.before!, a = i.after!;
  if (b.factsHash === null || a.factsHash === null) return res('BRACKETED_INCOMPARABLE', 'NONE', 'The date lies between two collections, and the project was not evaluated in at least one of them, so the two cannot be compared and the access is UNKNOWN.', [b, a]);
  return b.factsHash === a.factsHash
    ? res('BRACKETED_UNCHANGED', 'BRACKETED', `The date lies between two collections (${b.collectedAtUtc} and ${a.collectedAtUtc}) that hold identical access for the project. No change was observed; a change that was made and reversed between them cannot be seen.`, [b, a])
    : res('BRACKETED_CHANGED', 'BRACKETED', `The date lies between two collections (${b.collectedAtUtc} and ${a.collectedAtUtc}) whose access for the project differs. The access on this date is UNKNOWN: it may match either side or neither.`, [b, a]);
}
