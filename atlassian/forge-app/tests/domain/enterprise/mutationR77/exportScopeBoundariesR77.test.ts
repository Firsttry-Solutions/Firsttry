/**
 * R77 mutation triage for the export-scope boundary (disclosure control). Each assertion pins one decision the survivors showed was unguarded:
 * the admin scope value, normalisation of viewerRestricted, isFullScope, grants without export, every checkSession refusal separately, project-scoped filtering
 * (kept AND excluded records) and the IN_SCOPE / FILTERED_TO_SCOPE declaration.
 */
import { describe, it, expect } from 'vitest';
import { ADMIN_EXPORT_SCOPE, EXPORT_EVIDENCE_CLASSES, normaliseScope, isFullScope, scopeFromGrant, scopeRevisionOf, scopeDigestOf, bindingOf, checkSession, inScope, createScopeFilter, type ExportScope, type GrantLike } from '../../../../src/domain/enterprise/exportScope';

const T = 'tenant-a'; const NOW = 5_000;
const grant = (o: Partial<GrantLike> = {}): GrantLike => ({ grantId: 'g1', tenantId: T, classes: ['SNAPSHOTS', 'PACKS'], campaigns: ['c1'], exportAllowed: true, grantedAtMs: 1_000, expiresAtMs: 9_000, revokedAtMs: null, projects: ['p1'], ...o });
const bound = (g: GrantLike) => bindingOf(scopeFromGrant(g)!)!;
const scope = (o: Partial<ExportScope> = {}): ExportScope => ({ classes: [...EXPORT_EVIDENCE_CLASSES], projectIds: 'ALL', campaignIds: 'ALL', viewerRestricted: false, delegationRef: null, ...o });

describe('admin scope and normalisation', () => {
  it('the administrator scope is unrestricted, full, undelegated', () => {
    expect(ADMIN_EXPORT_SCOPE.viewerRestricted).toBe(false); expect(ADMIN_EXPORT_SCOPE.delegationRef).toBeNull(); expect(isFullScope(ADMIN_EXPORT_SCOPE)).toBe(true);
  });
  it('normaliseScope keeps viewerRestricted true as true and anything else as false', () => {
    expect(normaliseScope(scope({ viewerRestricted: true })).viewerRestricted).toBe(true);
    expect(normaliseScope(scope({ viewerRestricted: false })).viewerRestricted).toBe(false);
    expect(normaliseScope(scope({ viewerRestricted: 'yes' as never })).viewerRestricted).toBe(false);
  });
  it('isFullScope needs ALL four properties: every class, ALL projects, ALL campaigns, not viewer-restricted', () => {
    expect(isFullScope(scope())).toBe(true);
    expect(isFullScope(scope({ classes: ['SNAPSHOTS'] }))).toBe(false);
    expect(isFullScope(scope({ projectIds: ['p1'] }))).toBe(false);
    expect(isFullScope(scope({ campaignIds: ['c1'] }))).toBe(false);
    expect(isFullScope(scope({ viewerRestricted: true }))).toBe(false);
    expect(isFullScope(scope({ projectIds: ['p1'], campaignIds: ['c1'], viewerRestricted: true, classes: ['SNAPSHOTS'] }))).toBe(false);
  });
});

describe('scopeFromGrant', () => {
  it('a grant without exportAllowed yields NO export scope (null, not an object)', () => { expect(scopeFromGrant(grant({ exportAllowed: false }))).toBeNull(); });
  it('an export-allowed grant yields a viewer-restricted scope bound to the grant', () => {
    const s = scopeFromGrant(grant())!; expect(s.viewerRestricted).toBe(true); expect(s.projectIds).toEqual(['p1']); expect(s.campaignIds).toEqual(['c1']); expect(s.delegationRef?.grantId).toBe('g1');
  });
});

