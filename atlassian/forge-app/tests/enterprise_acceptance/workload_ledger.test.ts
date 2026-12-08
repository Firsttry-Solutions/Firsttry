import { describe, it, expect } from 'vitest';
import { assessWorkload, workloadGate, assessWorkloadV2, workloadGateV2, type WorkloadEntry, type WorkloadEntryV2, type TaskV2, type FeatureInventoryItem } from '../../src/domain/enterprise/reporting/workloadLedger';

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
// V2 (R70 task C): duration-based and evidence-bound
// ---------------------------------------------------------------------------------------------------------------------------------------------------
const H64 = 'a'.repeat(64), H64B = 'b'.repeat(64), SHA40 = 'c'.repeat(40);
const REG = new Map<string, string>([['ev-hosted-1', H64], ['ev-synth-1', H64B], ['ev-cust-1', H64], ['ev-cmp-1', H64B]]);
const task = (o: Partial<TaskV2> = {}): TaskV2 => ({ taskId: 'task-a-001', classification: 'REVIEW', role: 'AUDITOR', activeSeconds: 1800, occurrences: 1, period: 'MONTH', description: 'quarterly access review preparation', ...o });
const entry = (o: Partial<WorkloadEntryV2> = {}): WorkloadEntryV2 => ({
  featureId: 'feat-a', eliminated: [task()], introduced: [task({ taskId: 'task-b-001', classification: 'RECURRING_ADMINISTRATION', role: 'ADMINISTRATOR', activeSeconds: 300 })], transferred: [],
  controlCoverage: { before: 5, after: 5, unit: 'datasets' }, evidence: [{ id: 'ev-hosted-1', evidenceClass: 'HOSTED', sha256: H64 }],
  benchmark: { benchmarkId: 'bench-a-001', commit: SHA40, method: 'hosted staging run, 3 repetitions, stopwatch on recorded sessions', runs: 3 }, ...o });

