/**
 * Workload-impact ledger and release gate (R69 objective 5). PURE and deterministic: no I/O, no clock, no platform import.
 *
 * A feature may be called workload-reducing only through a recorded entry that lists, per role, the human tasks it ELIMINATES or
 * CONSOLIDATES, the tasks it INTRODUCES and the tasks it only TRANSFERS to another role. Rules (each pinned by a test):
 *   - net = eliminated - introduced; transferred tasks never count as eliminated (work moved between roles is not work removed);
 *   - the evidence basis is one of MEASURED_HOSTED, MEASURED_TEST_WORLD, ESTIMATED. A figure with basis ESTIMATED is a hypothesis: it can be
 *     shown as such but can NEVER make a feature release-eligible, and no savings figure may be reported from it as fact;
 *   - release-eligible = net > 0 AND basis is measured AND no duplicate-entry, mandatory-routine-review or unnecessary-approval task is introduced;
 *   - a missing or malformed entry is NOT_ASSESSED, never eligible (fail closed); unknown is never zero;
 *   - measurement units are whole human steps per period (setup counts once); the period is part of the entry so entries are comparable.
 * Nothing here estimates money: financial value needs licence and price data the app does not read.
 */
export const WORKLOAD_ROLES = ['ADMINISTRATOR', 'SECURITY', 'DEVELOPER', 'AUDITOR', 'MANAGEMENT', 'OTHER'] as const;
export type WorkloadRole = (typeof WORKLOAD_ROLES)[number];
export const EVIDENCE_BASES = ['MEASURED_HOSTED', 'MEASURED_TEST_WORLD', 'ESTIMATED'] as const;
export type WorkloadEvidenceBasis = (typeof EVIDENCE_BASES)[number];
/** Task kinds the product must never introduce (directive 5). */
export const FORBIDDEN_NEW_TASK_KINDS = ['DUPLICATE_DATA_ENTRY', 'MANDATORY_ROUTINE_REVIEW', 'UNNECESSARY_APPROVAL', 'REPEATED_EVIDENCE_UPLOAD', 'UNNECESSARY_NOTIFICATION', 'REDUNDANT_REMEDIATION_TASK'] as const;
export type ForbiddenTaskKind = (typeof FORBIDDEN_NEW_TASK_KINDS)[number];

export interface WorkloadItem { readonly role: WorkloadRole; readonly stepsPerPeriod: number; readonly description: string; readonly kind?: string }
export interface WorkloadEntry {
  readonly featureId: string;
  readonly period: 'MONTH' | 'QUARTER' | 'YEAR';
  readonly basis: WorkloadEvidenceBasis;
  readonly eliminated: readonly WorkloadItem[];
  readonly introduced: readonly WorkloadItem[];
  readonly transferred: readonly WorkloadItem[];
}
export type WorkloadVerdict = 'ELIGIBLE' | 'NOT_ELIGIBLE' | 'NOT_ASSESSED';
export interface WorkloadAssessment {
  readonly featureId: string;
  readonly verdict: WorkloadVerdict;
  readonly net: number | null;
  readonly reasons: readonly string[];
  readonly byRole: Readonly<Record<string, number>>;
}

const validItem = (i: WorkloadItem): boolean =>
  i !== null && typeof i === 'object' && (WORKLOAD_ROLES as readonly string[]).includes(i.role) && Number.isFinite(i.stepsPerPeriod) && i.stepsPerPeriod >= 0 && Number.isInteger(i.stepsPerPeriod) && typeof i.description === 'string' && i.description.length > 0;

export function assessWorkload(entry: WorkloadEntry | undefined | null): WorkloadAssessment {
  const id = entry && typeof entry.featureId === 'string' ? entry.featureId : '(unknown)';
  const notAssessed = (reason: string): WorkloadAssessment => ({ featureId: id, verdict: 'NOT_ASSESSED', net: null, reasons: [reason], byRole: {} });
  if (!entry || typeof entry !== 'object' || typeof entry.featureId !== 'string' || entry.featureId.length === 0) return notAssessed('MISSING_OR_MALFORMED_ENTRY');
  if (!['MONTH', 'QUARTER', 'YEAR'].includes(entry.period)) return notAssessed('INVALID_PERIOD');
  if (!(EVIDENCE_BASES as readonly string[]).includes(entry.basis)) return notAssessed('INVALID_EVIDENCE_BASIS');
  for (const list of [entry.eliminated, entry.introduced, entry.transferred]) {
    if (!Array.isArray(list) || !list.every(validItem)) return notAssessed('INVALID_WORKLOAD_ITEM');
  }
  const sum = (l: readonly WorkloadItem[]): number => l.reduce((a, i) => a + i.stepsPerPeriod, 0);
  const net = sum(entry.eliminated) - sum(entry.introduced);
  const byRole: Record<string, number> = {};
  for (const i of entry.eliminated) byRole[i.role] = (byRole[i.role] ?? 0) + i.stepsPerPeriod;
  for (const i of entry.introduced) byRole[i.role] = (byRole[i.role] ?? 0) - i.stepsPerPeriod;
  const reasons: string[] = [];
  if (net <= 0) reasons.push('NET_NOT_POSITIVE');
  if (entry.basis === 'ESTIMATED') reasons.push('EVIDENCE_BASIS_ESTIMATED_ONLY');
  const forbidden = entry.introduced.filter((i) => (FORBIDDEN_NEW_TASK_KINDS as readonly string[]).includes(i.kind ?? ''));
  if (forbidden.length > 0) reasons.push(`FORBIDDEN_NEW_TASK:${[...new Set(forbidden.map((i) => i.kind))].sort().join(',')}`);
  return { featureId: id, verdict: reasons.length === 0 ? 'ELIGIBLE' : 'NOT_ELIGIBLE', net, reasons, byRole };
}

/** Release gate over a set of entries and the features that claim to reduce workload: a claiming feature without an entry is NOT_ASSESSED. */
export function workloadGate(claimingFeatureIds: readonly string[], entries: readonly WorkloadEntry[]): { readonly pass: boolean; readonly assessments: readonly WorkloadAssessment[] } {
  const byId = new Map<string, WorkloadEntry>();
  const dup = new Set<string>();
  for (const e of entries) { if (byId.has(e.featureId)) dup.add(e.featureId); byId.set(e.featureId, e); }
  const assessments = [...claimingFeatureIds].sort().map((f) => (dup.has(f) ? { featureId: f, verdict: 'NOT_ASSESSED' as const, net: null, reasons: ['DUPLICATE_ENTRY'], byRole: {} } : assessWorkload(byId.get(f))));
  return { pass: assessments.length > 0 && assessments.every((a) => a.verdict === 'ELIGIBLE'), assessments };
}
