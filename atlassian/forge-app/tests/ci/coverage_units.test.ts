/** Unit tests for the pure coverage and finding-lifecycle rules (no Jira, no storage). */
import { describe, it, expect } from 'vitest';
import { projectPageVerdict, evaluateProjectCoverage, evaluateAccountCoverage, evaluateGrantDatasets, buildCoverage, overallState, legacyCoverage, projectIdentity, retryAfterSeconds, httpFailureCode, MAX_NOT_VISIBLE_KEYS, type Listing } from '../../src/resolvers/coverage';
import { schemeProblem, buildProjectAccess } from '../../src/resolvers/accessGrants';
import { classifyFindings, compareFindings, findingKeyIndex } from '../../src/resolvers/findingLifecycle';

const L = (ids: number[], extra: Partial<Listing> = {}): Listing => ({ items: ids.map(i => ({ id: String(i), key: `K${i}` })), pages: 1, anomaly: null, reportedTotal: ids.length, failure: null, ...extra });
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

describe('projectPageVerdict', () => {
  it.each([
    [10, 10, true, 10, 'END', null],
    [10, 10, undefined, undefined, 'CONTINUE', null],
    [10, 10, false, 25, 'CONTINUE', null],
    [10, 10, true, 25, 'END', 'LAST_PAGE_BEFORE_TOTAL'],
    [10, 0, false, 25, 'END', 'EMPTY_PAGE_NOT_LAST'],
    [10, 0, undefined, 25, 'END', 'EMPTY_PAGE_BEFORE_TOTAL'],
    [0, 0, true, 0, 'END', null],
    [0, 0, undefined, undefined, 'END', null],
    [30, 10, true, 25, 'END', 'TOTAL_EXCEEDED'],
    [25, 10, false, 25, 'END', 'TOTAL_REACHED_BEFORE_LAST'],
    [25, 10, undefined, 25, 'END', null],
  ] as any[])('collected=%s page=%s isLast=%s total=%s => %s %s', (c, n, last, total, next, anomaly) => expect(projectPageVerdict(c, n, last, total)).toEqual({ next, anomaly }));
});

describe('evaluateProjectCoverage (by project ID set, never by count)', () => {
  it('COMPLETE only when both listings returned the same IDs', () => expect(evaluateProjectCoverage(L(range(1, 5)), { attempted: true, listing: L(range(1, 5)) })).toMatchObject({ state: 'COMPLETE', reason: null, appCount: 5, adminCount: 5, notVisibleToAppCount: 0, archivedDeletedCovered: false }));
  it('PARTIAL when the app listing is a strict subset: counts and keys of the missing projects', () => {
    const c = evaluateProjectCoverage(L(range(1, 5)), { attempted: true, listing: L(range(1, 9)) });
    expect(c).toMatchObject({ state: 'PARTIAL', reason: 'PROJECTS_NOT_VISIBLE_TO_APP', notVisibleToAppCount: 4, notVisibleToAppKeys: ['K6', 'K7', 'K8', 'K9'] });
  });
  it('equal counts, different identifiers => UNKNOWN (admin listing not a superset), never COMPLETE', () => {
    const c = evaluateProjectCoverage(L(range(1, 5)), { attempted: true, listing: L(range(3, 7)) });
    expect(c.appCount).toBe(c.adminCount);
    expect(c).toMatchObject({ state: 'UNKNOWN', reason: 'ADMIN_LISTING_NOT_SUPERSET_OF_APP_LISTING', appOnlyCount: 2 });
  });
  it('keys of missing projects are capped but the count is exact', () => {
    const c = evaluateProjectCoverage(L([1]), { attempted: true, listing: L(range(1, 300)) });
    expect(c.notVisibleToAppCount).toBe(299); expect((c.notVisibleToAppKeys as string[]).length).toBe(MAX_NOT_VISIBLE_KEYS);
  });
  it('no administrator listing => UNKNOWN; failed => FAILED with the code and Retry-After; anomaly => UNKNOWN', () => {
    expect(evaluateProjectCoverage(L([1]), { attempted: false, listing: null })).toMatchObject({ state: 'UNKNOWN', reason: 'ADMIN_LISTING_NOT_ATTEMPTED' });
    expect(evaluateProjectCoverage(L([1]), { attempted: true, listing: L([1], { failure: { code: 'RATE_LIMITED', retryAfterSeconds: 30 } }) })).toMatchObject({ state: 'FAILED', reason: 'ADMIN_LISTING_RATE_LIMITED', retryAfterSeconds: 30 });
    expect(evaluateProjectCoverage(L([1]), { attempted: true, listing: L([1], { anomaly: 'REPEATED_PAGE' }) })).toMatchObject({ state: 'UNKNOWN', reason: 'ADMIN_LISTING_REPEATED_PAGE' });
    expect(evaluateProjectCoverage(L([1], { anomaly: 'EMPTY_PAGE_NOT_LAST' }), { attempted: true, listing: L([1]) })).toMatchObject({ state: 'UNKNOWN', reason: 'APP_LISTING_EMPTY_PAGE_NOT_LAST' });
  });
  it('an empty site (zero projects in both listings) is COMPLETE', () => expect(evaluateProjectCoverage(L([]), { attempted: true, listing: L([]) }).state).toBe('COMPLETE'));
  it('falls back to the key when no ID is returned', () => expect(projectIdentity({ key: 'ABC' })).toBe('key:ABC'));
});

