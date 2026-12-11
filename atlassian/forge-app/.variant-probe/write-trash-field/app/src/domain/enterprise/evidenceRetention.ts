/**
 * Configurable RAW-EVIDENCE retention (R77 section 3). PURE. Options 90 / 180 / 365 days (default 90, unchanged). Longer enterprise requests (up to 730) are accepted as a REQUEST only to be refused with the
 * computed truthful value: the platform KVS TTL ceiling is 365 days (MAX_KVS_TTL_DAYS), so a longer window is not representable, never advertised, never silently clipped.
 *
 * Effective point-in-time coverage = min(configured, 365 ceiling, HISTORY_MAX x cadence) : the legacy snapshot history index lists at most HISTORY_MAX (100) entries, so at a daily cadence it reaches 100 days
 * whatever the TTL. An unknown cadence gives an UPPER BOUND. Collection gaps lower the certainty, never the stated days.
 */
import { EVIDENCE_DEFAULT_DAYS, EVIDENCE_MAX_DAYS } from './evidenceTtl';
import { makeCoverage, type RetentionCoverage } from './retentionCoverage';

export const EVIDENCE_OPTIONS: readonly number[] = Object.freeze([90, 180, 365]);
export const EVIDENCE_REQUEST_MAX_DAYS = 730;
export const HISTORY_INDEX_MAX = 100;   // src/infra/retention.ts HISTORY_MAX (checked by test)
export const MANIFEST_DAYS = 365;       // run manifests / evidence refs outlive raw chunks (retention.ts MANIFESTS class)

export type OptionVerdict =
  | { status: 'ENFORCEABLE'; days: number }
  | { status: 'UNSATISFIABLE'; requestedDays: number; truthfulDays: number; reason: 'PLATFORM_TTL_CEILING_365' }
  | { status: 'INVALID'; reason: 'NOT_A_WHOLE_NUMBER' | 'BELOW_DEFAULT' | 'ABOVE_REQUEST_MAX' | 'NOT_AN_OFFERED_OPTION' };
export function evaluateEvidenceOption(requested: unknown): OptionVerdict {
  if (!Number.isInteger(requested)) return { status: 'INVALID', reason: 'NOT_A_WHOLE_NUMBER' };
  const d = requested as number;
  if (d < EVIDENCE_DEFAULT_DAYS) return { status: 'INVALID', reason: 'BELOW_DEFAULT' };
  if (d > EVIDENCE_REQUEST_MAX_DAYS) return { status: 'INVALID', reason: 'ABOVE_REQUEST_MAX' };
  if (d > EVIDENCE_MAX_DAYS) return { status: 'UNSATISFIABLE', requestedDays: d, truthfulDays: EVIDENCE_MAX_DAYS, reason: 'PLATFORM_TTL_CEILING_365' };
  if (!EVIDENCE_OPTIONS.includes(d)) return { status: 'INVALID', reason: 'NOT_AN_OFFERED_OPTION' };
  return { status: 'ENFORCEABLE', days: d };
}
export const classifyEvidenceChange = (cur: number, next: number): 'UNCHANGED' | 'REDUCTION' | 'INCREASE' => (next === cur ? 'UNCHANGED' : next > cur ? 'INCREASE' : 'REDUCTION');

export interface EvidenceRetentionRecord { readonly seq: number; readonly days: number; readonly changedAtUtc: string | null }
export const NEVER_SET_EVIDENCE_RETENTION: EvidenceRetentionRecord = Object.freeze({ seq: 0, days: EVIDENCE_DEFAULT_DAYS, changedAtUtc: null });
export function validateEvidenceRecord(v: unknown): { ok: true; value: EvidenceRetentionRecord } | { ok: false; error: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'NOT_AN_OBJECT' };
  const o = v as Record<string, unknown>;
  if (Object.keys(o).sort().join() !== 'changedAtUtc,days,seq') return { ok: false, error: 'SHAPE' };
  if (!Number.isInteger(o.seq) || (o.seq as number) < 0) return { ok: false, error: 'SEQ' };
  if (!EVIDENCE_OPTIONS.includes(o.days as number)) return { ok: false, error: 'DAYS' };
  if (o.changedAtUtc !== null && (typeof o.changedAtUtc !== 'string' || Number.isNaN(Date.parse(o.changedAtUtc)))) return { ok: false, error: 'TIME' };
  return { ok: true, value: Object.freeze({ seq: o.seq as number, days: o.days as number, changedAtUtc: o.changedAtUtc as string | null }) };
}

