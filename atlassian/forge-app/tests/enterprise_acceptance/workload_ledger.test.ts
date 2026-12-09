import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import YAML from 'yaml';
import { ENTERPRISE_MODULES } from '../../src/resolvers/enterprise/modules';
import { enterpriseClassificationRows } from '../../src/resolvers/enterprise/registry';
import { assessWorkload, workloadGate, assessWorkloadV2, workloadGateV2, deriveFeatureInventory, type WorkloadEntry, type WorkloadEntryV2, type TaskV2, type AssessContext, type StoredArtefact, type DerivedFeature } from '../../src/domain/enterprise/reporting/workloadLedger';

const item = (role: any, n: number, description = 'x', kind?: string) => ({ role, stepsPerPeriod: n, description, kind });
const base = (o: Partial<WorkloadEntry> = {}): WorkloadEntry => ({ featureId: 'F1', period: 'QUARTER', basis: 'MEASURED_TEST_WORLD', eliminated: [item('AUDITOR', 10)], introduced: [item('ADMINISTRATOR', 2)], transferred: [], ...o });

describe('workload ledger (R69 release gate)', () => {
  it('is eligible only with positive net and a measured basis', () => {
    const a = assessWorkload(base());
    expect(a.verdict).toBe('ELIGIBLE');
    expect(a.net).toBe(8);
    expect(a.byRole).toEqual({ AUDITOR: 10, ADMINISTRATOR: -2 });
  });
  it('never counts transferred work as eliminated', () => {
    const a = assessWorkload(base({ eliminated: [item('AUDITOR', 3)], introduced: [], transferred: [item('ADMINISTRATOR', 50)] }));
    expect(a.net).toBe(3);
  });
  it('rejects non-positive net', () => {
    expect(assessWorkload(base({ eliminated: [item('AUDITOR', 2)], introduced: [item('SECURITY', 2)] })).reasons).toContain('NET_NOT_POSITIVE');
    expect(assessWorkload(base({ eliminated: [], introduced: [] })).verdict).toBe('NOT_ELIGIBLE');
  });
  it('an ESTIMATED basis is a hypothesis and can never be eligible', () => {
    const a = assessWorkload(base({ basis: 'ESTIMATED' }));
    expect(a.verdict).toBe('NOT_ELIGIBLE');
    expect(a.reasons).toContain('EVIDENCE_BASIS_ESTIMATED_ONLY');
  });
  it.each(['DUPLICATE_DATA_ENTRY', 'MANDATORY_ROUTINE_REVIEW', 'UNNECESSARY_APPROVAL', 'REPEATED_EVIDENCE_UPLOAD', 'UNNECESSARY_NOTIFICATION', 'REDUNDANT_REMEDIATION_TASK'])('a feature introducing %s is not eligible even with positive net', (kind) => {
    const a = assessWorkload(base({ introduced: [item('ADMINISTRATOR', 1, 'new', kind)] }));
    expect(a.verdict).toBe('NOT_ELIGIBLE');
    expect(a.reasons.some((r) => r.startsWith('FORBIDDEN_NEW_TASK:'))).toBe(true);
  });
  it('fails closed on missing or malformed entries (unknown is never zero)', () => {
    expect(assessWorkload(undefined).verdict).toBe('NOT_ASSESSED');
    expect(assessWorkload(null).net).toBeNull();
    expect(assessWorkload({ ...base(), basis: 'GUESS' as any }).verdict).toBe('NOT_ASSESSED');
    expect(assessWorkload({ ...base(), period: 'DAY' as any }).verdict).toBe('NOT_ASSESSED');
    expect(assessWorkload(base({ eliminated: [item('AUDITOR', -1)] })).verdict).toBe('NOT_ASSESSED');
    expect(assessWorkload(base({ eliminated: [item('AUDITOR', 1.5)] })).verdict).toBe('NOT_ASSESSED');
    expect(assessWorkload(base({ eliminated: [item('ROBOT', 1)] })).verdict).toBe('NOT_ASSESSED');
  });
  it('the gate fails when a claiming feature has no entry, a duplicate entry, or no claims at all', () => {
    expect(workloadGate(['F1', 'F2'], [base()]).pass).toBe(false);
    expect(workloadGate(['F1'], [base(), base()]).assessments[0].reasons).toEqual(['DUPLICATE_ENTRY']);
    expect(workloadGate([], []).pass).toBe(false);
    expect(workloadGate(['F1'], [base()]).pass).toBe(true);
  });
  it('is deterministic regardless of input order', () => {
    const a = workloadGate(['B', 'A'], [base({ featureId: 'B' }), base({ featureId: 'A' })]);
    const b = workloadGate(['A', 'B'], [base({ featureId: 'A' }), base({ featureId: 'B' })]);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// V2 (R70 task C, hardened R71): bound to trusted artefacts, observed durations, set-based coverage, derived inventory
// ---------------------------------------------------------------------------------------------------------------------------------------------------
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const SHA40 = 'c'.repeat(40), OTHER40 = 'd'.repeat(40);
const task = (o: Partial<TaskV2> = {}): TaskV2 => ({ taskId: 'task-a-001', classification: 'REVIEW', kind: 'NONE', role: 'AUDITOR', activeSeconds: 1800, occurrences: 1, period: 'MONTH', description: 'quarterly access review preparation', ...o });
const tA = task(); const tB = task({ taskId: 'task-b-001', classification: 'RECURRING_ADMINISTRATION', role: 'ADMINISTRATOR', activeSeconds: 300 });
type Obs = Record<string, { kind: string; activeSeconds: number }>;
const obsOf = (...ts_: TaskV2[]): Obs => Object.fromEntries(ts_.map((t) => [t.taskId, { kind: t.kind, activeSeconds: t.activeSeconds }]));
function artefact(cls: StoredArtefact['meta']['evidenceClass'], tasks: TaskV2[], o: { bytes?: string; commit?: string } = {}): { stored: StoredArtefact; ref: { id: string; sha256: string } } {
  const bytes = new TextEncoder().encode(o.bytes ?? `${cls}:${tasks.map((t) => t.taskId).join(',')}`);
  return { stored: { bytes, meta: { evidenceClass: cls, sourceCommit: o.commit ?? SHA40, observedTasks: obsOf(...tasks) as never } }, ref: { id: `ev-${cls.toLowerCase()}-${tasks.length}`, sha256: sha(bytes) } };
}
function ctxWith(arts: Array<{ stored: StoredArtefact; ref: { id: string } }>, o: Partial<AssessContext> = {}): AssessContext {
  return { store: new Map(arts.map((a) => [a.ref.id, a.stored])), sha256Hex: sha, findings: new Set(['finding:PUBLIC_PROJECT_ACCESS:10001']), ...o };
}
const BENCH = { benchmarkId: 'bench-a-001', commit: SHA40, method: 'hosted staging run, 3 repetitions, stopwatch on recorded sessions', runs: 3 };
const COV = { before: ['ctl-browse', 'ctl-admin'], after: ['ctl-browse', 'ctl-admin'] };
function build(o: Partial<WorkloadEntryV2> = {}, cls: StoredArtefact['meta']['evidenceClass'] = 'CUSTOMER', ctxO: Partial<AssessContext> = {}, extraTasks: TaskV2[] = []) {
  const eliminated = o.eliminated ?? [tA]; const introduced = o.introduced ?? [tB]; const transferred = o.transferred ?? [];
  const all = [...eliminated, ...introduced, ...transferred.flatMap((x) => [x.task, x.receiving]), ...extraTasks];
  const a = artefact(cls, all);
  const entry: WorkloadEntryV2 = { featureId: 'feat-a', eliminated, introduced, transferred, controlCoverage: COV, evidence: [a.ref], benchmark: BENCH, ...o };
  return { entry, ctx: ctxWith([a], ctxO), art: a };
}
const verdict = (o: Partial<WorkloadEntryV2> = {}, cls: StoredArtefact['meta']['evidenceClass'] = 'CUSTOMER') => { const b = build(o, cls); return assessWorkloadV2(b.entry, b.ctx); };

describe('workload ledger V2 (duration, trusted evidence, coverage sets)', () => {
  it('customer evidence from the store, observed tasks, matching commit and non-degraded coverage is ELIGIBLE (claimable)', () => {
    const a = verdict();
    expect(a.verdict).toBe('ELIGIBLE'); expect(a.steadyStateNetSecondsPerYear).toBe(1800 * 12 - 300 * 12);
  });
  it('HOSTILE: ten 30-second tasks eliminated and two 20-minute tasks introduced is NEGATIVE (step counts are supplementary)', () => {
    const tenSmall = Array.from({ length: 10 }, (_, i) => task({ taskId: `small-${i}`, activeSeconds: 30 }));
    const twoBig = [task({ taskId: 'big-1', activeSeconds: 1200, classification: 'ALERT_INVESTIGATION', role: 'SECURITY' }), task({ taskId: 'big-2', activeSeconds: 1200, classification: 'FALSE_POSITIVE_HANDLING', role: 'SECURITY' })];
    const a = verdict({ eliminated: tenSmall, introduced: twoBig });
    expect(a.steadyStateNetSecondsPerYear).toBe(10 * 30 * 12 - 2 * 1200 * 12); expect(a.steadyStateNetSecondsPerYear!).toBeLessThan(0);
    expect(a.verdict).toBe('NOT_ELIGIBLE'); expect(a.reasons).toContain('STEADY_STATE_NET_NOT_POSITIVE');
    expect(assessWorkload({ featureId: 'F', period: 'QUARTER', basis: 'MEASURED_HOSTED', eliminated: tenSmall.map(() => ({ role: 'AUDITOR', stepsPerPeriod: 1, description: 'x' })), introduced: twoBig.map(() => ({ role: 'SECURITY', stepsPerPeriod: 1, description: 'x' })), transferred: [] }).net).toBe(8);
  });
  // ---- weakness 1: registry hash comparison without artefact bytes ----
  it('W1 bytes are re-hashed: modified bytes, a hash-only registry entry, empty bytes and a declared hash all fail', () => {
    const b = build(); const stored = b.ctx.store.get(b.art.ref.id)!;
    const tampered: AssessContext = { ...b.ctx, store: new Map([[b.art.ref.id, { ...stored, bytes: new TextEncoder().encode('tampered') }]]) };
    expect(assessWorkloadV2(b.entry, tampered).reasons[0]).toMatch(/^EVIDENCE_BYTES_DO_NOT_MATCH_HASH/);
    expect(assessWorkloadV2(b.entry, { ...b.ctx, store: new Map([[b.art.ref.id, { ...stored, bytes: new Uint8Array() }]]) }).reasons[0]).toMatch(/^EVIDENCE_ARTEFACT_EMPTY/);
    expect(assessWorkloadV2(b.entry, { ...b.ctx, store: new Map() }).reasons[0]).toMatch(/^EVIDENCE_ARTEFACT_NOT_FOUND/);
    expect(assessWorkloadV2({ ...b.entry, evidence: [{ id: b.art.ref.id, sha256: 'f'.repeat(64) }] }, b.ctx).reasons[0]).toMatch(/^EVIDENCE_BYTES_DO_NOT_MATCH_HASH/);
    expect(assessWorkloadV2({ ...b.entry, evidence: [] }, b.ctx).reasons).toEqual(['EVIDENCE_MISSING']);
    expect(assessWorkloadV2({ ...b.entry, evidence: [{ id: b.art.ref.id, sha256: 'short' }] }, b.ctx).reasons).toEqual(['EVIDENCE_REFERENCE_INVALID']);
  });
  // ---- weakness 2: evidence class from trusted metadata ----
  it('W2 the evidence class comes from the stored artefact metadata: an entry cannot upgrade it, and an entry-declared class is ignored', () => {
    expect(verdict({}, 'SYNTHETIC').verdict).toBe('SYNTHETIC_ONLY');
    const b = build({}, 'SYNTHETIC'); const withClaim = { ...b.entry, evidence: [{ ...b.entry.evidence[0], evidenceClass: 'CUSTOMER' }] } as unknown as WorkloadEntryV2;
    expect(assessWorkloadV2(withClaim, b.ctx).verdict).toBe('SYNTHETIC_ONLY');
    const bad = build(); const store = new Map(bad.ctx.store); const s0 = store.get(bad.art.ref.id)!; store.set(bad.art.ref.id, { ...s0, meta: { ...s0.meta, evidenceClass: 'MEASURED' as never } });
    expect(assessWorkloadV2(bad.entry, { ...bad.ctx, store }).reasons[0]).toMatch(/^EVIDENCE_METADATA_INVALID/);
  });
  // ---- weakness 3: benchmark commit bound to the tested source ----
  it('W3 benchmark commit must equal every artefact sourceCommit and the commit under assessment', () => {
    const b = build({}, 'CUSTOMER', {}); const other = artefact('CUSTOMER', [tA, tB], { commit: OTHER40 });
    const e2 = { ...b.entry, evidence: [other.ref] }; expect(assessWorkloadV2(e2, ctxWith([other])).reasons[0]).toMatch(/^EVIDENCE_NOT_FROM_THE_BENCHMARK_COMMIT/);
    expect(assessWorkloadV2(b.entry, { ...b.ctx, testedCommit: OTHER40 }).reasons).toEqual(['BENCHMARK_COMMIT_NOT_THE_TESTED_SOURCE']);
    expect(assessWorkloadV2(b.entry, { ...b.ctx, testedCommit: SHA40 }).verdict).toBe('ELIGIBLE');
  });
  it('benchmark provenance must be reproducible (id, 40-hex commit, method, >= 3 runs)', () => {
    for (const bm of [{ ...BENCH, commit: 'nothex' }, { ...BENCH, method: 'short' }, { ...BENCH, runs: 1 }]) { const b = build({ benchmark: bm as never }); expect(assessWorkloadV2(b.entry, b.ctx).reasons).toEqual(['BENCHMARK_PROVENANCE_INVALID']); }
  });
  // ---- weakness 4: task kind mandatory and observed ----
  it('W4 task kind is mandatory and enumerated; an omitted or invented kind is NOT_ASSESSED, and a kind that differs from the observation is rejected', () => {
    for (const k of [undefined, 'whatever', '']) { const b = build({ introduced: [{ ...tB, kind: k as never }] }); expect(assessWorkloadV2(b.entry, b.ctx).reasons).toEqual(['TASK_KIND_INVALID']); }
    const dup = task({ taskId: 'x-001', kind: 'DUPLICATE_DATA_ENTRY', activeSeconds: 5 });
    const hidden = artefact('CUSTOMER', [tA, tB, { ...dup, kind: 'NONE' }]);   // the observation says NONE, the entry claims DUPLICATE_DATA_ENTRY: mismatch
    expect(assessWorkloadV2({ ...build({ introduced: [tB, dup] }).entry, evidence: [hidden.ref] }, ctxWith([hidden])).reasons[0]).toMatch(/^TASK_DIFFERS_FROM_OBSERVATION/);
    for (const kind of ['DUPLICATE_DATA_ENTRY', 'CUSTOMER_MAINTAINED_LEDGER', 'UNNECESSARY_NOTIFICATION'] as const) {
      const t = task({ taskId: 'x-002', kind, activeSeconds: 1 }); const a = verdict({ introduced: [tB, t] });
      expect(a.verdict, kind).toBe('NOT_ELIGIBLE'); expect(a.reasons.some((r) => r.startsWith('FORBIDDEN_NEW_TASK'))).toBe(true);
    }
  });
  it('durations are observed, not declared: an unobserved task, or a shorter declared duration than observed, is rejected', () => {
    const b = build(); const art = artefact('CUSTOMER', [tA]);   // tB not observed
    expect(assessWorkloadV2({ ...b.entry, evidence: [art.ref] }, ctxWith([art])).reasons).toEqual([`TASK_NOT_OBSERVED:${tB.taskId}`]);
    const understated = build({ introduced: [{ ...tB, activeSeconds: 1 }] }); const real = artefact('CUSTOMER', [tA, tB]);
    expect(assessWorkloadV2({ ...understated.entry, evidence: [real.ref] }, ctxWith([real])).reasons[0]).toMatch(/^TASK_DIFFERS_FROM_OBSERVATION/);
  });
  // ---- weakness 5: corrective work needs a registered finding ----
  it('W5 corrective work is excluded only when the finding exists in the finding registry', () => {
    const c = task({ taskId: 'fix-001', classification: 'TROUBLESHOOTING_RECOVERY', role: 'ADMINISTRATOR', activeSeconds: 3600, origin: 'CORRECTIVE_PREVIOUSLY_UNDISCOVERED', findingRef: 'finding:PUBLIC_PROJECT_ACCESS:10001' });
    const ok = verdict({ introduced: [tB, c] }); expect(ok.correctiveSecondsPerYear).toBe(3600 * 12); expect(ok.introducedSecondsPerYear).toBe(300 * 12);
    const fake = verdict({ introduced: [tB, { ...c, findingRef: 'finding:MADE_UP:1' }] }); expect(fake.correctiveSecondsPerYear).toBe(0); expect(fake.introducedSecondsPerYear).toBe(300 * 12 + 3600 * 12);
    const none = verdict({ introduced: [tB, { ...c, findingRef: undefined }] }); expect(none.correctiveSecondsPerYear).toBe(0); expect(none.verdict).toBe('NOT_ELIGIBLE');
  });
  // ---- weakness 6: coverage as a set ----
  it('W6 control coverage is a set: padding the count while dropping a control is degradation; adding controls is fine', () => {
    expect(verdict({ controlCoverage: { before: ['ctl-a', 'ctl-b'], after: ['ctl-a', 'ctl-c', 'ctl-d', 'ctl-e'] } }).reasons).toContain('CONTROL_COVERAGE_DEGRADED');
    expect(verdict({ controlCoverage: { before: ['ctl-a'], after: ['ctl-a', 'ctl-b'] } }).verdict).toBe('ELIGIBLE');
    for (const bad of [{ before: [], after: ['ctl-a'] }, { before: ['ctl-a', 'ctl-a'], after: ['ctl-a'] }, { before: ['ctl-a'], after: 'x' }, { before: [1], after: [] }]) expect(verdict({ controlCoverage: bad as never }).verdict).toBe('NOT_ASSESSED');
  });
  // ---- weakness 7: transfers with their own duration ----
  it('W7 a transfer carries the receiving task with its own duration: extra time at the receiving role counts as introduced, a cheaper receiving task is not credited', () => {
    const orig = task({ taskId: 'tr-orig-1', activeSeconds: 600 }); const dearer = task({ taskId: 'tr-recv-1', role: 'ADMINISTRATOR', activeSeconds: 1800 }); const cheaper = task({ taskId: 'tr-recv-2', role: 'ADMINISTRATOR', activeSeconds: 60 });
    const costly = verdict({ eliminated: [tA], introduced: [tB], transferred: [{ task: orig, receiving: dearer, fromRole: 'AUDITOR', toRole: 'ADMINISTRATOR' }] });
    expect(costly.introducedSecondsPerYear).toBe(300 * 12 + (1800 - 600) * 12);
    const cheap = verdict({ eliminated: [tA], introduced: [tB], transferred: [{ task: orig, receiving: cheaper, fromRole: 'AUDITOR', toRole: 'ADMINISTRATOR' }] });
    expect(cheap.introducedSecondsPerYear).toBe(300 * 12); expect(cheap.eliminatedSecondsPerYear).toBe(1800 * 12);   // no credit for the cheaper receiver
    const onlyTransfer = verdict({ eliminated: [], introduced: [], transferred: [{ task: orig, receiving: { ...orig, taskId: 'tr-recv-3', role: 'ADMINISTRATOR' }, fromRole: 'AUDITOR', toRole: 'ADMINISTRATOR' }] });
    expect(onlyTransfer.steadyStateNetSecondsPerYear).toBe(0); expect(onlyTransfer.verdict).toBe('NOT_ELIGIBLE');
    expect(verdict({ transferred: [{ task: orig, receiving: dearer, fromRole: 'AUDITOR', toRole: 'AUDITOR' }] }).reasons).toEqual(['TRANSFER_ROLES_INVALID']);
    expect(verdict({ transferred: [{ task: orig, receiving: dearer, fromRole: 'SECURITY', toRole: 'ADMINISTRATOR' }] }).reasons).toEqual(['TRANSFER_TASK_ROLE_MISMATCH']);
  });
  it('rejects duplicate task identities (within a list, across lists, and eliminated+transferred double counting) and incomparable periods', () => {
    expect(verdict({ eliminated: [tA, tA] }).reasons).toEqual(['DUPLICATE_TASK_IDENTITY']);
    expect(verdict({ introduced: [tA] }).reasons).toEqual(['DUPLICATE_TASK_IDENTITY']);
    expect(verdict({ eliminated: [task({ period: 'ONCE' })] }).reasons).toEqual(['INCOMPARABLE_PERIOD']);
    expect(verdict({ introduced: [tB, task({ taskId: 'onb-2', classification: 'TRAINING', period: 'ONCE', occurrences: 3 })] }).reasons).toEqual(['INCOMPARABLE_PERIOD']);
    expect(verdict({ eliminated: [task({ period: 'WEEK' as never })] }).reasons).toEqual(['TASK_PERIOD_INVALID']);
    for (const bad of [undefined, 'OTHER', 'misc', '']) expect(verdict({ eliminated: [task({ classification: bad as never })] }).verdict).toBe('NOT_ASSESSED');
  });
  // ---- weakness 11/12: hosted vs customer; first year vs steady state ----
  it('W11 hosted proof is not customer benefit: HOSTED gives HOSTED_PROVEN (not claimable), only CUSTOMER gives ELIGIBLE, SYNTHETIC gives SYNTHETIC_ONLY', () => {
    expect(verdict({}, 'HOSTED').verdict).toBe('HOSTED_PROVEN'); expect(verdict({}, 'HOSTED').reasons).toContain('HOSTED_PROOF_IS_NOT_CUSTOMER_BENEFIT');
    expect(verdict({}, 'CUSTOMER').verdict).toBe('ELIGIBLE'); expect(verdict({}, 'SYNTHETIC').verdict).toBe('SYNTHETIC_ONLY');
    const cmp = build({}, 'CUSTOMER'); const c2 = artefact('COMPARATIVE', [tA, tB], { bytes: 'comparative-run' }); const store = new Map(cmp.ctx.store); store.set(c2.ref.id + 'x', c2.stored);
    expect(assessWorkloadV2({ ...cmp.entry, evidence: [cmp.art.ref, { id: c2.ref.id + 'x', sha256: c2.ref.sha256 }] }, { ...cmp.ctx, store }).comparativeEvidence).toBe(true);
  });
  it('W12 one-time onboarding counts in year one only: a large onboarding can make year one negative while the steady state is positive, and both are reported', () => {
    const onboarding = task({ taskId: 'onb-1', classification: 'ONE_TIME_ONBOARDING', period: 'ONCE', occurrences: 1, activeSeconds: 40 * 3600, role: 'ADMINISTRATOR' });
    const a = verdict({ introduced: [tB, onboarding] });
    expect(a.steadyStateNetSecondsPerYear).toBe(1800 * 12 - 300 * 12); expect(a.firstYearNetSecondsPerYear).toBe(1800 * 12 - 300 * 12 - 40 * 3600);
    expect(a.reasons).toContain('FIRST_YEAR_NOT_POSITIVE'); expect(a.verdict).toBe('ELIGIBLE');
    const negSteady = verdict({ eliminated: [task({ taskId: 'e-1', activeSeconds: 100 })], introduced: [task({ taskId: 'i-1', role: 'SECURITY', activeSeconds: 200 })] });
    expect(negSteady.verdict).toBe('NOT_ELIGIBLE');
  });
  it('never throws on malformed input', () => {
    const b = build(); const junk: unknown[] = [undefined, null, 5, 'x', [], {}, { featureId: 'feat-a' }, { featureId: 'feat-a', eliminated: 'no', introduced: [], transferred: [] }, { featureId: 'feat-a', eliminated: [null], introduced: [], transferred: [] }, { ...b.entry, transferred: [null] }, JSON.parse('{"featureId":"feat-a","__proto__":{"x":1}}')];
    for (const j of junk) { expect(() => assessWorkloadV2(j, b.ctx)).not.toThrow(); expect(assessWorkloadV2(j, b.ctx).verdict).toBe('NOT_ASSESSED'); }
    expect(assessWorkloadV2(b.entry, undefined as never).verdict).toBe('NOT_ASSESSED');
    expect(assessWorkloadV2(b.entry, { ...b.ctx, store: {} as never }).verdict).toBe('NOT_ASSESSED');
    expect(() => workloadGateV2(null as never, null as never, null as never)).not.toThrow();
  });
});

describe('workload gate V2 (derived inventory, global identities, release applicability)', () => {
  const inv: DerivedFeature[] = [
    { featureId: 'feat-a', surface: 'RESOLVER_KEY', kind: 'CUSTOMER_FEATURE', derivation: 'x' }, { featureId: 'feat-b', surface: 'UI_RESOURCE', kind: 'CUSTOMER_FEATURE', derivation: 'x' },
    { featureId: 'infra-1', surface: 'CONSUMER', kind: 'INFRASTRUCTURE', derivation: 'reachable graph contains no customer-facing module' },
  ];
  const mk = (featureId: string, tasks: { e: TaskV2; i: TaskV2 }, cls: StoredArtefact['meta']['evidenceClass'] = 'CUSTOMER') => { const art = artefact(cls, [tasks.e, tasks.i], { bytes: `${featureId}-${cls}` }); return { entry: { featureId, eliminated: [tasks.e], introduced: [tasks.i], transferred: [], controlCoverage: COV, evidence: [{ id: `ev-${featureId}`, sha256: art.ref.sha256 }], benchmark: BENCH } as WorkloadEntryV2, art: { stored: art.stored, ref: { id: `ev-${featureId}` } } }; };
  const ta = mk('feat-a', { e: task({ taskId: 'a-e-001' }), i: task({ taskId: 'a-i-001', role: 'ADMINISTRATOR', activeSeconds: 100 }) });
  const tb = mk('feat-b', { e: task({ taskId: 'b-e-001' }), i: task({ taskId: 'b-i-001', role: 'ADMINISTRATOR', activeSeconds: 100 }) });
  const ctx = ctxWith([ta.art, tb.art]);
  it('passes when every changed customer feature has an eligible entry; claimable lists only customer-evidenced features', () => {
    const g = workloadGateV2(inv, [ta.entry, tb.entry], ctx); expect(g.problems).toEqual([]); expect(g.pass).toBe(true); expect(g.claimable).toEqual(['feat-a', 'feat-b']);
    const hosted = mk('feat-b', { e: task({ taskId: 'b-e-001' }), i: task({ taskId: 'b-i-001', role: 'ADMINISTRATOR', activeSeconds: 100 }) }, 'HOSTED');
    const g2 = workloadGateV2(inv, [ta.entry, hosted.entry], ctxWith([ta.art, hosted.art])); expect(g2.pass).toBe(true); expect(g2.claimable).toEqual(['feat-a']);
  });
  it('fails on omitted features, entries for unknown features, duplicate entries and synthetic-only evidence', () => {
    expect(workloadGateV2(inv, [ta.entry], ctx).problems).toContain('FEATURE_OMITTED:feat-b');
    expect(workloadGateV2(inv, [ta.entry, tb.entry, { ...tb.entry, featureId: 'ghost' }], ctx).problems).toContain('ENTRY_FOR_UNKNOWN_FEATURE:ghost');
    expect(workloadGateV2(inv, [ta.entry, ta.entry, tb.entry], ctx).problems).toContain('DUPLICATE_ENTRY:feat-a');
    const syn = mk('feat-b', { e: task({ taskId: 'b-e-001' }), i: task({ taskId: 'b-i-001', role: 'ADMINISTRATOR', activeSeconds: 100 }) }, 'SYNTHETIC');
    expect(workloadGateV2(inv, [ta.entry, syn.entry], ctxWith([ta.art, syn.art])).problems).toContain('NOT_RELEASE_ELIGIBLE:feat-b:SYNTHETIC_ONLY');
  });
  it('W8 the same task identity in two features is double counting and fails the gate', () => {
    const shared = task({ taskId: 'shared-001' });
    const e1 = mk('feat-a', { e: shared, i: task({ taskId: 'a-i-001', role: 'ADMINISTRATOR', activeSeconds: 100 }) }); const e2 = mk('feat-b', { e: shared, i: task({ taskId: 'b-i-001', role: 'ADMINISTRATOR', activeSeconds: 100 }) });
    expect(workloadGateV2(inv, [e1.entry, e2.entry], ctxWith([e1.art, e2.art])).problems).toContain('TASK_COUNTED_IN_TWO_FEATURES:shared-001');
  });
  it('W9/W10 the inventory kind is derived, not supplied; a release is NOT_APPLICABLE only if every changed surface is derived INFRASTRUCTURE; mixed releases still need customer entries', () => {
    expect(workloadGateV2(inv, [], ctx, ['infra-1'])).toMatchObject({ pass: true, applicable: false });
    const mixed = workloadGateV2(inv, [], ctx, ['infra-1', 'feat-a']); expect(mixed.applicable).toBe(true); expect(mixed.pass).toBe(false); expect(mixed.problems).toContain('FEATURE_OMITTED:feat-a');
    expect(workloadGateV2(inv, [], ctx, ['not-in-inventory']).problems).toContain('CHANGED_SURFACE_NOT_IN_INVENTORY:not-in-inventory');
    expect(workloadGateV2([{ featureId: 'infra-1', surface: 'CONSUMER', kind: 'INFRASTRUCTURE', derivation: 'x' }], [], ctx).pass).toBe(false);   // no customer feature and no applicability claim: not a pass
    expect(workloadGateV2([{ featureId: 'f-1', surface: 'RESOLVER_KEY', kind: 'WHATEVER' as never, derivation: 'x' }], [], ctx).problems).toContain('INVENTORY_ITEM_INVALID');
  });
  it('derivation: an item is INFRASTRUCTURE only when its reachable graph has no customer-facing module; resolver keys, UI resources and UI invokes are always customer-facing', () => {
    const d = deriveFeatureInventory({ functions: [{ key: 'fn-infra', reachableModules: ['infra/queue.ts'] }, { key: 'fn-cust', reachableModules: ['infra/queue.ts', 'domain/enterprise/campaigns/service.ts'] }], scheduledTriggers: [{ key: 'trg-1', functionKey: 'fn-cust' }, { key: 'trg-2', functionKey: 'fn-infra' }, { key: 'trg-3', functionKey: 'fn-missing' }], consumers: [], resources: ['res-1'], resolverKeys: ['k1'], uiInvokeKeys: ['k1'], customerFacingModulePrefixes: ['domain/enterprise/campaigns', 'resolvers/'] });
    const kind = (id: string) => d.find((f) => f.featureId === id)?.kind;
    expect(kind('function:fn-infra')).toBe('INFRASTRUCTURE'); expect(kind('function:fn-cust')).toBe('CUSTOMER_FEATURE');
    expect(kind('scheduled:trg-1')).toBe('CUSTOMER_FEATURE'); expect(kind('scheduled:trg-2')).toBe('INFRASTRUCTURE'); expect(kind('scheduled:trg-3')).toBe('CUSTOMER_FEATURE');   // an unknown graph is never downgraded
    expect(kind('ui:res-1')).toBe('CUSTOMER_FEATURE'); expect(kind('resolver:k1')).toBe('CUSTOMER_FEATURE'); expect(kind('uiinvoke:k1')).toBe('CUSTOMER_FEATURE');
  });
  it('is deterministic regardless of input order', () => {
    const a = workloadGateV2(inv, [ta.entry, tb.entry], ctx); const b = workloadGateV2([...inv].reverse(), [tb.entry, ta.entry], ctx);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('customer-facing feature inventory derived from the real runtime entry points', () => {
  const ROOT = join(__dirname, '../..');
  const manifest = YAML.parse(readFileSync(join(ROOT, 'manifest.yml'), 'utf8'));
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' ? [] : walk(p)) : [p]; });
  const reachable = (handler: string): string[] => {
    const file = join(ROOT, 'src', `${handler.replace(/\.[A-Za-z0-9_]+$/, '')}.ts`);
    const cfg = ts.getParsedCommandLineOfConfigFile(join(ROOT, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined })!;
    const program = ts.createProgram({ rootNames: [file], options: cfg.options });
    return program.getSourceFiles().filter((f) => !f.fileName.includes('/node_modules/') && f.fileName.startsWith(join(ROOT, 'src') + '/')).map((f) => relative(join(ROOT, 'src'), f.fileName)).sort();
  };
  const functions = (manifest.modules.function as Array<{ key: string; handler: string }>).map((f) => ({ key: f.key, reachableModules: reachable(f.handler) }));
  const gadgetKeys = [...readFileSync(join(ROOT, 'src/gadget-resolver.ts'), 'utf8').matchAll(/resolver\.define\(\s*['"]([A-Za-z0-9_]+)['"]/g)].map((m) => m[1]);
  const enterpriseKeys = enterpriseClassificationRows(ENTERPRISE_MODULES).map((r) => r.key);
  const uiKeys = [...new Set(walk(join(ROOT, 'src/gadget-ui/src')).filter((f) => f.endsWith('.ts') && !/__tests__|\.test\./.test(f)).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\binvoke(?:<[^>]*>)?\(\s*['"]([A-Za-z0-9_]+)['"]/g)].map((m) => m[1])))].sort();
  const derived = deriveFeatureInventory({
    functions, scheduledTriggers: (manifest.modules.scheduledTrigger ?? []).map((t: { key: string; function: string }) => ({ key: t.key, functionKey: t.function })),
    consumers: (manifest.modules.consumer ?? []).map((c: { key: string; function: string }) => ({ key: c.key, functionKey: c.function })),
    resources: (manifest.resources ?? []).map((r: { key: string }) => r.key), resolverKeys: [...new Set([...gadgetKeys, ...enterpriseKeys])].sort(), uiInvokeKeys: uiKeys,
    customerFacingModulePrefixes: ['domain/enterprise/reporting', 'domain/enterprise/campaigns', 'domain/enterprise/decisions', 'domain/enterprise/inventory', 'domain/enterprise/exceptions', 'domain/enterprise/briefing', 'domain/enterprise/remediation', 'resolvers/', 'ui/'],
  });
  it('covers every manifest function, scheduled trigger, consumer and resource, every enterprise resolver key and every gadget resolver key, with no manual list', () => {
    expect(derived.length).toBeGreaterThan(50);
    const ids = new Set(derived.map((f) => f.featureId));
    for (const f of manifest.modules.function) expect(ids.has(`function:${f.key}`), f.key).toBe(true);
    for (const t of manifest.modules.scheduledTrigger ?? []) expect(ids.has(`scheduled:${t.key}`), t.key).toBe(true);
    for (const c of manifest.modules.consumer ?? []) expect(ids.has(`consumer:${c.key}`), c.key).toBe(true);
    for (const r of manifest.resources ?? []) expect(ids.has(`ui:${r.key}`), r.key).toBe(true);
    expect(enterpriseKeys.length).toBeGreaterThan(30); for (const k of enterpriseKeys) expect(ids.has(`resolver:${k}`), k).toBe(true);
    expect(gadgetKeys.length).toBeGreaterThan(5); for (const k of gadgetKeys) expect(ids.has(`resolver:${k}`), k).toBe(true);
  });
  it('the current repository has NO workload entries: the gate over its real inventory fails (OMITTED), so nothing is claimed', () => {
    const g = workloadGateV2(derived, [], { store: new Map(), sha256Hex: sha, findings: new Set() });
    expect(g.pass).toBe(false); expect(g.problems.some((p) => p.startsWith('FEATURE_OMITTED:'))).toBe(true);
    // the customer surface is large: record its size so a silent shrink of the derivation is visible
    expect(derived.filter((f) => f.kind === 'CUSTOMER_FEATURE').length).toBeGreaterThan(40);
  });
  it('the existing v1 tests above remain', () => { expect(typeof assessWorkload).toBe('function'); expect(typeof workloadGate).toBe('function'); expect(existsSync(join(ROOT, 'src/domain/enterprise/reporting/workloadLedger.ts'))).toBe(true); });
});