describe('accounts, grants datasets and overall', () => {
  it('accounts: COMPLETE on a clean empty-page end; UNKNOWN on repeated records', () => {
    expect(evaluateAccountCoverage({ pages: 3, collected: 100, anomaly: null }).state).toBe('COMPLETE');
    expect(evaluateAccountCoverage({ pages: 3, collected: 100, anomaly: 'REPEATED_RECORDS' })).toMatchObject({ state: 'UNKNOWN', reason: 'ACCOUNT_LISTING_REPEATED_RECORDS' });
  });
  it('grants: complete, partial by scheme-mapping failure, partial by role failure, schemes failed, not attempted', () => {
    const ok = evaluateGrantDatasets({ status: 'EVALUATED', schemesRead: 2, projectsEvaluated: 5, projectsFailed: 0, failedByCode: {} });
    expect([ok.permissionSchemes.state, ok.projectSchemeMapping.state, ok.projectRoles.state]).toEqual(['COMPLETE', 'COMPLETE', 'COMPLETE']);
    const map = evaluateGrantDatasets({ status: 'PARTIAL', schemesRead: 2, projectsEvaluated: 4, projectsFailed: 1, failedByCode: { PROJECT_SCHEME_HTTP_403: 1 } });
    expect([map.projectSchemeMapping.state, map.projectRoles.state]).toEqual(['PARTIAL', 'PARTIAL']);
    const role = evaluateGrantDatasets({ status: 'PARTIAL', schemesRead: 2, projectsEvaluated: 4, projectsFailed: 1, failedByCode: { PROJECT_ROLES_HTTP_429: 1 } });
    expect([role.projectSchemeMapping.state, role.projectRoles.state]).toEqual(['COMPLETE', 'PARTIAL']);
    const budget = evaluateGrantDatasets({ status: 'PARTIAL', schemesRead: 2, projectsEvaluated: 4, projectsFailed: 3, failedByCode: { TIME_BUDGET_EXCEEDED: 3 } });
    expect(budget.projectSchemeMapping.state).toBe('PARTIAL');
    const schemes = evaluateGrantDatasets({ status: 'NOT_EVALUATED', reason: 'PERMISSION_SCHEMES_HTTP_403', schemesRead: 0, projectsEvaluated: 0, projectsFailed: 0, failedByCode: {} });
    expect([schemes.permissionSchemes.state, schemes.projectSchemeMapping.state, schemes.projectRoles.state]).toEqual(['FAILED', 'FAILED', 'FAILED']);
    expect(evaluateGrantDatasets({ status: 'NOT_EVALUATED', reason: 'PROJECT_LIMIT_EXCEEDED' }).permissionSchemes.state).toBe('UNKNOWN');
    expect(evaluateGrantDatasets(null).projectRoles.state).toBe('UNKNOWN');
  });
  it('overall is the least favourable dataset: COMPLETE only when all are COMPLETE', () => {
    const base = buildCoverage({ accounts: evaluateAccountCoverage({ pages: 1, collected: 1, anomaly: null }), projects: evaluateProjectCoverage(L([1]), { attempted: true, listing: L([1]) }), grants: { status: 'EVALUATED', schemesRead: 1, projectsEvaluated: 1, projectsFailed: 0, failedByCode: {} } });
    expect(base.overall).toBe('COMPLETE');
    for (const [k, s, w] of [['accounts', 'PARTIAL', 'PARTIAL'], ['projects', 'UNKNOWN', 'UNKNOWN'], ['projectRoles', 'FAILED', 'FAILED']] as any[]) expect(overallState({ ...base, [k]: { ...(base as any)[k], state: s } } as any)).toBe(w);
  });
  it('legacy coverage is UNKNOWN throughout and carries the exact statement', () => {
    const l = legacyCoverage();
    expect(l).toMatchObject({ legacy: true, overall: 'UNKNOWN', statement: 'legacy: completeness asserted by the earlier version, not verified' });
  });
  it('rate-limit helpers', () => {
    expect(httpFailureCode(429)).toBe('RATE_LIMITED'); expect(httpFailureCode(403)).toBe('HTTP_403');
    expect(retryAfterSeconds({ headers: { get: () => '30' } })).toBe(30); expect(retryAfterSeconds({ headers: { get: () => 'soon' } })).toBeNull(); expect(retryAfterSeconds({})).toBeNull();
  });
});

