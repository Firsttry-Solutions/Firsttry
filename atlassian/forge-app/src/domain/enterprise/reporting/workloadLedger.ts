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
// V2 (R70 task C, hardened R71): duration-based and bound to TRUSTED artefacts. Human-step counts above are SUPPLEMENTARY and never sufficient; the release gate is
// `workloadGateV2`. Everything is normalised to ACTIVE HUMAN SECONDS PER YEAR so ten 30-second tasks can never outweigh two 20-minute tasks.
//   - ARTEFACT BYTES: evidence is an artefact id + sha256 that must exist in the caller's store; the hash is RECOMPUTED from the stored bytes (an injected sha256, the
//     domain stays platform-free): a declared hash, a registry-only hash entry or modified bytes never pass;
//   - TRUSTED METADATA: the evidence class, the tested source commit and the observed tasks come from the STORED artefact's metadata (written by the collector), never from
//     the entry. An entry cannot call its own evidence HOSTED or CUSTOMER, and cannot name a commit the artefacts were not produced from (benchmark.commit must equal
//     every artefact's sourceCommit and, when the caller supplies it, the commit under assessment);
//   - OBSERVED TASKS: every task in the entry (eliminated, introduced, the receiving side of a transfer) must appear in a referenced artefact's observed tasks with the
//     same kind and the same active seconds: durations and kinds are measured, not declared. `kind` is REQUIRED (NONE or a forbidden kind), never optional;
//   - CORRECTIVE work for a previously undiscovered deficiency is excluded from introduced workload only when its findingRef exists in the caller's finding registry;
//   - CONTROL COVERAGE is a SET of control ids: every control evaluated before must still be evaluated after (a count can be padded; a set cannot lose a member);
//   - TRANSFERS carry the receiving task with its OWN duration in the receiving role; any extra time at the receiving role counts as introduced workload and a cheaper
//     receiving task is NOT credited as savings; work moved between roles never reduces the total;
//   - task identities are unique across ALL features (no double counting), within an entry and across entries;
//   - hosted proof is not customer benefit: HOSTED evidence gives HOSTED_PROVEN (release-eligible, vendor-measured), only CUSTOMER evidence gives ELIGIBLE (claimable);
//     SYNTHETIC alone gives SYNTHETIC_ONLY; COMPARATIVE evidence is tracked separately and is required for any comparative claim;
//   - FIRST YEAR vs STEADY STATE: ONCE tasks (the one-time classes) count in year one only. ELIGIBLE/HOSTED_PROVEN need a positive STEADY-STATE net; the first-year net is
//     reported separately and FIRST_YEAR_NOT_POSITIVE is recorded;
//   - the feature inventory is DERIVED from runtime entry points (manifest functions, scheduled triggers, consumers, resources, resolver keys defined by the shipped
//     modules and the gadget resolver, UI invoke keys) by `deriveFeatureInventory`; an author cannot downgrade an item: only an item whose reachable modules contain no
//     customer-facing module is INFRASTRUCTURE, and a release is NOT_APPLICABLE only when every changed surface is INFRASTRUCTURE;
//   - no function throws on malformed input: it returns NOT_ASSESSED with a reason. Customers never maintain a ledger: kind CUSTOMER_MAINTAINED_LEDGER blocks.
// =====================================================================================================================================================
export const TASK_CLASSES = ['ONE_TIME_ONBOARDING', 'TRAINING', 'RECURRING_ADMINISTRATION', 'MAINTENANCE', 'TROUBLESHOOTING_RECOVERY', 'ALERT_INVESTIGATION', 'FALSE_POSITIVE_HANDLING', 'REVIEW', 'EVIDENCE_ASSEMBLY', 'INTEGRATION_OVERHEAD'] as const;
export type TaskClass = (typeof TASK_CLASSES)[number];
export const EVIDENCE_CLASSES = ['SYNTHETIC', 'HOSTED', 'CUSTOMER', 'COMPARATIVE'] as const;
export type EvidenceClass = (typeof EVIDENCE_CLASSES)[number];
export const TASK_PERIODS = ['ONCE', 'MONTH', 'QUARTER', 'YEAR'] as const;
export type TaskPeriod = (typeof TASK_PERIODS)[number];
export const FORBIDDEN_V2_KINDS = [...FORBIDDEN_NEW_TASK_KINDS, 'CUSTOMER_MAINTAINED_LEDGER'] as const;
export const TASK_KINDS = ['NONE', ...FORBIDDEN_V2_KINDS] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
const PER_YEAR: Readonly<Record<TaskPeriod, number>> = { ONCE: 1, MONTH: 12, QUARTER: 4, YEAR: 1 };
const ONCE_CLASSES: readonly string[] = ['ONE_TIME_ONBOARDING', 'TRAINING'];

