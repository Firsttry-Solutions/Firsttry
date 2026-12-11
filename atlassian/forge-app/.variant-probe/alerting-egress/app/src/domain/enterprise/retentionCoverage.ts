/**
 * The ONE statement type of every retention / coverage claim (R77 section 3). PURE. A surface (UI card, pack manifest, DTO, document generator) may state a retention or a historical window ONLY by
 * rendering a RetentionCoverage built here from a COMPUTED value: `claimText` is the sole sanctioned way to turn it into words, and it never states certainty the evidence cannot give
 * (an upper bound is worded "at most", an unknown cadence or a collection gap makes the certainty PARTIAL or UNKNOWN, a platform-owned log is DOCUMENTED not verified).
 * docs/enterprise/RETENTION_MODEL_R77.md defines the five kinds.
 */
export const RETENTION_KINDS = ['EVIDENCE', 'AUDIT_RECORD', 'EVENT_COUNT', 'HISTORICAL_COVERAGE', 'PLATFORM_AUDIT_LOG'] as const;
export type RetentionKind = typeof RETENTION_KINDS[number];
export type RetentionBasis = 'MEASURED_LOCAL' | 'COMPUTED' | 'DOCUMENTED_PLATFORM' | 'UNKNOWN';
export type Certainty = 'COMPLETE' | 'PARTIAL' | 'UNKNOWN';

export interface RetentionCoverage {
  readonly kind: RetentionKind;
  /** What the customer / administrator configured (null: not configurable). */
  readonly configuredDays: number | null;
  /** What the limits actually allow, COMPUTED. */
  readonly effectiveDays: number | null;
  /** true: the effective value is a ceiling (a rate or cadence is not known yet), never a guarantee. */
  readonly effectiveIsUpperBound: boolean;
  /** The limit that decides: TTL, EVENT_CAP, PLATFORM_CEILING, HISTORY_INDEX_CAP, CADENCE, PLATFORM_OWNED, NONE_OBSERVED. */
  readonly bindingLimit: string;
  readonly basis: RetentionBasis;
  readonly certainty: Certainty;
  /** Events / entries already dropped by a limit (null: not tracked). */
  readonly truncated: boolean | null;
  readonly warning: string | null;
  readonly sourceRef: string | null;
}

const r1 = (n: number): number => Math.round(n * 10) / 10;
export function makeCoverage(c: Omit<RetentionCoverage, 'effectiveDays'> & { effectiveDays: number | null }): RetentionCoverage {
  return Object.freeze({ ...c, effectiveDays: c.effectiveDays === null ? null : r1(c.effectiveDays) });
}
/** The sanctioned wording. Derived ONLY from the fields: no number appears that is not in the statement. */
export function claimText(c: RetentionCoverage): string {
  const what = ({ EVIDENCE: 'Raw evidence', AUDIT_RECORD: 'Audit records', EVENT_COUNT: 'The event-count limit', HISTORICAL_COVERAGE: 'Point-in-time history', PLATFORM_AUDIT_LOG: 'The Jira audit log (kept by Atlassian, not FirstTry)' } as const)[c.kind];
  if (c.effectiveDays === null) return `${what}: the retention cannot be stated (${c.basis === 'UNKNOWN' ? 'unknown' : 'not yet computable'}).`;
  const span = `${c.effectiveIsUpperBound ? 'at most ' : 'about '}${c.effectiveDays} days`;
  const cfg = c.configuredDays !== null && c.configuredDays !== c.effectiveDays ? ` (configured ${c.configuredDays} days; limited by ${c.bindingLimit})` : '';
  const cert = c.certainty === 'COMPLETE' ? '' : c.certainty === 'PARTIAL' ? ' Coverage is partial: gaps or missing source evidence exist.' : ' Completeness is unknown.';
  return `${what}: ${span}${cfg}.${cert}${c.warning ? ` ${c.warning}` : ''}`;
}
