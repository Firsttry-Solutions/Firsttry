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

// =====================================================================================================================================================
// V2 (R70 task C): duration-based, evidence-bound assessment. Human-step counts above are SUPPLEMENTARY and never sufficient; the release gate is
// `workloadGateV2`. Everything is normalised to ACTIVE HUMAN SECONDS PER YEAR so ten 30-second tasks can never outweigh two 20-minute tasks.
//   - every task has a unique taskId, a validated classification (no free text, no OTHER), a role, active seconds per occurrence and a frequency;
//   - evidence is a list of artefact references {id, class, sha256} that must exist in the caller's artefact registry with the SAME hash: a self-declared
//     "measured" label, a missing artefact or a mismatching hash is NOT_ASSESSED. SYNTHETIC evidence (test world) can make a feature SYNTHETIC_ONLY: engineering
//     progress, never a customer-savings claim. ELIGIBLE needs HOSTED or CUSTOMER evidence. COMPARATIVE evidence is required for any comparative claim;
//   - a benchmark carries reproducible provenance (id, 40-hex commit, method, >= 3 runs);
//   - control coverage must be equivalent or improved (after >= before); a reduction is NOT_ELIGIBLE: workload is never "saved" by evaluating less;
//   - work FirstTry introduces counts against it; legitimate corrective work for a previously UNDISCOVERED deficiency (origin CORRECTIVE_PREVIOUSLY_UNDISCOVERED with a
//     findingRef) is reported separately and not counted as introduced; without a findingRef it counts as introduced (no classification bypass);
//   - work moved between roles is declared with from/to and never reduces the total; the same taskId in two lists is a duplicate (no double counting);
//   - infrastructure and safety changes are NOT_APPLICABLE only through the feature inventory with a stated reason; omitted customer-facing features fail the gate;
//   - no function throws on malformed input: it returns NOT_ASSESSED with a reason. Customers never maintain a ledger: a task of kind CUSTOMER_MAINTAINED_LEDGER blocks.
// =====================================================================================================================================================
export const TASK_CLASSES = ['ONE_TIME_ONBOARDING', 'TRAINING', 'RECURRING_ADMINISTRATION', 'MAINTENANCE', 'TROUBLESHOOTING_RECOVERY', 'ALERT_INVESTIGATION', 'FALSE_POSITIVE_HANDLING', 'REVIEW', 'EVIDENCE_ASSEMBLY', 'INTEGRATION_OVERHEAD'] as const;
export type TaskClass = (typeof TASK_CLASSES)[number];
export const EVIDENCE_CLASSES = ['SYNTHETIC', 'HOSTED', 'CUSTOMER', 'COMPARATIVE'] as const;
export type EvidenceClass = (typeof EVIDENCE_CLASSES)[number];
export const TASK_PERIODS = ['ONCE', 'MONTH', 'QUARTER', 'YEAR'] as const;
export type TaskPeriod = (typeof TASK_PERIODS)[number];
export const FORBIDDEN_V2_KINDS = [...FORBIDDEN_NEW_TASK_KINDS, 'CUSTOMER_MAINTAINED_LEDGER'] as const;
const PER_YEAR: Readonly<Record<TaskPeriod, number>> = { ONCE: 1, MONTH: 12, QUARTER: 4, YEAR: 1 };
const ONCE_CLASSES: readonly string[] = ['ONE_TIME_ONBOARDING', 'TRAINING'];