describe('classifyFindings: the five lifecycle states (identity = project ID)', () => {
  const newer = (over: any = {}) => ({ grantsStatus: 'EVALUATED', hasCoverage: true, permissionSchemesState: 'COMPLETE', identityComplete: true, inventoryIds: new Set(['1', '2', '3']), evaluatedIds: new Set(['1', '2']), findingIdentities: new Set(['PUBLIC_PROJECT_ACCESS:1']), ...over });
  const ids = { A: '1', B: '2', C: '3', Z: '26' };
  const older = ['PUBLIC_PROJECT_ACCESS:A', 'PUBLIC_PROJECT_ACCESS:B', 'PUBLIC_PROJECT_ACCESS:C', 'PUBLIC_PROJECT_ACCESS:Z'];
  it('RISK_REMAINS, RESOLVED_VERIFIED, VERIFICATION_FAILED, NOT_VISIBLE', () => {
    expect(classifyFindings(older, ids, newer())).toEqual({ riskRemains: ['PUBLIC_PROJECT_ACCESS:A'], resolved: ['PUBLIC_PROJECT_ACCESS:B'], verificationFailed: ['PUBLIC_PROJECT_ACCESS:C'], notVisible: ['PUBLIC_PROJECT_ACCESS:Z'], coverageIncomplete: [] });
  });
  it('COVERAGE_INCOMPLETE: no identity recorded for the earlier finding, legacy/unavailable newer evidence, ambiguous newer identity, or schemes not read', () => {
    for (const [i, n] of [[ids, newer({ hasCoverage: false })], [ids, null], [ids, newer({ permissionSchemesState: 'FAILED' })], [ids, newer({ identityComplete: false })], [undefined, newer()], [{}, newer()]] as any[]) {
      const c = classifyFindings(['PUBLIC_PROJECT_ACCESS:B'], i, n); expect(c.resolved).toEqual([]); expect(c.notVisible).toEqual([]); expect(c.coverageIncomplete.length).toBe(1);
    }
  });
  it('NOT_EVALUATED newer grants never resolve anything', () => expect(classifyFindings(['PUBLIC_PROJECT_ACCESS:B'], ids, newer({ grantsStatus: 'NOT_EVALUATED', evaluatedIds: new Set() })).verificationFailed.length).toBe(1));
  it('compareFindings refuses to verify against a payload that is not the newer snapshot, and refuses an earlier list that may be truncated', () => {
    const r = compareFindings({ findingKeys: ['X:A'], findingProjectIds: { A: '1' }, grantsStatus: 'EVALUATED' }, { snapshotId: 's2', findingKeys: [] }, { snapshotId: 's1', collection: { coverage: { version: 1 } } });
    expect(r).toMatchObject({ resolved: [], coverageIncomplete: ['X:A'], incompleteComparison: true });
    expect(compareFindings({ findingKeys: ['X:A'], grantsStatus: 'NOT_EVALUATED' }, { findingKeys: [] }, null)).toBeNull();
    const many = Array.from({ length: 300 }, (_, i) => `X:K${i}`);
    expect(compareFindings({ findingKeys: many, grantsStatus: 'EVALUATED' }, { snapshotId: 's', findingKeys: [] }, null)?.incompleteComparison).toBe(true);
  });
  it('findingKeyIndex flags the cut and records project IDs', () => {
    const f = { id: 'P', severity: 'HIGH', appliesTo: Array.from({ length: 301 }, (_, i) => `K${String(i).padStart(3, '0')}`) };
    const r = findingKeyIndex({ findings: [f, { id: 'I', severity: 'INFO', appliesTo: ['ZZ'] }] }, new Map([['K000', '7']]));
    expect(r.findingKeys.length).toBe(300); expect(r.findingKeysTruncated).toBe(true); expect(r.findingProjectIds).toEqual({ K000: '7' });
  });
});