export interface TaskV2 {
  readonly taskId: string; readonly classification: TaskClass; readonly kind: TaskKind; readonly role: WorkloadRole; readonly activeSeconds: number; readonly occurrences: number;
  readonly period: TaskPeriod; readonly description: string; readonly origin?: 'FIRSTTRY_INTRODUCED' | 'CORRECTIVE_PREVIOUSLY_UNDISCOVERED'; readonly findingRef?: string;
}
export interface TransferredTask { readonly task: TaskV2; readonly receiving: TaskV2; readonly fromRole: WorkloadRole; readonly toRole: WorkloadRole }
export interface EvidenceRef { readonly id: string; readonly sha256: string }
export interface BenchmarkProvenance { readonly benchmarkId: string; readonly commit: string; readonly method: string; readonly runs: number }
export interface WorkloadEntryV2 {
  readonly featureId: string; readonly eliminated: readonly TaskV2[]; readonly introduced: readonly TaskV2[]; readonly transferred: readonly TransferredTask[];
  readonly controlCoverage: { readonly before: readonly string[]; readonly after: readonly string[] };
  readonly evidence: readonly EvidenceRef[]; readonly benchmark: BenchmarkProvenance;
}
/** Stored artefact: bytes plus metadata written by the trusted collector (never by the entry). */
export interface StoredArtefact {
  readonly bytes: Uint8Array;
  readonly meta: { readonly evidenceClass: EvidenceClass; readonly sourceCommit: string; readonly observedTasks: Readonly<Record<string, { readonly kind: TaskKind; readonly activeSeconds: number }>> };
}
export interface AssessContext {
  readonly store: ReadonlyMap<string, StoredArtefact>;
  readonly sha256Hex: (bytes: Uint8Array) => string;
  /** previously undiscovered findings (finding registry): corrective work may only reference one of these */
  readonly findings: ReadonlySet<string>;
  /** the commit under assessment, when known: benchmark.commit and every artefact sourceCommit must equal it */
  readonly testedCommit?: string;
}
export type WorkloadVerdictV2 = 'ELIGIBLE' | 'HOSTED_PROVEN' | 'SYNTHETIC_ONLY' | 'NOT_ELIGIBLE' | 'NOT_ASSESSED';
export interface WorkloadAssessmentV2 {
  readonly featureId: string; readonly verdict: WorkloadVerdictV2; readonly steadyStateNetSecondsPerYear: number | null; readonly firstYearNetSecondsPerYear: number | null;
  readonly eliminatedSecondsPerYear: number | null; readonly introducedSecondsPerYear: number | null; readonly correctiveSecondsPerYear: number | null;
  readonly transferredSecondsPerYear: number | null; readonly bySecondsPerYearRole: Readonly<Record<string, number>>; readonly comparativeEvidence: boolean; readonly reasons: readonly string[];
}

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const isId = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/.test(x);
const isHex = (x: unknown, n: number): x is string => typeof x === 'string' && new RegExp(`^[0-9a-f]{${n}}$`).test(x);
const posInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0;