describe('workload ledger V2 (duration, evidence, coverage)', () => {
  it('is eligible with a positive duration net, hosted evidence registered with the same hash, provenance and non-degraded coverage', () => {
    const a = assessWorkloadV2(entry(), REG);
    expect(a.verdict).toBe('ELIGIBLE');
    expect(a.netSecondsPerYear).toBe(1800 * 12 - 300 * 12);
  });
  it('HOSTILE: ten 30-second tasks eliminated and two 20-minute tasks introduced is NEGATIVE (step counts are supplementary)', () => {
    const tenSmall = Array.from({ length: 10 }, (_, i) => task({ taskId: `small-${i}`, activeSeconds: 30, classification: 'REVIEW' }));
    const twoBig = [task({ taskId: 'big-1', activeSeconds: 1200, classification: 'ALERT_INVESTIGATION', role: 'SECURITY' }), task({ taskId: 'big-2', activeSeconds: 1200, classification: 'FALSE_POSITIVE_HANDLING', role: 'SECURITY' })];
    const a = assessWorkloadV2(entry({ eliminated: tenSmall, introduced: twoBig }), REG);
    expect(a.netSecondsPerYear).toBe(10 * 30 * 12 - 2 * 1200 * 12);
    expect(a.netSecondsPerYear!).toBeLessThan(0);
    expect(a.verdict).toBe('NOT_ELIGIBLE'); expect(a.reasons).toContain('NET_NOT_POSITIVE');
    // the v1 step count would have called this a win (10 eliminated vs 2 introduced)
    expect(assessWorkload({ featureId: 'F', period: 'QUARTER', basis: 'MEASURED_HOSTED', eliminated: tenSmall.map(() => ({ role: 'AUDITOR', stepsPerPeriod: 1, description: 'x' })), introduced: twoBig.map(() => ({ role: 'SECURITY', stepsPerPeriod: 1, description: 'x' })), transferred: [] }).net).toBe(8);
  });
  it('frequency and period are annualised; one-time onboarding counts once', () => {
    const a = assessWorkloadV2(entry({ eliminated: [task({ period: 'QUARTER', occurrences: 2, activeSeconds: 100 })], introduced: [task({ taskId: 'onb-1', classification: 'ONE_TIME_ONBOARDING', period: 'ONCE', occurrences: 1, activeSeconds: 600, role: 'ADMINISTRATOR' })] }), REG);
    expect(a.eliminatedSecondsPerYear).toBe(100 * 2 * 4); expect(a.introducedSecondsPerYear).toBe(600);
  });
  it('rejects missing, invalid or free-text task classifications', () => {
    for (const bad of [undefined, 'OTHER', 'misc', '']) expect(assessWorkloadV2(entry({ eliminated: [task({ classification: bad as never })] }), REG).verdict).toBe('NOT_ASSESSED');
  });
  it('rejects duplicate task identities (within a list, across lists, and eliminated+transferred double counting)', () => {
    expect(assessWorkloadV2(entry({ eliminated: [task(), task()] }), REG).reasons).toEqual(['DUPLICATE_TASK_IDENTITY']);
    expect(assessWorkloadV2(entry({ introduced: [task()] }), REG).reasons).toEqual(['DUPLICATE_TASK_IDENTITY']);
    expect(assessWorkloadV2(entry({ transferred: [{ task: task(), fromRole: 'AUDITOR', toRole: 'ADMINISTRATOR' }] }), REG).reasons).toEqual(['DUPLICATE_TASK_IDENTITY']);
  });
  it('rejects fabricated, missing, unregistered or hash-mismatched evidence and self-declared labels', () => {
    expect(assessWorkloadV2(entry({ evidence: [] }), REG).reasons).toEqual(['EVIDENCE_MISSING']);
    expect(assessWorkloadV2(entry({ evidence: [{ id: 'ev-made-up', evidenceClass: 'HOSTED', sha256: H64 }] }), REG).reasons[0]).toMatch(/^EVIDENCE_ARTEFACT_NOT_FOUND/);
    expect(assessWorkloadV2(entry({ evidence: [{ id: 'ev-hosted-1', evidenceClass: 'HOSTED', sha256: H64B }] }), REG).reasons[0]).toMatch(/^EVIDENCE_HASH_MISMATCH/);
    expect(assessWorkloadV2(entry({ evidence: [{ id: 'ev-hosted-1', evidenceClass: 'MEASURED_HOSTED' as never, sha256: H64 }] }), REG).reasons).toEqual(['EVIDENCE_REFERENCE_INVALID']);
    expect(assessWorkloadV2(entry({ evidence: [{ id: 'ev-hosted-1', evidenceClass: 'HOSTED', sha256: 'short' }] }), REG).reasons).toEqual(['EVIDENCE_REFERENCE_INVALID']);
  });
  it('synthetic evidence is engineering progress only, never an eligible customer-savings claim; comparative evidence is tracked separately', () => {
    const syn = assessWorkloadV2(entry({ evidence: [{ id: 'ev-synth-1', evidenceClass: 'SYNTHETIC', sha256: H64B }] }), REG);
    expect(syn.verdict).toBe('SYNTHETIC_ONLY'); expect(syn.comparativeEvidence).toBe(false);
    const cmp = assessWorkloadV2(entry({ evidence: [{ id: 'ev-hosted-1', evidenceClass: 'HOSTED', sha256: H64 }, { id: 'ev-cmp-1', evidenceClass: 'COMPARATIVE', sha256: H64B }] }), REG);
    expect(cmp.verdict).toBe('ELIGIBLE'); expect(cmp.comparativeEvidence).toBe(true);
  });
  it('requires reproducible benchmark provenance', () => {
    for (const b of [{ benchmarkId: 'bench-a-001', commit: 'nothex', method: 'a long enough method text', runs: 3 }, { benchmarkId: 'bench-a-001', commit: SHA40, method: 'short', runs: 3 }, { benchmarkId: 'bench-a-001', commit: SHA40, method: 'a long enough method text', runs: 1 }]) {
      expect(assessWorkloadV2(entry({ benchmark: b as never }), REG).reasons).toEqual(['BENCHMARK_PROVENANCE_INVALID']);
    }
  });
  it('role transfers never reduce the total and are visible per role', () => {
    const a = assessWorkloadV2(entry({ eliminated: [], introduced: [], transferred: [{ task: task({ taskId: 'tr-001', activeSeconds: 600 }), fromRole: 'AUDITOR', toRole: 'ADMINISTRATOR' }] }), REG);
    expect(a.netSecondsPerYear).toBe(0); expect(a.verdict).toBe('NOT_ELIGIBLE');
    expect(a.transferredSecondsPerYear).toBe(600 * 12);
    expect(a.bySecondsPerYearRole).toEqual({ AUDITOR: 600 * 12, ADMINISTRATOR: -600 * 12 });
    expect(assessWorkloadV2(entry({ transferred: [{ task: task({ taskId: 'tr-002' }), fromRole: 'AUDITOR', toRole: 'AUDITOR' }] }), REG).reasons).toEqual(['TRANSFER_ROLES_INVALID']);
  });
  it('rejects incomparable periods (a ONCE task outside onboarding/training, or ONCE with repeats)', () => {
    expect(assessWorkloadV2(entry({ eliminated: [task({ period: 'ONCE' })] }), REG).reasons).toEqual(['INCOMPARABLE_PERIOD']);
    expect(assessWorkloadV2(entry({ introduced: [task({ taskId: 'onb-2', classification: 'TRAINING', period: 'ONCE', occurrences: 3 })] }), REG).reasons).toEqual(['INCOMPARABLE_PERIOD']);
    expect(assessWorkloadV2(entry({ eliminated: [task({ period: 'WEEK' as never })] }), REG).reasons).toEqual(['TASK_PERIOD_INVALID']);
  });
  it('degraded control coverage is not eligible: workload is never saved by evaluating less; improved or equal is fine', () => {
    expect(assessWorkloadV2(entry({ controlCoverage: { before: 5, after: 4, unit: 'datasets' } }), REG).reasons).toContain('CONTROL_COVERAGE_DEGRADED');
    expect(assessWorkloadV2(entry({ controlCoverage: { before: 5, after: 6, unit: 'datasets' } }), REG).verdict).toBe('ELIGIBLE');
    expect(assessWorkloadV2(entry({ controlCoverage: { before: -1, after: 6, unit: 'datasets' } }), REG).verdict).toBe('NOT_ASSESSED');
  });
  it('distinguishes workload FirstTry introduces from corrective work for a previously undiscovered deficiency, which needs a finding reference', () => {
    const corrective = task({ taskId: 'fix-001', classification: 'TROUBLESHOOTING_RECOVERY', role: 'ADMINISTRATOR', activeSeconds: 3600, origin: 'CORRECTIVE_PREVIOUSLY_UNDISCOVERED', findingRef: 'finding:PUBLIC_PROJECT_ACCESS:10001' });
    const a = assessWorkloadV2(entry({ introduced: [corrective] }), REG);
    expect(a.introducedSecondsPerYear).toBe(0); expect(a.correctiveSecondsPerYear).toBe(3600 * 12); expect(a.verdict).toBe('ELIGIBLE');
    const noRef = assessWorkloadV2(entry({ introduced: [{ ...corrective, findingRef: undefined }] }), REG);
    expect(noRef.correctiveSecondsPerYear).toBe(0); expect(noRef.introducedSecondsPerYear).toBe(3600 * 12); expect(noRef.verdict).toBe('NOT_ELIGIBLE');
  });
  it('forbidden new task kinds, including a customer-maintained ledger, block eligibility', () => {
    for (const kind of ['DUPLICATE_DATA_ENTRY', 'CUSTOMER_MAINTAINED_LEDGER', 'UNNECESSARY_NOTIFICATION']) {
      const a = assessWorkloadV2(entry({ introduced: [task({ taskId: 'x-001', kind, activeSeconds: 1 })] }), REG);
      expect(a.verdict, kind).toBe('NOT_ELIGIBLE'); expect(a.reasons.some((r) => r.startsWith('FORBIDDEN_NEW_TASK'))).toBe(true);
    }
  });
  it('never throws on malformed input', () => {
    const junk: unknown[] = [undefined, null, 5, 'x', [], {}, { featureId: 'feat-a' }, { featureId: 'feat-a', eliminated: 'no', introduced: [], transferred: [] }, { featureId: 'feat-a', eliminated: [null], introduced: [], transferred: [] }, JSON.parse('{"featureId":"feat-a","__proto__":{"x":1}}')];
    for (const j of junk) expect(() => assessWorkloadV2(j, REG)).not.toThrow();
    for (const j of junk) expect(assessWorkloadV2(j, REG).verdict).toBe('NOT_ASSESSED');
    expect(assessWorkloadV2(entry(), undefined as never).verdict).toBe('NOT_ASSESSED');
    expect(() => workloadGateV2(null as never, null as never, null as never)).not.toThrow();
  });
  it('the gate requires the complete feature inventory: omitted features, unknown entries, duplicates and unexplained NOT_APPLICABLE all fail', () => {
    const inv: FeatureInventoryItem[] = [{ featureId: 'feat-a', kind: 'CUSTOMER_FEATURE' }, { featureId: 'feat-b', kind: 'CUSTOMER_FEATURE' }, { featureId: 'infra-1', kind: 'INFRASTRUCTURE', notApplicableReason: 'Build pipeline change with no customer-visible task' }];
    const g1 = workloadGateV2(inv, [entry()], REG); expect(g1.pass).toBe(false); expect(g1.problems).toContain('FEATURE_OMITTED:feat-b');
    const g2 = workloadGateV2(inv, [entry(), entry({ featureId: 'feat-b' }), entry({ featureId: 'ghost' })], REG); expect(g2.problems).toContain('ENTRY_FOR_UNKNOWN_FEATURE:ghost');
    const g3 = workloadGateV2(inv, [entry(), entry(), entry({ featureId: 'feat-b' })], REG); expect(g3.problems).toContain('DUPLICATE_ENTRY:feat-a');
    const g4 = workloadGateV2([...inv.slice(0, 2), { featureId: 'infra-1', kind: 'INFRASTRUCTURE' }], [entry(), entry({ featureId: 'feat-b' })], REG); expect(g4.problems).toContain('NOT_APPLICABLE_REASON_MISSING:infra-1');
    const ok = workloadGateV2(inv, [entry(), entry({ featureId: 'feat-b' })], REG); expect(ok.problems).toEqual([]); expect(ok.pass).toBe(true);
  });
  it('a customer feature cannot be declared NOT_APPLICABLE, and synthetic-only features do not pass the gate', () => {
    const inv: FeatureInventoryItem[] = [{ featureId: 'feat-a', kind: 'CUSTOMER_FEATURE', notApplicableReason: 'this is a customer feature trying to opt out of the ledger' }];
    expect(workloadGateV2(inv, [], REG).problems).toContain('FEATURE_OMITTED:feat-a');
    const syn = workloadGateV2([{ featureId: 'feat-a', kind: 'CUSTOMER_FEATURE' }], [entry({ evidence: [{ id: 'ev-synth-1', evidenceClass: 'SYNTHETIC', sha256: H64B }] })], REG);
    expect(syn.pass).toBe(false); expect(syn.problems).toContain('NOT_ELIGIBLE:feat-a:SYNTHETIC_ONLY');
    expect(workloadGateV2([{ featureId: 'infra-1', kind: 'INFRASTRUCTURE', notApplicableReason: 'Build pipeline change with no customer-visible task' }], [], REG).pass).toBe(false);   // no customer feature at all is not a pass
  });
  it('is deterministic regardless of input order', () => {
    const inv: FeatureInventoryItem[] = [{ featureId: 'feat-b', kind: 'CUSTOMER_FEATURE' }, { featureId: 'feat-a', kind: 'CUSTOMER_FEATURE' }];
    const e = [entry({ featureId: 'feat-b' }), entry()];
    expect(JSON.stringify(workloadGateV2(inv, e, REG))).toBe(JSON.stringify(workloadGateV2([...inv].reverse(), [...e].reverse(), REG)));
  });
});