describe('grant data shape: missing or malformed data is never an empty grant', () => {
  it('schemeProblem rejects a missing permissions list, a grant without holder/permission, and a role holder without a role id', () => {
    expect(schemeProblem({ permissions: [] })).toBeNull();
    expect(schemeProblem({ permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } }] })).toBeNull();
    for (const bad of [undefined, {}, { permissions: 'x' }, { permissions: [null] }, { permissions: [{ permission: 'BROWSE_PROJECTS' }] }, { permissions: [{ permission: 'ADMINISTER_PROJECTS', holder: { type: 'projectRole' } }] }]) expect(schemeProblem(bad as any), JSON.stringify(bad)).toBe('PROJECT_SCHEME_MALFORMED');
  });
  it('buildProjectAccess throws when a referenced role was not retrieved instead of dropping the grant', () => {
    const scheme = { id: '1', name: 's', permissions: [{ permission: 'ADMINISTER_PROJECTS', holder: { type: 'projectRole', parameter: '10002' } }] };
    expect(() => buildProjectAccess({ key: 'A', name: 'A', style: 'classic' }, scheme, new Map())).toThrow('PROJECT_ROLE_MISSING');
    expect(buildProjectAccess({ key: 'A', name: 'A', style: 'classic' }, scheme, new Map([['10002', { name: 'Admins', groups: ['g'], userCount: 0 }]])).administer.roles).toEqual(['Admins']);
  });
});

describe('CI audit gate (hostile audit phase 10): no silent catch-and-return-null in the new server modules', () => {
  it.each(['src/resolvers/coverage.ts', 'src/resolvers/findingLifecycle.ts'])('%s has no catch block that swallows the error and returns null', async (f) => {
    const { readFileSync } = await import('fs'); const { join } = await import('path');
    expect(readFileSync(join(__dirname, '../..', f), 'utf8')).not.toMatch(/catch\s*(\([^)]*\))?\s*\{\s*return\s+null/);
  });
  it('retryAfterSeconds still reads a valid header and ignores an absent or malformed one', () => {
    expect(retryAfterSeconds({ headers: { get: () => '7' } })).toBe(7);
    expect(retryAfterSeconds({ headers: { get: () => '-1' } })).toBeNull();
    expect(retryAfterSeconds(undefined)).toBeNull();
  });
});