export interface EvidenceRef { readonly id: string; readonly evidenceClass: EvidenceClass; readonly sha256: string }
export interface BenchmarkProvenance { readonly benchmarkId: string; readonly commit: string; readonly method: string; readonly runs: number }
export interface TaskV2 {
  readonly taskId: string; readonly classification: TaskClass; readonly role: WorkloadRole; readonly activeSeconds: number; readonly occurrences: number; readonly period: TaskPeriod;
  readonly description: string; readonly origin?: 'FIRSTTRY_INTRODUCED' | 'CORRECTIVE_PREVIOUSLY_UNDISCOVERED'; readonly findingRef?: string; readonly kind?: string;
}
export interface TransferredTask { readonly task: TaskV2; readonly fromRole: WorkloadRole; readonly toRole: WorkloadRole }
export interface WorkloadEntryV2 {
  readonly featureId: string; readonly eliminated: readonly TaskV2[]; readonly introduced: readonly TaskV2[]; readonly transferred: readonly TransferredTask[];
  readonly controlCoverage: { readonly before: number; readonly after: number; readonly unit: string };
  readonly evidence: readonly EvidenceRef[]; readonly benchmark: BenchmarkProvenance;
}
export type WorkloadVerdictV2 = 'ELIGIBLE' | 'SYNTHETIC_ONLY' | 'NOT_ELIGIBLE' | 'NOT_ASSESSED';
export interface WorkloadAssessmentV2 {
  readonly featureId: string; readonly verdict: WorkloadVerdictV2; readonly netSecondsPerYear: number | null; readonly eliminatedSecondsPerYear: number | null; readonly introducedSecondsPerYear: number | null;
  readonly correctiveSecondsPerYear: number | null; readonly transferredSecondsPerYear: number | null; readonly bySecondsPerYearRole: Readonly<Record<string, number>>;
  readonly comparativeEvidence: boolean; readonly reasons: readonly string[];
}
export type ArtefactRegistry = ReadonlyMap<string, string>;

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const isId = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/.test(x);
const isHex = (x: unknown, n: number): x is string => typeof x === 'string' && new RegExp(`^[0-9a-f]{${n}}$`).test(x);
const posInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0;

function validTask(t: unknown): string | null {
  if (!isObj(t)) return 'TASK_NOT_AN_OBJECT';
  if (!isId(t.taskId)) return 'TASK_ID_INVALID';
  if (!(TASK_CLASSES as readonly unknown[]).includes(t.classification)) return 'TASK_CLASSIFICATION_INVALID';
  if (!(WORKLOAD_ROLES as readonly unknown[]).includes(t.role)) return 'TASK_ROLE_INVALID';
  if (!posInt(t.activeSeconds) || (t.activeSeconds as number) > 86_400 * 30) return 'TASK_DURATION_INVALID';
  if (!posInt(t.occurrences) || (t.occurrences as number) > 1_000_000) return 'TASK_FREQUENCY_INVALID';
  if (!(TASK_PERIODS as readonly unknown[]).includes(t.period)) return 'TASK_PERIOD_INVALID';
  if (t.period === 'ONCE' && !ONCE_CLASSES.includes(t.classification as string)) return 'INCOMPARABLE_PERIOD';
  if (t.period === 'ONCE' && t.occurrences !== 1) return 'INCOMPARABLE_PERIOD';
  if (typeof t.description !== 'string' || t.description.length === 0) return 'TASK_DESCRIPTION_MISSING';
  if (t.origin !== undefined && t.origin !== 'FIRSTTRY_INTRODUCED' && t.origin !== 'CORRECTIVE_PREVIOUSLY_UNDISCOVERED') return 'TASK_ORIGIN_INVALID';
  return null;
}
const secondsPerYear = (t: TaskV2): number => t.activeSeconds * t.occurrences * PER_YEAR[t.period];

