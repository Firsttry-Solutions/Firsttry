import { describe, it, expect } from 'vitest';
import { ADMIN_EXPORT_SCOPE, bindingOf, buildCoverageManifest, checkSession, createScopeFilter, intersectScopes, isWithin, scopeDigestOf, scopeFromGrant, scopeRevisionOf, type GrantLike } from '../../../src/domain/enterprise/exportScope';

const g: GrantLike = { grantId: 'ag_1', tenantId: 't1', classes: ['AUDIT_HISTORY'], campaigns: ['cmp_a'], exportAllowed: true, grantedAtMs: 1000, expiresAtMs: 9000, revokedAtMs: null };
const rec = (p: string | null, c: string | null) => ({ p, c });
const attr = (r: { p: string | null; c: string | null }) => ({ projectId: r.p, campaignId: r.c });

describe('exportScope', () => {
  it('filters BEFORE counting: counts and digest reflect only in-scope records', () => {
    const s = scopeFromGrant(g)!; const f = createScopeFilter(s);
    const a = f.section('decisions', 'AUDIT_HISTORY', [rec('P', 'cmp_a'), rec('P', 'cmp_b'), rec('P', null)], attr);
    const b = f.section('decisions', 'AUDIT_HISTORY', [rec('P', 'cmp_a'), rec('P', 'cmp_b'), rec('P', null), rec('Q', 'cmp_z'), rec('Q', 'cmp_y')], attr);
    expect(a.declaration.recordCount).toBe(1);
    expect(b.declaration).toEqual(a.declaration);           // out-of-scope records change nothing visible
  });
  it('class outside scope is ABSENT with a static reason; viewer-restricted jira section is UNKNOWN', () => {
    const f = createScopeFilter(scopeFromGrant(g)!);
    expect(f.section('rem', 'REMEDIATION_HISTORY', [rec(null, null)], attr).declaration).toMatchObject({ status: 'ABSENT', reason: 'CLASS_NOT_IN_SCOPE', recordCount: null });
    const f2 = createScopeFilter({ ...scopeFromGrant({ ...g, classes: ['REMEDIATION_HISTORY'], campaigns: [] })! });
    expect(f2.section('hist', 'REMEDIATION_HISTORY', [], attr, { viewerAuthorisedRequired: true }).declaration).toMatchObject({ status: 'UNKNOWN', reason: 'VIEWER_AUTHORISED_JIRA_ACCESS_UNAVAILABLE' });
  });
  it('snapshot evidence is not delivered for a restricted project/campaign scope', () => {
    const f = createScopeFilter(scopeFromGrant(g)!);
    expect(f.wholeSection('snap', 'AUDIT_HISTORY', { x: 1 }).declaration.reason).toBe('SNAPSHOT_EVIDENCE_NOT_FILTERABLE_BY_SCOPE');
    const full = createScopeFilter(ADMIN_EXPORT_SCOPE).wholeSection('snap', 'SNAPSHOTS', { x: 1 });
    expect(full.value).toEqual({ x: 1 });
  });
  it('intersection never widens; isWithin', () => {
    const a = scopeFromGrant(g)!; const i = intersectScopes(a, ADMIN_EXPORT_SCOPE);
    expect(isWithin(i, a)).toBe(true); expect(isWithin(ADMIN_EXPORT_SCOPE, a)).toBe(false);
    expect(intersectScopes(a, { ...ADMIN_EXPORT_SCOPE, classes: ['SNAPSHOTS'] }).classes).toEqual([]);
  });
  it('session binding: revoke, expiry, scope reduction (new grant), replay for another grant, tenant all end the session', () => {
    const b = bindingOf(scopeFromGrant(g)!);
    expect(checkSession(b, g, 't1', 2000)).toEqual({ ok: true });
    expect(checkSession(b, { ...g, revokedAtMs: 1500 }, 't1', 2000)).toMatchObject({ code: 'GRANT_REVOKED' });
    expect(checkSession(b, g, 't1', 9000)).toMatchObject({ code: 'GRANT_EXPIRED' });
    expect(checkSession(b, { ...g, grantId: 'ag_2', classes: [] }, 't1', 2000)).toMatchObject({ code: 'GRANT_CHANGED' });
    expect(checkSession(b, { ...g, campaigns: ['cmp_a', 'cmp_b'] }, 't1', 2000)).toMatchObject({ code: 'GRANT_CHANGED' });
    expect(checkSession(b, g, 't2', 2000)).toMatchObject({ code: 'TENANT_MISMATCH' });
    expect(checkSession(b, null, 't1', 2000)).toMatchObject({ code: 'GRANT_GONE' });
    expect(checkSession(null, g, 't1', 2000)).toMatchObject({ code: 'SESSION_NOT_BOUND' });
    expect(checkSession(b, { ...g, exportAllowed: false }, 't1', 2000)).toMatchObject({ code: 'EXPORT_NOT_GRANTED' });
  });
  it('manifest digest is deterministic and changes with scope', () => {
    const s = scopeFromGrant(g)!; const f = createScopeFilter(s); const p = { generatedAtUtc: '2026-01-01T00:00:00Z', heads: { audit: 'h1' } };
    const d = f.section('decisions', 'AUDIT_HISTORY', [rec('P', 'cmp_a')], attr).declaration;
    expect(buildCoverageManifest(s, [d], p).manifestDigest).toBe(buildCoverageManifest(s, [d], p).manifestDigest);
    expect(scopeDigestOf(s)).not.toBe(scopeDigestOf(ADMIN_EXPORT_SCOPE));
    expect(scopeRevisionOf(g)).not.toBe(scopeRevisionOf({ ...g, expiresAtMs: 8000 }));
  });
});