export interface CoverageInput { readonly configuredDays: number; /** days between collections; null = unknown */ readonly cadenceDays: number | null; /** days without a successful collection inside the window (null = not tracked) */ readonly gapDays: number | null }
/** What a point-in-time question ("what did access look like on day X") can truly answer. */
export function historicalCoverage(i: CoverageInput): RetentionCoverage {
  const ttl = Math.min(i.configuredDays, EVIDENCE_MAX_DAYS);
  const indexDays = i.cadenceDays === null ? null : HISTORY_INDEX_MAX * i.cadenceDays;
  const eff = indexDays === null ? ttl : Math.min(ttl, indexDays);
  const binding = indexDays !== null && indexDays < ttl ? 'HISTORY_INDEX_CAP' : i.cadenceDays === null ? 'CADENCE' : i.configuredDays > EVIDENCE_MAX_DAYS ? 'PLATFORM_CEILING' : 'TTL';
  const certainty = i.cadenceDays === null || i.gapDays === null ? 'UNKNOWN' : i.gapDays > 0 ? 'PARTIAL' : 'COMPLETE';
  const warning = binding === 'HISTORY_INDEX_CAP' ? `The snapshot history lists at most ${HISTORY_INDEX_MAX} collections, so at one collection every ${i.cadenceDays} day(s) older points cannot be answered from it even though evidence is kept ${ttl} days.` : null;
  return makeCoverage({ kind: 'HISTORICAL_COVERAGE', configuredDays: i.configuredDays, effectiveDays: eff, effectiveIsUpperBound: i.cadenceDays === null, bindingLimit: binding, basis: 'COMPUTED', certainty, truncated: null, warning, sourceRef: 'src/infra/retention.ts HISTORY_MAX' });
}
export const evidenceCoverage = (configuredDays: number): RetentionCoverage => makeCoverage({ kind: 'EVIDENCE', configuredDays, effectiveDays: Math.min(configuredDays, EVIDENCE_MAX_DAYS), effectiveIsUpperBound: false, bindingLimit: configuredDays > EVIDENCE_MAX_DAYS ? 'PLATFORM_CEILING' : 'TTL', basis: 'COMPUTED', certainty: 'COMPLETE', truncated: null, warning: null, sourceRef: 'KVS TTL on every raw evidence write' });
/** The Jira audit log kept by Atlassian: 180 days (Atlassian Community thread 3281652, firsttry-private/r59_community_research.md). DOCUMENTED, never verified by the app. */
export const PLATFORM_JIRA_AUDIT_LOG: RetentionCoverage = makeCoverage({ kind: 'PLATFORM_AUDIT_LOG', configuredDays: null, effectiveDays: 180, effectiveIsUpperBound: true, bindingLimit: 'PLATFORM_OWNED', basis: 'DOCUMENTED_PLATFORM', certainty: 'UNKNOWN', truncated: null, warning: 'Reported by administrators; FirstTry does not read or control it.', sourceRef: 'r59_community_research.md thread 3281652' });

// ---- cost: MEASURED per-run figures (scale harness) x cadence x option ------------------------------------------------------------------------------
export interface RunCost { readonly storedBytes: number; readonly kvsWrites: number; readonly kvsReads: number }
export interface OptionCost { readonly days: number; readonly runsRetained: number; readonly storedAtRestBytes: number; readonly writesPerDay: number; readonly readsPerDay: number; readonly writeBytesPerDay: number; readonly meteringChangeVsDefault: 'NONE' }
/** Retention length changes storage AT REST only; reads and writes per collection are the same for every option (they depend on cadence and size, not on how long the data is kept). */
export function optionCost(run: RunCost, cadenceDays: number, days: number): OptionCost {
  const runs = Math.ceil(days / cadenceDays);
  return Object.freeze({ days, runsRetained: runs, storedAtRestBytes: runs * run.storedBytes, writesPerDay: Math.round((run.kvsWrites / cadenceDays) * 10) / 10, readsPerDay: Math.round((run.kvsReads / cadenceDays) * 10) / 10, writeBytesPerDay: Math.round(run.storedBytes / cadenceDays), meteringChangeVsDefault: 'NONE' as const });
}