describe('checkSession refuses each change on its own', () => {
  const g = grant(); const b = bound(g);
  it('the unchanged grant is ok', () => { expect(checkSession(b, g, T, NOW)).toEqual({ ok: true }); });
  it('no binding', () => { expect(checkSession(null, g, T, NOW)).toEqual({ ok: false, code: 'SESSION_NOT_BOUND' }); });
  it('grant gone', () => { expect(checkSession(b, null, T, NOW)).toEqual({ ok: false, code: 'GRANT_GONE' }); });
  it('tenant mismatch on the live grant ONLY, on the binding ONLY, and on the caller only', () => {
    expect(checkSession(b, grant({ tenantId: 'tenant-b' }), T, NOW)).toEqual({ ok: false, code: 'TENANT_MISMATCH' });
    expect(checkSession({ ...b, tenantId: 'tenant-b' }, g, T, NOW)).toEqual({ ok: false, code: 'TENANT_MISMATCH' });
    expect(checkSession(b, g, 'tenant-b', NOW)).toEqual({ ok: false, code: 'TENANT_MISMATCH' });
  });
  it('different grant id', () => { expect(checkSession(b, grant({ grantId: 'g2' }), T, NOW)).toEqual({ ok: false, code: 'GRANT_CHANGED' }); });
  it('revoked', () => { expect(checkSession(b, grant({ revokedAtMs: 4_000 }), T, NOW)).toEqual({ ok: false, code: 'GRANT_REVOKED' }); });
  it('expired (boundary included) and not yet granted', () => {
    expect(checkSession(b, g, T, 9_000)).toEqual({ ok: false, code: 'GRANT_EXPIRED' });
    expect(checkSession(b, g, T, 999)).toEqual({ ok: false, code: 'GRANT_EXPIRED' });
    expect(checkSession(b, g, T, 1_000)).toEqual({ ok: true }); expect(checkSession(b, g, T, 8_999)).toEqual({ ok: true });
  });
  it('export no longer allowed', () => { expect(checkSession(b, grant({ exportAllowed: false }), T, NOW)).toEqual({ ok: false, code: 'EXPORT_NOT_GRANTED' }); });
  it('same grant id but a changed definition (scope reduction) is GRANT_CHANGED', () => {
    expect(scopeRevisionOf(grant({ classes: ['SNAPSHOTS'] }))).not.toBe(scopeRevisionOf(g));
    expect(checkSession(b, grant({ classes: ['SNAPSHOTS'] }), T, NOW)).toEqual({ ok: false, code: 'GRANT_CHANGED' });
  });
  it('a binding whose scope digest differs from the live scope is SCOPE_CHANGED even when the revision matches', () => {
    expect(checkSession({ ...b, scopeDigest: scopeDigestOf(scope()) }, g, T, NOW)).toEqual({ ok: false, code: 'SCOPE_CHANGED' });
  });
});

describe('project-scoped filtering', () => {
  const s = scope({ projectIds: ['p1', 'p2'] });
  it('inScope keeps a record in a listed project, drops other and unattributable projects', () => {
    expect(inScope(s, { projectId: 'p1', campaignId: null })).toBe(true);
    expect(inScope(s, { projectId: 'p3', campaignId: null })).toBe(false);
    expect(inScope(s, { projectId: null, campaignId: null })).toBe(false);
    expect(inScope(scope({ campaignIds: ['c1'] }), { projectId: null, campaignId: 'c1' })).toBe(true);
    expect(inScope(scope({ campaignIds: ['c1'] }), { projectId: null, campaignId: 'c2' })).toBe(false);
    expect(inScope(scope({ campaignIds: ['c1'] }), { projectId: null, campaignId: null })).toBe(false);
  });
  it('section() delivers only in-scope records and declares FILTERED_TO_SCOPE for a project-only restriction (campaigns ALL)', () => {
    const rows = [{ id: 1, p: 'p1' }, { id: 2, p: 'p3' }, { id: 3, p: null }, { id: 4, p: 'p2' }];
    const out = createScopeFilter(s).section('s', 'AUDIT_HISTORY', rows, (r) => ({ projectId: r.p, campaignId: null }));
    expect(out.records.map((r) => r.id)).toEqual([1, 4]); expect(out.declaration).toMatchObject({ status: 'PRESENT', reason: 'FILTERED_TO_SCOPE', recordCount: 2 });
  });
  it('a campaign-only restriction is also FILTERED_TO_SCOPE; an unrestricted project/campaign scope is IN_SCOPE', () => {
    const rows = [{ c: 'c1' }, { c: 'c2' }];
    expect(createScopeFilter(scope({ campaignIds: ['c1'] })).section('s', 'PACKS', rows, (r) => ({ projectId: null, campaignId: r.c })).declaration.reason).toBe('FILTERED_TO_SCOPE');
    expect(createScopeFilter(scope({ classes: ['PACKS'] })).section('s', 'PACKS', rows, () => ({ projectId: null, campaignId: null })).declaration).toMatchObject({ reason: 'IN_SCOPE', recordCount: 2 });
  });
});
