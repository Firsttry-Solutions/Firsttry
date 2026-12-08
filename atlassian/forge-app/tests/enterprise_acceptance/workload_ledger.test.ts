import { describe, it, expect } from 'vitest';
import { assessWorkload, workloadGate, type WorkloadEntry } from '../../src/domain/enterprise/reporting/workloadLedger';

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
