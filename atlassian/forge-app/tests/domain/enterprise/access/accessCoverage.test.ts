/**
 * R77 XP07 / F03 / F06 / G17: coverage of effective access and completeness of its history. Pure. The invariants: a layer is EVALUATED only when its own dataset is COMPLETE; the overall coverage is COMPLETE
 * only when every layer is EVALUATED (never in this release: layers no engine reads are always listed); a pair of collections is COMPARABLE only when both read all grants completely; nothing unreadable or
 * not collected is ever worded as "no access".
 */
import { describe, it, expect } from 'vitest';
import { coverageOf, grantsComplete, historyOf, layersOf, pairVerdict, type CoverageInput, type RunCoverage } from '../../../../src/domain/enterprise/access/accessCoverage';
import { NOT_EVALUATED } from '../../../../src/domain/enterprise/access/accessIntelligence';
import { accessCoverageDisplay } from '../../../../src/domain/enterprise/access/display';

const DS = { projects: 'COMPLETE', permissionSchemes: 'COMPLETE', projectSchemeMapping: 'COMPLETE', projectRoles: 'COMPLETE' };
const run = (id: string, at: string, over: Partial<RunCoverage> = {}): RunCoverage => ({ runId: id.repeat(16).slice(0, 16), collectedAtUtc: at, readable: true, grantsStatus: 'EVALUATED', projectsEvaluated: 12, projectsNotEvaluated: 0, datasets: DS, ...over });
const input = (deepRuns: RunCoverage[], over: Partial<CoverageInput> = {}): CoverageInput => ({ deepRuns, nonDeepRuns: 0, historyTruncated: false, groupMemberCounts: null, retentionDays: 90, ...over });
const byId = (c: ReturnType<typeof coverageOf>, id: string) => c.layers.find((l) => l.id === id)!;