function validTask(t: unknown): string | null {
  if (!isObj(t)) return 'TASK_NOT_AN_OBJECT';
  if (!isId(t.taskId)) return 'TASK_ID_INVALID';
  if (!(TASK_CLASSES as readonly unknown[]).includes(t.classification)) return 'TASK_CLASSIFICATION_INVALID';
  if (!(TASK_KINDS as readonly unknown[]).includes(t.kind)) return 'TASK_KIND_INVALID';
  if (!(WORKLOAD_ROLES as readonly unknown[]).includes(t.role)) return 'TASK_ROLE_INVALID';
  if (!posInt(t.activeSeconds) || (t.activeSeconds as number) > 86_400 * 30) return 'TASK_DURATION_INVALID';
  if (!posInt(t.occurrences) || (t.occurrences as number) > 1_000_000) return 'TASK_FREQUENCY_INVALID';
  if (!(TASK_PERIODS as readonly unknown[]).includes(t.period)) return 'TASK_PERIOD_INVALID';
  if (t.period === 'ONCE' && (!ONCE_CLASSES.includes(t.classification as string) || t.occurrences !== 1)) return 'INCOMPARABLE_PERIOD';
  if (typeof t.description !== 'string' || t.description.length === 0) return 'TASK_DESCRIPTION_MISSING';
  if (t.origin !== undefined && t.origin !== 'FIRSTTRY_INTRODUCED' && t.origin !== 'CORRECTIVE_PREVIOUSLY_UNDISCOVERED') return 'TASK_ORIGIN_INVALID';
  return null;
}
const perYear = (t: TaskV2): number => t.activeSeconds * t.occurrences * PER_YEAR[t.period];
const recurringPerYear = (t: TaskV2): number => (t.period === 'ONCE' ? 0 : perYear(t));