export function assessWorkloadV2(entry: unknown, registry: ArtefactRegistry): WorkloadAssessmentV2 {
  const fid = isObj(entry) && typeof entry.featureId === 'string' ? entry.featureId : '(unknown)';
  const na = (reason: string): WorkloadAssessmentV2 => ({ featureId: fid, verdict: 'NOT_ASSESSED', netSecondsPerYear: null, eliminatedSecondsPerYear: null, introducedSecondsPerYear: null, correctiveSecondsPerYear: null, transferredSecondsPerYear: null, bySecondsPerYearRole: {}, comparativeEvidence: false, reasons: [reason] });
  try {
    if (!isObj(entry) || !isId(entry.featureId)) return na('MISSING_OR_MALFORMED_ENTRY');
    if (!(registry instanceof Map)) return na('ARTEFACT_REGISTRY_MISSING');
    const e = entry as unknown as WorkloadEntryV2;
    if (!Array.isArray(e.eliminated) || !Array.isArray(e.introduced) || !Array.isArray(e.transferred)) return na('TASK_LISTS_INVALID');
    const all: TaskV2[] = [...e.eliminated, ...e.introduced, ...e.transferred.map((x) => (isObj(x) ? (x.task as TaskV2) : (x as never)))];
    for (const t of all) { const bad = validTask(t); if (bad) return na(bad); }
    for (const x of e.transferred) {
      if (!isObj(x) || !(WORKLOAD_ROLES as readonly unknown[]).includes(x.fromRole) || !(WORKLOAD_ROLES as readonly unknown[]).includes(x.toRole) || x.fromRole === x.toRole) return na('TRANSFER_ROLES_INVALID');
    }
    const ids = all.map((t) => t.taskId);
    if (new Set(ids).size !== ids.length) return na('DUPLICATE_TASK_IDENTITY');
    // control coverage
    const cc = e.controlCoverage;
    if (!isObj(cc) || !Number.isFinite(cc.before) || !Number.isFinite(cc.after) || (cc.before as number) < 0 || (cc.after as number) < 0 || typeof cc.unit !== 'string' || cc.unit.length === 0) return na('CONTROL_COVERAGE_INVALID');
    // benchmark provenance
    const b = e.benchmark;
    if (!isObj(b) || !isId(b.benchmarkId) || !isHex(b.commit, 40) || typeof b.method !== 'string' || b.method.length < 10 || !Number.isInteger(b.runs) || (b.runs as number) < 3) return na('BENCHMARK_PROVENANCE_INVALID');
    // evidence artefacts must exist in the registry with the same hash
    if (!Array.isArray(e.evidence) || e.evidence.length === 0) return na('EVIDENCE_MISSING');
    const classes = new Set<string>();
    for (const r of e.evidence) {
      if (!isObj(r) || !isId(r.id) || !isHex(r.sha256, 64) || !(EVIDENCE_CLASSES as readonly unknown[]).includes(r.evidenceClass)) return na('EVIDENCE_REFERENCE_INVALID');
      const known = registry.get(r.id as string);
      if (known === undefined) return na(`EVIDENCE_ARTEFACT_NOT_FOUND:${r.id}`);
      if (known !== r.sha256) return na(`EVIDENCE_HASH_MISMATCH:${r.id}`);
      classes.add(r.evidenceClass as string);
    }
    // arithmetic
    const eliminated = e.eliminated.reduce((a, t) => a + secondsPerYear(t), 0);
    let introduced = 0, corrective = 0;
    for (const t of e.introduced) {
      const s = secondsPerYear(t);
      if (t.origin === 'CORRECTIVE_PREVIOUSLY_UNDISCOVERED' && typeof t.findingRef === 'string' && t.findingRef.length >= 3) corrective += s; else introduced += s;
    }
    const transferred = e.transferred.reduce((a, x) => a + secondsPerYear(x.task), 0);
    const byRole: Record<string, number> = {};
    for (const t of e.eliminated) byRole[t.role] = (byRole[t.role] ?? 0) + secondsPerYear(t);
    for (const t of e.introduced) if (!(t.origin === 'CORRECTIVE_PREVIOUSLY_UNDISCOVERED' && typeof t.findingRef === 'string' && t.findingRef.length >= 3)) byRole[t.role] = (byRole[t.role] ?? 0) - secondsPerYear(t);
    for (const x of e.transferred) { byRole[x.fromRole] = (byRole[x.fromRole] ?? 0) + secondsPerYear(x.task); byRole[x.toRole] = (byRole[x.toRole] ?? 0) - secondsPerYear(x.task); }
    const net = eliminated - introduced;
    const reasons: string[] = [];
    if (net <= 0) reasons.push('NET_NOT_POSITIVE');
    if ((cc.after as number) < (cc.before as number)) reasons.push('CONTROL_COVERAGE_DEGRADED');
    const forbidden = [...e.introduced, ...e.transferred.map((x) => x.task)].filter((t) => (FORBIDDEN_V2_KINDS as readonly string[]).includes(t.kind ?? ''));
    if (forbidden.length > 0) reasons.push(`FORBIDDEN_NEW_TASK:${[...new Set(forbidden.map((t) => t.kind))].sort().join(',')}`);
    const real = classes.has('HOSTED') || classes.has('CUSTOMER');
    let verdict: WorkloadVerdictV2 = reasons.length > 0 ? 'NOT_ELIGIBLE' : real ? 'ELIGIBLE' : 'SYNTHETIC_ONLY';
    if (verdict === 'SYNTHETIC_ONLY') reasons.push('NO_HOSTED_OR_CUSTOMER_EVIDENCE');
    return { featureId: e.featureId, verdict, netSecondsPerYear: net, eliminatedSecondsPerYear: eliminated, introducedSecondsPerYear: introduced, correctiveSecondsPerYear: corrective, transferredSecondsPerYear: transferred, bySecondsPerYearRole: byRole, comparativeEvidence: classes.has('COMPARATIVE'), reasons };
  } catch (err) {
    return na('MALFORMED_INPUT');
  }
}

