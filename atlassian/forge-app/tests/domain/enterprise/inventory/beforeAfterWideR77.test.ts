import { describe, it, expect } from 'vitest';
import { wideBeforeAfter, wideText, WIDE_STATES } from '../../../../src/domain/enterprise/inventory/beforeAfterWide';

const cmp = (n = 0) => ({ status: 'COMPARED', added: Array(n).fill({ id: 'a', name: 'a' }), removed: [], changed: [] });
const diff = (over: any = {}): any => ({ accounts: { status: 'COMPARED', delta: { total: 2, active: 1, inactive: 1 } }, fields: cmp(1), trashedFields: cmp(), groupCatalogue: cmp(), issueTypes: cmp(), schemes: cmp(), ...over });
const drift = (over: any = {}): any => ({ status: 'COMPARED', items: [], notices: [], limitations: [], itemsTruncated: false, omittedItems: 0, driftHash: 'd'.repeat(64), summary: { added: 1, removed: 0, changed: 2, widened: 1, narrowed: 0 }, ...over });
const by = (s: ReturnType<typeof wideBeforeAfter>, id: string) => s.find((x) => x.id === id)!;

describe('D09 wider before/after: every section states its evidence state', () => {
  it('complete evidence: OBSERVED config and access, direction INFERRED by rule, recovery/remediation UNAVAILABLE, dependency UNSUPPORTED', () => {
    const s = wideBeforeAfter({ diff: diff(), accessDrift: drift(), accessEvidence: 'READ' });
    expect(by(s, 'CONFIGURATION').state).toBe('OBSERVED'); expect(by(s, 'PERMISSIONS_AND_ACCESS')).toMatchObject({ state: 'OBSERVED', counts: { added: 1, removed: 0, changed: 2 } });
    expect(by(s, 'RISK_DIRECTION').state).toBe('INFERRED'); expect(by(s, 'LICENCE').state).toBe('OBSERVED');
    expect(by(s, 'REMEDIATION_OUTCOMES').state).toBe('UNAVAILABLE'); expect(by(s, 'RECOVERY_OUTCOMES').state).toBe('UNAVAILABLE'); expect(by(s, 'DEPENDENCY_EFFECTS').state).toBe('UNSUPPORTED');
    for (const x of s) expect(WIDE_STATES).toContain(x.state);
  });
  it('HOSTILE: no run link / unreadable run is UNAVAILABLE (never "no change"); not comparable drift and truncated drift are INCOMPLETE; a non-comparable config section is INCOMPLETE', () => {
    expect(by(wideBeforeAfter({ diff: diff(), accessDrift: null, accessEvidence: 'NO_RUN_LINK' }), 'PERMISSIONS_AND_ACCESS')).toMatchObject({ state: 'UNAVAILABLE', counts: null });
    expect(by(wideBeforeAfter({ diff: diff(), accessDrift: null, accessEvidence: 'RUN_NOT_READABLE' }), 'RISK_DIRECTION').state).toBe('UNAVAILABLE');
    const nc = wideBeforeAfter({ diff: diff(), accessDrift: drift({ status: 'NOT_COMPARABLE', notices: [{ category: 'INCOMPLETE_EVIDENCE', code: 'X', projectId: null, dataset: null }] }), accessEvidence: 'READ' });
    expect(by(nc, 'PERMISSIONS_AND_ACCESS')).toMatchObject({ state: 'INCOMPLETE', counts: null }); expect(by(nc, 'RISK_DIRECTION').state).toBe('INCOMPLETE');
    expect(by(wideBeforeAfter({ diff: diff(), accessDrift: drift({ itemsTruncated: true, omittedItems: 5 }), accessEvidence: 'READ' }), 'PERMISSIONS_AND_ACCESS').state).toBe('INCOMPLETE');
    const c = by(wideBeforeAfter({ diff: diff({ schemes: { status: 'NOT_COMPARABLE', reason: 'SCHEMES_NOT_COMPLETE_ON_FROM_SIDE' }, accounts: { status: 'NOT_COMPARABLE', reason: 'R' } }), accessDrift: null, accessEvidence: 'NO_RUN_LINK' }), 'CONFIGURATION');
    expect(c.state).toBe('INCOMPLETE'); expect(c.reasons[0]).toMatch(/schemes/);
  });
  it('text lines carry the state word and name no person', () => { const t = wideText(wideBeforeAfter({ diff: diff(), accessDrift: drift(), accessEvidence: 'READ' })).join('\n'); expect(t).toMatch(/\[OBSERVED\] CONFIGURATION/); expect(t).not.toMatch(/accountId|@|changed by/i); });
});