export function assessWorkloadV2(entry: unknown, ctx: AssessContext): WorkloadAssessmentV2 {
  const fid = isObj(entry) && typeof entry.featureId === 'string' ? entry.featureId : '(unknown)';
  const na = (reason: string): WorkloadAssessmentV2 => ({ featureId: fid, verdict: 'NOT_ASSESSED', steadyStateNetSecondsPerYear: null, firstYearNetSecondsPerYear: null, eliminatedSecondsPerYear: null, introducedSecondsPerYear: null, correctiveSecondsPerYear: null, transferredSecondsPerYear: null, bySecondsPerYearRole: {}, comparativeEvidence: false, reasons: [reason] });
  try {
    if (!isObj(entry) || !isId(entry.featureId)) return na('MISSING_OR_MALFORMED_ENTRY');
    if (!isObj(ctx) || !(ctx.store instanceof Map) || typeof ctx.sha256Hex !== 'function' || !(ctx.findings instanceof Set)) return na('ASSESS_CONTEXT_INVALID');
    const e = entry as unknown as WorkloadEntryV2;
    if (!Array.isArray(e.eliminated) || !Array.isArray(e.introduced) || !Array.isArray(e.transferred)) return na('TASK_LISTS_INVALID');
    for (const x of e.transferred) if (!isObj(x) || !isObj(x.task) || !isObj(x.receiving)) return na('TRANSFER_INVALID');
    const all: TaskV2[] = [...e.eliminated, ...e.introduced, ...e.transferred.flatMap((x) => [x.task, x.receiving])];
    for (const t of all) { const bad = validTask(t); if (bad) return na(bad); }
    for (const x of e.transferred) {
      if (!(WORKLOAD_ROLES as readonly unknown[]).includes(x.fromRole) || !(WORKLOAD_ROLES as readonly unknown[]).includes(x.toRole) || x.fromRole === x.toRole) return na('TRANSFER_ROLES_INVALID');
      if (x.task.role !== x.fromRole || x.receiving.role !== x.toRole) return na('TRANSFER_TASK_ROLE_MISMATCH');
    }
    const ids = all.map((t) => t.taskId);
    if (new Set(ids).size !== ids.length) return na('DUPLICATE_TASK_IDENTITY');
    // control coverage: a set of control ids that may only grow
    const cc = e.controlCoverage;
    if (!isObj(cc) || !Array.isArray(cc.before) || !Array.isArray(cc.after) || cc.before.length === 0 || ![...(cc.before as unknown[]), ...(cc.after as unknown[])].every((x) => isId(x))) return na('CONTROL_COVERAGE_INVALID');
    if (new Set(cc.before).size !== cc.before.length || new Set(cc.after).size !== cc.after.length) return na('CONTROL_COVERAGE_INVALID');
    // benchmark provenance
    const b = e.benchmark;
    if (!isObj(b) || !isId(b.benchmarkId) || !isHex(b.commit, 40) || typeof b.method !== 'string' || b.method.length < 10 || !Number.isInteger(b.runs) || (b.runs as number) < 3) return na('BENCHMARK_PROVENANCE_INVALID');
    if (ctx.testedCommit !== undefined && b.commit !== ctx.testedCommit) return na('BENCHMARK_COMMIT_NOT_THE_TESTED_SOURCE');
    // evidence: stored artefacts, bytes re-hashed, metadata trusted from the store
    if (!Array.isArray(e.evidence) || e.evidence.length === 0) return na('EVIDENCE_MISSING');
    const classes = new Set<string>(); const observed = new Map<string, { kind: string; activeSeconds: number }>();
    for (const r of e.evidence) {
      if (!isObj(r) || !isId(r.id) || !isHex(r.sha256, 64)) return na('EVIDENCE_REFERENCE_INVALID');
      const art = ctx.store.get(r.id as string);
      if (!art) return na(`EVIDENCE_ARTEFACT_NOT_FOUND:${r.id}`);
      if (!(art.bytes instanceof Uint8Array) || art.bytes.length === 0) return na(`EVIDENCE_ARTEFACT_EMPTY:${r.id}`);
      if (ctx.sha256Hex(art.bytes) !== r.sha256) return na(`EVIDENCE_BYTES_DO_NOT_MATCH_HASH:${r.id}`);
      const m = art.meta;
      if (!isObj(m) || !(EVIDENCE_CLASSES as readonly unknown[]).includes(m.evidenceClass) || !isHex(m.sourceCommit, 40) || !isObj(m.observedTasks)) return na(`EVIDENCE_METADATA_INVALID:${r.id}`);
      if (m.sourceCommit !== b.commit) return na(`EVIDENCE_NOT_FROM_THE_BENCHMARK_COMMIT:${r.id}`);
      classes.add(m.evidenceClass as string);
      for (const [tid, o] of Object.entries(m.observedTasks)) observed.set(tid, o as { kind: string; activeSeconds: number });
    }
    for (const t of all) {
      const o = observed.get(t.taskId);
      if (!o) return na(`TASK_NOT_OBSERVED:${t.taskId}`);
      if (o.kind !== t.kind || o.activeSeconds !== t.activeSeconds) return na(`TASK_DIFFERS_FROM_OBSERVATION:${t.taskId}`);
    }
    // arithmetic (seconds per year); steady state excludes ONCE tasks
    const corrective = (t: TaskV2): boolean => t.origin === 'CORRECTIVE_PREVIOUSLY_UNDISCOVERED' && typeof t.findingRef === 'string' && ctx.findings.has(t.findingRef);
    const transferExtra = e.transferred.map((x) => Math.max(0, perYear(x.receiving) - perYear(x.task)));
    const transferExtraRecurring = e.transferred.map((x) => Math.max(0, recurringPerYear(x.receiving) - recurringPerYear(x.task)));
    const eliminated = e.eliminated.reduce((a, t) => a + perYear(t), 0);
    const eliminatedSteady = e.eliminated.reduce((a, t) => a + recurringPerYear(t), 0);
    let introduced = 0, introducedSteady = 0, correctiveSec = 0;
    for (const t of e.introduced) { if (corrective(t)) correctiveSec += perYear(t); else { introduced += perYear(t); introducedSteady += recurringPerYear(t); } }
    introduced += transferExtra.reduce((a, v) => a + v, 0); introducedSteady += transferExtraRecurring.reduce((a, v) => a + v, 0);
    const transferred = e.transferred.reduce((a, x) => a + perYear(x.task), 0);
    const byRole: Record<string, number> = {};
    for (const t of e.eliminated) byRole[t.role] = (byRole[t.role] ?? 0) + perYear(t);
    for (const t of e.introduced) if (!corrective(t)) byRole[t.role] = (byRole[t.role] ?? 0) - perYear(t);
    for (const x of e.transferred) { byRole[x.fromRole] = (byRole[x.fromRole] ?? 0) + perYear(x.task); byRole[x.toRole] = (byRole[x.toRole] ?? 0) - perYear(x.receiving); }
    const firstYearNet = eliminated - introduced; const steadyNet = eliminatedSteady - introducedSteady;
    const reasons: string[] = [];
    if (steadyNet <= 0) reasons.push('STEADY_STATE_NET_NOT_POSITIVE');
    if (firstYearNet <= 0) reasons.push('FIRST_YEAR_NOT_POSITIVE');
    if ((cc.before as string[]).some((c) => !(cc.after as string[]).includes(c))) reasons.push('CONTROL_COVERAGE_DEGRADED');
    const forbidden = [...e.introduced, ...e.transferred.map((x) => x.receiving)].filter((t) => (FORBIDDEN_V2_KINDS as readonly string[]).includes(t.kind));
    if (forbidden.length > 0) reasons.push(`FORBIDDEN_NEW_TASK:${[...new Set(forbidden.map((t) => t.kind))].sort().join(',')}`);
    const blocking = reasons.filter((r) => r !== 'FIRST_YEAR_NOT_POSITIVE');
    let verdict: WorkloadVerdictV2;
    if (blocking.length > 0) verdict = 'NOT_ELIGIBLE';
    else if (classes.has('CUSTOMER')) verdict = 'ELIGIBLE';
    else if (classes.has('HOSTED')) verdict = 'HOSTED_PROVEN';
    else { verdict = 'SYNTHETIC_ONLY'; reasons.push('NO_HOSTED_OR_CUSTOMER_EVIDENCE'); }
    if (verdict === 'HOSTED_PROVEN') reasons.push('HOSTED_PROOF_IS_NOT_CUSTOMER_BENEFIT');
    return { featureId: e.featureId, verdict, steadyStateNetSecondsPerYear: steadyNet, firstYearNetSecondsPerYear: firstYearNet, eliminatedSecondsPerYear: eliminated, introducedSecondsPerYear: introduced, correctiveSecondsPerYear: correctiveSec, transferredSecondsPerYear: transferred, bySecondsPerYearRole: byRole, comparativeEvidence: classes.has('COMPARATIVE'), reasons };
  } catch {
    return na('MALFORMED_INPUT');
  }
}