describe('layers', () => {
  it('the layers no engine reads are always listed with the existing not-evaluated reasons, so the overall coverage cannot be COMPLETE', () => {
    const c = coverageOf(input([run('a', '2026-12-02T00:00:00.000Z')]));
    for (const id of ['NESTED_GROUPS', 'APP_PERMISSIONS']) expect(byId(c, id).state).toBe('NOT_READ');
    // R77 EFFCOV-DEEPER: these three are read LIVE on request (never stored with a collection), so they are NOT_COLLECTED with source LIVE_READ_ONLY, never EVALUATED and never "no access"
    for (const id of ['GROUP_MEMBERSHIP', 'ISSUE_LEVEL_SECURITY', 'PER_USER_EFFECTIVE_ACCESS']) { expect(byId(c, id).state).toBe('NOT_COLLECTED'); expect(byId(c, id).source).toBe('LIVE_READ_ONLY'); expect(byId(c, id).detail).toMatch(/on request/); }
    expect(byId(c, 'NESTED_GROUPS').detail).toBe(NOT_EVALUATED.find((x) => x.layer === 'Nested groups')!.reason);
    expect(c.overall).toBe('PARTIAL'); expect(c.fullCoverage).toBe(false);
  });
  it('overall is COMPLETE only when every layer is EVALUATED, over many input combinations', () => {
    const gm: CoverageInput['groupMemberCounts'][] = [null, { state: 'COMPLETE', collectedAtUtc: 'x' }, { state: 'PARTIAL', collectedAtUtc: null }, { state: 'NOT_PERMITTED', collectedAtUtc: null }, { state: 'UNKNOWN', collectedAtUtc: null }, { state: 'DISABLED', collectedAtUtc: null }];
    const runs: RunCoverage[][] = [[], [run('a', '2026-12-02T00:00:00.000Z')], [run('a', '2026-12-02T00:00:00.000Z', { grantsStatus: 'PARTIAL', projectsNotEvaluated: 1 })], [run('a', '2026-12-02T00:00:00.000Z', { readable: false, grantsStatus: null, datasets: {} })]];
    for (const g of gm) for (const r of runs) { const c = coverageOf(input(r, { groupMemberCounts: g })); expect(c.fullCoverage).toBe(c.layers.every((l) => l.state === 'EVALUATED')); expect(c.overall === 'COMPLETE').toBe(c.fullCoverage); expect(c.fullCoverage).toBe(false); }
  });
  it('grants: complete run is EVALUATED; projects not evaluated is PARTIAL and says unknown, not no access; NOT_EVALUATED grants and unreadable runs are UNREADABLE', () => {
    expect(byId(coverageOf(input([run('a', '2026-12-02T00:00:00.000Z')])), 'PERMISSION_SCHEME_GRANTS').state).toBe('EVALUATED');
    const p = byId(coverageOf(input([run('a', '2026-12-02T00:00:00.000Z', { grantsStatus: 'PARTIAL', projectsNotEvaluated: 3 })])), 'PERMISSION_SCHEME_GRANTS');
    expect(p.state).toBe('PARTIAL'); expect(p.detail).toMatch(/3 project\(s\) were NOT evaluated/); expect(p.detail).toMatch(/unknown, not "no access"/);
    expect(byId(coverageOf(input([run('a', '2026-12-02T00:00:00.000Z', { grantsStatus: 'NOT_EVALUATED', projectsEvaluated: 0 })])), 'PERMISSION_SCHEME_GRANTS').state).toBe('UNREADABLE');
    const u = coverageOf(input([run('a', '2026-12-02T00:00:00.000Z', { readable: false, grantsStatus: null, datasets: {} })]));
    expect(u.status).toBe('OK'); expect(byId(u, 'PERMISSION_SCHEME_GRANTS').state).toBe('UNREADABLE'); expect(u.latest).toBeNull(); expect(u.overall).toBe('PARTIAL');
  });
  it('a roles dataset that is not COMPLETE is not EVALUATED', () => {
    for (const [ds, st] of [['PARTIAL', 'PARTIAL'], ['NOT_PERMITTED', 'NOT_PERMITTED'], ['UNKNOWN', 'UNREADABLE'], [undefined, 'UNREADABLE']] as const) {
      const c = coverageOf(input([run('a', '2026-12-02T00:00:00.000Z', { datasets: { ...DS, projectRoles: ds as string } })])); expect(byId(c, 'PROJECT_ROLE_ACTORS').state).toBe(st);
    }
  });
  it('group member counts: never collected, DISABLED, NOT_PERMITTED, PARTIAL, UNKNOWN, COMPLETE map to distinct states and counts never name people', () => {
    const st = (g: CoverageInput['groupMemberCounts']) => byId(coverageOf(input([run('a', '2026-12-02T00:00:00.000Z')], { groupMemberCounts: g })), 'GROUP_MEMBER_COUNTS');
    expect(st(null).state).toBe('NOT_COLLECTED'); expect(st({ state: 'DISABLED', collectedAtUtc: null }).state).toBe('NOT_COLLECTED'); expect(st({ state: 'NOT_PERMITTED', collectedAtUtc: null }).state).toBe('NOT_PERMITTED');
    expect(st({ state: 'PARTIAL', collectedAtUtc: null }).state).toBe('PARTIAL'); expect(st({ state: 'UNKNOWN', collectedAtUtc: null }).state).toBe('UNREADABLE');
    const c = st({ state: 'COMPLETE', collectedAtUtc: 'x' }); expect(c.state).toBe('EVALUATED'); expect(c.detail).toMatch(/Who is in a group is not stored/); expect(st(null).detail).toMatch(/group sizes are unknown|Group sizes are unknown/i);
  });
  it('shared filters and dashboards are live-only: never EVALUATED in stored evidence', () => {
    expect(byId(coverageOf(input([run('a', '2026-12-02T00:00:00.000Z')])), 'SHARED_FILTERS_DASHBOARDS')).toMatchObject({ state: 'NOT_COLLECTED', source: 'LIVE_READ_ONLY' });
  });
  it('no deep collection: NOT_AVAILABLE, every layer still stated, none EVALUATED', () => {
    const c = coverageOf(input([])); expect(c).toMatchObject({ status: 'NOT_AVAILABLE', overall: 'NOT_AVAILABLE', fullCoverage: false }); expect(c.layers.some((l) => l.state === 'EVALUATED')).toBe(false);
    expect(byId(c, 'PERMISSION_SCHEME_GRANTS').state).toBe('NOT_COLLECTED'); expect(layersOf(input([]))).toHaveLength(c.layers.length);
  });
});

