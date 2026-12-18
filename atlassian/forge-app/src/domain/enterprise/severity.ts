/**
 * Shared severity module (R76c): the SINGLE source of truth for the finding severity vocabulary (parse, normalise, compare, order).
 * Platform-independent (no imports).
 *
 * Vocabulary: CRITICAL > HIGH > MEDIUM > LOW > INFO.
 *
 * UNKNOWN / MALFORMED severity (anything not exactly one of the five strings, including inherited object keys such as "constructor"):
 *   - NEVER becomes INFO and is never dropped silently.
 *   - Producers/boundaries that must store a severity reject it with the bounded error SEVERITY_INVALID (`requireSeverity`).
 *   - Read paths that must still show the row (lists, briefings, reports) keep it as the explicit marker UNKNOWN_SEVERITY (`classifySeverity`),
 *     surface it as a data-quality / coverage issue, and ORDER it conservatively as MEDIUM (`severityRank`): above LOW and INFO so it is never buried,
 *     below HIGH and CRITICAL so an unassessed row does not claim escalation level. It is never auto-resolved and never lowers an existing severity.
 */
export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'] as const;
export type Severity = typeof SEVERITIES[number];
export const UNKNOWN_SEVERITY = 'UNKNOWN_SEVERITY' as const;
export type SeverityOrUnknown = Severity | typeof UNKNOWN_SEVERITY;
export const SEVERITY_INVALID = 'SEVERITY_INVALID' as const;

/** Rank: higher = more severe. */
const RANK: Readonly<Record<Severity, number>> = Object.freeze({ CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 });
/** The severity an UNKNOWN value is ordered as (conservative). */
export const UNKNOWN_SEVERITY_ORDERED_AS: Severity = 'MEDIUM';

export const isSeverity = (x: unknown): x is Severity => typeof x === 'string' && Object.prototype.hasOwnProperty.call(RANK, x);
export const parseSeverity = (x: unknown): Severity | null => (isSeverity(x) ? x : null);
/** Strict boundary parse: a bounded error, never a coercion. */
export function requireSeverity(x: unknown): Severity {
  if (!isSeverity(x)) throw new Error(SEVERITY_INVALID);
  return x;
}
/** Read-path parse: a valid severity or the explicit UNKNOWN_SEVERITY marker (never INFO). */
export const classifySeverity = (x: unknown): SeverityOrUnknown => (isSeverity(x) ? x : UNKNOWN_SEVERITY);
export const isUnknownSeverity = (x: unknown): boolean => !isSeverity(x);
/** Higher = more severe; UNKNOWN is ranked as MEDIUM. */
export const severityRank = (x: unknown): number => (isSeverity(x) ? RANK[x] : RANK[UNKNOWN_SEVERITY_ORDERED_AS]);
/** Ascending sort index: 0 = most severe (CRITICAL) ... 4 = INFO; UNKNOWN is ordered as MEDIUM. */
export const severityOrderIndex = (x: unknown): number => 4 - severityRank(x);
/** Comparator: most severe first. */
export const compareSeverity = (a: unknown, b: unknown): number => severityRank(b) - severityRank(a);
/** The more severe of two (UNKNOWN is never returned in place of a known more-severe value; an UNKNOWN operand is ranked as MEDIUM and returned as the marker only when it wins). */
export const maxSeverity = <A, B>(a: A, b: B): A | B => (severityRank(a) >= severityRank(b) ? a : b);
/** Severities in descending order, for views that list every level. */
export const SEVERITIES_DESC: readonly Severity[] = SEVERITIES;