// ---- feature inventory derived from runtime entry points -------------------------------------------------------------------------------------------
export type SurfaceKind = 'MANIFEST_FUNCTION' | 'SCHEDULED_TRIGGER' | 'CONSUMER' | 'UI_RESOURCE' | 'RESOLVER_KEY' | 'UI_INVOKE_KEY';
export interface InventoryInput {
  readonly functions: ReadonlyArray<{ readonly key: string; readonly reachableModules: readonly string[] }>;
  readonly scheduledTriggers: ReadonlyArray<{ readonly key: string; readonly functionKey: string }>;
  readonly consumers: ReadonlyArray<{ readonly key: string; readonly functionKey: string }>;
  readonly resources: readonly string[];
  readonly resolverKeys: readonly string[];
  readonly uiInvokeKeys: readonly string[];
  /** module path prefixes whose presence in a surface's reachable graph makes it customer-facing (reporting, campaigns, decisions, views...) */
  readonly customerFacingModulePrefixes: readonly string[];
}
export interface DerivedFeature { readonly featureId: string; readonly surface: SurfaceKind; readonly kind: 'CUSTOMER_FEATURE' | 'INFRASTRUCTURE'; readonly derivation: string }
export function deriveFeatureInventory(input: InventoryInput): readonly DerivedFeature[] {
  const out: DerivedFeature[] = [];
  const customerGraph = (mods: readonly string[]): boolean => mods.some((m) => input.customerFacingModulePrefixes.some((p) => m.startsWith(p)));
  const fnGraph = new Map(input.functions.map((f) => [f.key, f.reachableModules] as const));
  const infraOrCustomer = (functionKey: string): 'CUSTOMER_FEATURE' | 'INFRASTRUCTURE' => (customerGraph(fnGraph.get(functionKey) ?? ['(unknown graph)']) || !fnGraph.has(functionKey) ? 'CUSTOMER_FEATURE' : 'INFRASTRUCTURE');
  for (const f of input.functions) out.push({ featureId: `function:${f.key}`, surface: 'MANIFEST_FUNCTION', kind: customerGraph(f.reachableModules) ? 'CUSTOMER_FEATURE' : 'INFRASTRUCTURE', derivation: customerGraph(f.reachableModules) ? 'reachable graph contains a customer-facing module' : 'reachable graph contains no customer-facing module' });
  for (const t of input.scheduledTriggers) out.push({ featureId: `scheduled:${t.key}`, surface: 'SCHEDULED_TRIGGER', kind: infraOrCustomer(t.functionKey), derivation: `function ${t.functionKey} reachable graph` });
  for (const c of input.consumers) out.push({ featureId: `consumer:${c.key}`, surface: 'CONSUMER', kind: infraOrCustomer(c.functionKey), derivation: `function ${c.functionKey} reachable graph` });
  for (const r of input.resources) out.push({ featureId: `ui:${r}`, surface: 'UI_RESOURCE', kind: 'CUSTOMER_FEATURE', derivation: 'a UI resource is customer-facing by definition' });
  for (const k of input.resolverKeys) out.push({ featureId: `resolver:${k}`, surface: 'RESOLVER_KEY', kind: 'CUSTOMER_FEATURE', derivation: 'a defined resolver key is callable by the customer UI' });
  for (const k of input.uiInvokeKeys) out.push({ featureId: `uiinvoke:${k}`, surface: 'UI_INVOKE_KEY', kind: 'CUSTOMER_FEATURE', derivation: 'invoked by the customer UI' });
  const seen = new Set<string>(); return out.filter((f) => (seen.has(f.featureId) ? false : (seen.add(f.featureId), true))).sort((a, b) => a.featureId.localeCompare(b.featureId));
}