describe('history and comparability', () => {
  const r1 = run('a', '2026-12-01T00:00:00.000Z'), r2 = run('b', '2026-12-05T00:00:00.000Z'), r3 = run('c', '2026-12-09T00:00:00.000Z');
  it('two complete collections are COMPARABLE; the series is OBSERVED_SERIES, not continuous', () => {
    const h = historyOf(input([r2, r1])); expect(h.state).toBe('OBSERVED_SERIES'); expect(h.pairs).toHaveLength(1); expect(h.pairs[0]).toMatchObject({ comparability: 'COMPARABLE', fromUtc: r1.collectedAtUtc, toUtc: r2.collectedAtUtc });
    expect(h.statement).toMatch(/nothing is known about the time before the oldest retained collection or between collections/);
  });
  it('a collection with projects not evaluated makes both neighbouring pairs NOT_COMPARABLE, with the reason, and the history PARTIAL_HISTORY', () => {
    const bad = run('b', '2026-12-05T00:00:00.000Z', { grantsStatus: 'PARTIAL', projectsNotEvaluated: 2 });
    const h = historyOf(input([r3, bad, r1])); expect(h.state).toBe('PARTIAL_HISTORY');
    expect(h.pairs.map((p) => [p.comparability, p.reasons])).toEqual([['NOT_COMPARABLE', ['TO_RUN_GRANTS_PARTIAL']], ['NOT_COMPARABLE', ['FROM_RUN_GRANTS_PARTIAL']]]);
  });
  it('an unreadable collection is NOT_COMPARABLE and counted; a non-complete dataset also blocks comparison', () => {
    const un = run('b', '2026-12-05T00:00:00.000Z', { readable: false, grantsStatus: null, datasets: {} });
    expect(pairVerdict(r1, un)).toMatchObject({ comparability: 'NOT_COMPARABLE', reasons: ['TO_RUN_UNREADABLE'] }); expect(historyOf(input([r3, un, r1])).unreadable).toBe(1);
    const roles = run('d', '2026-12-09T00:00:00.000Z', { datasets: { ...DS, projectRoles: 'PARTIAL' } }); expect(grantsComplete(roles)).toBe(false); expect(pairVerdict(r1, roles).comparability).toBe('NOT_COMPARABLE');
  });
  it('truncated history is PARTIAL_HISTORY even when every pair compares; one complete collection is a SINGLE_OBSERVATION; none is NONE', () => {
    expect(historyOf(input([r2, r1], { historyTruncated: true })).state).toBe('PARTIAL_HISTORY'); expect(historyOf(input([r1])).state).toBe('SINGLE_OBSERVATION');
    expect(historyOf(input([run('a', '2026-12-01T00:00:00.000Z', { grantsStatus: 'PARTIAL', projectsNotEvaluated: 1 })])).state).toBe('PARTIAL_HISTORY'); expect(historyOf(input([])).state).toBe('NONE');
  });
  it('pairs are bounded and ordered oldest to newest; collections without permission datasets are disclosed, not counted as history', () => {
    const many = Array.from({ length: 20 }, (_, i) => run(String.fromCharCode(97 + i), `2026-11-${String(30 - i).padStart(2, '0')}T00:00:00.000Z`));
    const h = historyOf(input(many, { nonDeepRuns: 3 })); expect(h.pairs.length).toBe(12); expect(h.pairs[0].toUtc < h.pairs[11].toUtc).toBe(true); expect(h.nonDeepRuns).toBe(3);
  });
});

describe('display: honest words only', () => {
  it('every layer row carries its state word; NOT_READ / NOT_COLLECTED / UNREADABLE are never worded as no access, and nothing claims compliance', () => {
    const d = accessCoverageDisplay(coverageOf(input([run('a', '2026-12-02T00:00:00.000Z', { grantsStatus: 'PARTIAL', projectsNotEvaluated: 1 }), run('b', '2026-12-01T00:00:00.000Z')])));
    const t = JSON.stringify(d); expect(t).toMatch(/not read/); expect(t).toMatch(/not collected/); expect(t).toMatch(/partly read/); expect(t).toMatch(/Not comparable/); expect(t).toMatch(/NOT fully known/);
    expect(t).not.toMatch(/nobody has access|no one has access|all clear|compliant|certified|guarantee/i);
    const rows = d.sections.find((s) => s.heading.startsWith('Layers'))!.rows; expect(rows.every((r) => /: (evaluated|partly read|not collected|not permitted|not read|unreadable)$/.test(r.label))).toBe(true);
  });
  it('NOT_AVAILABLE says nothing is shown rather than an empty result', () => { expect(JSON.stringify(accessCoverageDisplay(coverageOf(input([]))))).toMatch(/Nothing is shown rather than an empty result that could be mistaken for no access/); });
});