export interface FeatureInventoryItem { readonly featureId: string; readonly kind: 'CUSTOMER_FEATURE' | 'INFRASTRUCTURE' | 'SAFETY'; readonly notApplicableReason?: string }
export function workloadGateV2(inventory: readonly FeatureInventoryItem[], entries: readonly unknown[], registry: ArtefactRegistry): { readonly pass: boolean; readonly assessments: readonly WorkloadAssessmentV2[]; readonly problems: readonly string[] } {
  const problems: string[] = []; const assessments: WorkloadAssessmentV2[] = [];
  try {
    if (!Array.isArray(inventory) || inventory.length === 0) return { pass: false, assessments, problems: ['FEATURE_INVENTORY_MISSING'] };
    const invIds = new Set<string>();
    for (const f of inventory) {
      if (!isObj(f) || !isId(f.featureId) || !['CUSTOMER_FEATURE', 'INFRASTRUCTURE', 'SAFETY'].includes(f.kind as string)) { problems.push('INVENTORY_ITEM_INVALID'); continue; }
      if (invIds.has(f.featureId as string)) problems.push(`INVENTORY_DUPLICATE:${f.featureId}`);
      invIds.add(f.featureId as string);
    }
    const byId = new Map<string, unknown[]>();
    for (const e of Array.isArray(entries) ? entries : []) { const id = isObj(e) && typeof e.featureId === 'string' ? e.featureId : '(malformed)'; byId.set(id, [...(byId.get(id) ?? []), e]); }
    for (const id of byId.keys()) if (!invIds.has(id)) problems.push(`ENTRY_FOR_UNKNOWN_FEATURE:${id}`);
    let customerFeatures = 0;
    for (const f of [...inventory].filter(isObj).sort((a, b) => String(a.featureId).localeCompare(String(b.featureId)))) {
      const id = f.featureId as string; const list = byId.get(id) ?? [];
      if (f.kind !== 'CUSTOMER_FEATURE') {
        if (typeof f.notApplicableReason !== 'string' || f.notApplicableReason.length < 20) problems.push(`NOT_APPLICABLE_REASON_MISSING:${id}`);
        continue;   // infrastructure and safety changes are explicitly NOT_APPLICABLE, never counted as savings
      }
      customerFeatures++;
      if (list.length === 0) { problems.push(`FEATURE_OMITTED:${id}`); assessments.push({ ...assessWorkloadV2(undefined, registry), featureId: id, reasons: ['FEATURE_OMITTED'] }); continue; }
      if (list.length > 1) { problems.push(`DUPLICATE_ENTRY:${id}`); assessments.push({ ...assessWorkloadV2(undefined, registry), featureId: id, reasons: ['DUPLICATE_ENTRY'] }); continue; }
      const a = assessWorkloadV2(list[0], registry); assessments.push(a);
      if (a.verdict !== 'ELIGIBLE') problems.push(`NOT_ELIGIBLE:${id}:${a.verdict}`);
    }
    return { pass: problems.length === 0 && customerFeatures > 0, assessments, problems: problems.sort() };
  } catch {
    return { pass: false, assessments, problems: [...problems, 'MALFORMED_INPUT'] };
  }
}