/**
 * Release gate. `inventory` must come from `deriveFeatureInventory` (the gate rejects author-edited items by re-checking them against `derived`). `changedSurfaces`
 * (feature ids touched by the release) decides applicability: a release is NOT_APPLICABLE only if every changed surface is derived INFRASTRUCTURE; otherwise the changed
 * customer features (all customer features when `changedSurfaces` is omitted) need an entry that is at least HOSTED_PROVEN. `claimable` lists the ELIGIBLE (customer
 * evidenced) features: the only ones a savings statement may mention. Task identities must be unique across ALL entries.
 */
export function workloadGateV2(derived: readonly DerivedFeature[], entries: readonly unknown[], ctx: AssessContext, changedSurfaces?: readonly string[]): { readonly pass: boolean; readonly applicable: boolean; readonly assessments: readonly WorkloadAssessmentV2[]; readonly claimable: readonly string[]; readonly problems: readonly string[] } {
  const problems: string[] = []; const assessments: WorkloadAssessmentV2[] = [];
  const fail = (extra: string): { pass: boolean; applicable: boolean; assessments: readonly WorkloadAssessmentV2[]; claimable: readonly string[]; problems: readonly string[] } => ({ pass: false, applicable: true, assessments, claimable: [], problems: [...problems, extra].sort() });
  try {
    if (!Array.isArray(derived) || derived.length === 0) return fail('FEATURE_INVENTORY_MISSING');
    const byFeature = new Map<string, DerivedFeature>();
    for (const f of derived) { if (!isObj(f) || !isId(f.featureId) || (f.kind !== 'CUSTOMER_FEATURE' && f.kind !== 'INFRASTRUCTURE')) return fail('INVENTORY_ITEM_INVALID'); if (byFeature.has(f.featureId)) problems.push(`INVENTORY_DUPLICATE:${f.featureId}`); byFeature.set(f.featureId, f as unknown as DerivedFeature); }
    let scope = [...byFeature.keys()];
    if (changedSurfaces !== undefined) {
      for (const c of changedSurfaces) if (!byFeature.has(c)) problems.push(`CHANGED_SURFACE_NOT_IN_INVENTORY:${c}`);
      scope = changedSurfaces.filter((c) => byFeature.has(c));
      if (problems.length === 0 && scope.length > 0 && scope.every((c) => byFeature.get(c)!.kind === 'INFRASTRUCTURE')) return { pass: true, applicable: false, assessments, claimable: [], problems: [] };
    }
    const entryList = Array.isArray(entries) ? entries : [];
    const byId = new Map<string, unknown[]>();
    for (const e of entryList) { const id = isObj(e) && typeof e.featureId === 'string' ? e.featureId : '(malformed)'; byId.set(id, [...(byId.get(id) ?? []), e]); }
    for (const id of byId.keys()) if (!byFeature.has(id)) problems.push(`ENTRY_FOR_UNKNOWN_FEATURE:${id}`);
    // global task identity: no task counted in two features
    const taskOwner = new Map<string, string>();
    for (const e of entryList) {
      if (!isObj(e) || typeof e.featureId !== 'string') continue;
      const lists = [e.eliminated, e.introduced].filter(Array.isArray) as unknown[][]; const tr = Array.isArray(e.transferred) ? (e.transferred as unknown[]) : [];
      const tasks = [...lists.flat(), ...tr.flatMap((x) => (isObj(x) ? [x.task, x.receiving] : []))];
      for (const t of tasks) if (isObj(t) && typeof t.taskId === 'string') { const prev = taskOwner.get(t.taskId); if (prev !== undefined && prev !== e.featureId) problems.push(`TASK_COUNTED_IN_TWO_FEATURES:${t.taskId}`); else taskOwner.set(t.taskId, e.featureId); }
    }
    const claimable: string[] = []; let customer = 0;
    for (const id of [...scope].sort()) {
      const f = byFeature.get(id)!;
      if (f.kind !== 'CUSTOMER_FEATURE') continue;
      customer++;
      const list = byId.get(id) ?? [];
      if (list.length === 0) { problems.push(`FEATURE_OMITTED:${id}`); continue; }
      if (list.length > 1) { problems.push(`DUPLICATE_ENTRY:${id}`); continue; }
      const a = assessWorkloadV2(list[0], ctx); assessments.push(a);
      if (a.verdict === 'ELIGIBLE') claimable.push(id);
      if (a.verdict !== 'ELIGIBLE' && a.verdict !== 'HOSTED_PROVEN') problems.push(`NOT_RELEASE_ELIGIBLE:${id}:${a.verdict}`);
    }
    return { pass: problems.length === 0 && customer > 0, applicable: true, assessments, claimable, problems: [...new Set(problems)].sort() };
  } catch {
    return fail('MALFORMED_INPUT');
  }
}
