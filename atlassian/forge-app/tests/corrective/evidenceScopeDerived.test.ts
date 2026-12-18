/** CORRECTIVE D9: Evidence Scope statements are derived from the same evidence record as "What was checked" (evaluation), for every evaluation state and for legacy records. */
import { describe, it, expect } from 'vitest';
import { buildEvidenceDocument } from '../../src/export/evidencePack';
import { deriveScopeStatements, applyDerivedScope } from '../../src/domain/evidenceScope';

const base = (grants?: Record<string, unknown>) => ({
  snapshotId: 'ft:snapshot:governance:1', siteId: 's',
  collection: { collectedAtUtc: '2026-12-18T06:46:00.000Z', durationMs: 1, usersPages: 1, projectsPages: 1, usersComplete: true, projectsComplete: true, jiraCalls: 3 },
  userBreakdown: { atlassian: 1, customer: 0, app: 0, other: 0, inactive: 0 }, totals: { totalUsers: 1, activeUsers: 1 },
  projectInventory: [{ key: 'A', name: 'A' }], evaluation: { globalAdmins: 'EVALUATED_BY_GROUP_NAME' }, exposure: { globalAdminCount: 1 },
  ...(grants ? { accessGrants: { schemesRead: 1, projectsEvaluated: 1, projectsFailed: 0, jiraCalls: 1, projects: [], groupProjectAccess: [], findings: [], limitations: [], ...grants } } : {}),
});
const ctx = { generatedAtUtc: '2026-12-18T07:00:00.000Z', appVersion: 'x', buildSha: 'x' };
const scopeOf = (s: any) => { const ev = buildEvidenceDocument(s, ctx); return { ev, scope: deriveScopeStatements({ evaluation: ev.evaluation, accessGrantsReason: ev.accessGrants.reason, kind: 'GOVERNANCE' }) }; };

describe('scope statements follow the evidence record', () => {
  it('legacy record without grants: NOT_EVALUATED, with the reason code, and no "evaluated" claim', () => {
    const { ev, scope } = scopeOf(base());
    expect(ev.evaluation.permissionSchemes).toBe('NOT_EVALUATED');
    expect(scope.excluded.join('|')).toMatch(/Permission schemes: not evaluated \(reason SNAPSHOT_PREDATES_ACCESS_GRANTS\)/);
    expect(scope.included.join('|')).not.toMatch(/evaluated/);
  });
  it('failed grants read (the hosted 404 case): NOT_EVALUATED with the failure reason, same wording source as What was checked', () => {
    const { ev, scope } = scopeOf(base({ status: 'NOT_EVALUATED', reason: 'PERMISSION_SCHEMES_HTTP_404' }));
    expect(ev.evaluation).toMatchObject({ permissionSchemes: 'NOT_EVALUATED', publicProjectAccess: 'NOT_EVALUATED' });
    expect(scope.excluded.join('|')).toMatch(/PERMISSION_SCHEMES_HTTP_404/);
  });
  it('EVALUATED grants: the statement moves to included and is NOT repeated as excluded', () => {
    const { ev, scope } = scopeOf(base({ status: 'EVALUATED' }));
    expect(ev.evaluation.permissionSchemes).toBe('EVALUATED');
    expect(scope.included).toContain('Permission schemes: evaluated');
    expect(scope.excluded.join('|')).not.toMatch(/Permission schemes/);
  });
  it('PARTIAL grants: reported as partly evaluated, never as evaluated or as plainly not evaluated', () => {
    const { ev, scope } = scopeOf(base({ status: 'PARTIAL', reason: 'SOME_PROJECTS_FAILED' }));
    expect(ev.evaluation.permissionSchemes).toBe('PARTIAL');
    expect(scope.excluded.join('|')).toMatch(/Permission schemes: only partly evaluated/);
    expect(scope.included.join('|')).not.toMatch(/Permission schemes/);
  });
  it('unknown state and missing record are UNKNOWN (never EVALUATED); a basic snapshot says the layer is not part of its type', () => {
    expect(deriveScopeStatements({ evaluation: { permissionSchemes: 'WEIRD' } }).excluded.join('|')).toMatch(/Permission schemes: evaluation state UNKNOWN/);
    expect(deriveScopeStatements({ evaluation: null, kind: 'GOVERNANCE' }).excluded.join('|')).toMatch(/UNKNOWN/);
    expect(deriveScopeStatements({ evaluation: null, kind: 'SEED' }).excluded.join('|')).toMatch(/not part of this snapshot type/);
  });
  it('applyDerivedScope drops the old static line and keeps the evaluation-independent lines', () => {
    const out = applyDerivedScope([{ scope: { included: ['a'], excluded: ['Issue contents', 'Permission schemes and public (anonymous) project access: not evaluated'] } }], () => ({ included: ['Permission schemes: evaluated'], excluded: [] }));
    expect(out[0].scope).toEqual({ included: ['a', 'Permission schemes: evaluated'], excluded: ['Issue contents'] });
  });
});
