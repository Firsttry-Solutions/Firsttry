/** WS6 (XP22 ranks 4-6) GitHub / GitLab seat-waste and Entra role-shape fixtures. FAKE fixtures; no platform support claimed. */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { mapCollaborators, mapCopilotSeats } from '../../../src/domain/platform/adapters/github';
import { GITLAB_ACTIVITY_WINDOW_DAYS, mapBillableMembers, mapMembersAll } from '../../../src/domain/platform/adapters/gitlab';
import { evaluateStalePrivilege, mapRoleGrants, parseRoleDefinitions, parseUsersSignIn } from '../../../src/domain/platform/adapters/entra';
import { computeLicenceWaste } from '../../../src/domain/platform/licenceWaste';
import { countByProvenance, validateGrant } from '../../../src/domain/platform';
import { ENTRA, GH_COLLABORATORS, GH_COPILOT_SEATS, GL_BILLABLE, GL_MEMBERS_ALL, ROLE_ASSIGNMENTS, ROLE_DEFS, ROLE_ELIGIBLE, SENTINELS, USERS_SIGNIN } from '../../support/platform/vcsEntraFixtures.mts';

const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'vcs-test-secret').update(m).digest('hex') };
const NOW = '2026-12-10T00:00:00Z';
const leaks = (x: unknown) => { const b = JSON.stringify(x); return SENTINELS.filter((s) => b.includes(s)); };

describe('GitHub', () => {
  const c = { org: 'fake-org', nowUtc: NOW, hmac, pageComplete: true };
  it('collaborators: highest effective role only, so every grant is source=UNKNOWN; custom role names pass; no login or e-mail stored', () => {
    const r = mapCollaborators({ id: 555, name: 'alpha' }, GH_COLLABORATORS, c);
    expect(r.coverage).toBe('COMPLETE'); expect(r.grants.map((g) => g.effectiveLevel).sort()).toEqual(['Custom Auditor', 'admin', 'read', 'write']);
    expect(countByProvenance(r.grants)).toEqual({ DIRECT: 0, GROUP: 0, INHERITED: 0, UNKNOWN: 4 }); for (const g of r.grants) expect(validateGrant(g).ok).toBe(true);
    expect(leaks(r)).toEqual([]);
    const lying = mapCollaborators({ id: 555, name: 'alpha' }, [{ ...GH_COLLABORATORS[0], source: 'direct', direct: true }], c); expect(lying.grants[0].source).toBe('UNKNOWN');
  });
  it('hostile collaborators: bad ids/roles skipped; a next page makes it PARTIAL; wrong shapes FAILED; bad repo id throws', () => {
    const r = mapCollaborators({ id: 555, name: 'alpha' }, [{ id: 'x', role_name: 'admin' }, { id: 1, role_name: '<script>' }, { id: -4, role_name: 'read' }, null, { id: 7, role_name: 'read' }], { ...c, pageComplete: false });
    expect(r.grants.length).toBe(1); expect(r.skipped).toBe(4); expect(r.coverage).toBe('PARTIAL'); expect(r.reasons).toEqual(['MORE_PAGES_NOT_FETCHED', 'RECORDS_SKIPPED_MALFORMED']);
    for (const b of [null, {}, 'x', 5]) expect(mapCollaborators({ id: 555, name: 'a' }, b, c).coverage).toBe('FAILED');
    expect(() => mapCollaborators({ id: 0, name: 'a' }, [], c)).toThrow('REPO_ID_INVALID');
  });
  it('Copilot seat waste: pending-cancellation excluded, null activity UNKNOWN (never inactive), inactive counted as a lower bound; price only if owner-entered', () => {
    const s = mapCopilotSeats(GH_COPILOT_SEATS, c);
    expect(s.holders.length).toBe(4); expect(s.pendingCancellation).toBe(1); expect(s.coverage).toBe('PARTIAL'); expect(s.reasons).toContain('ACTIVITY_DATE_INVALID'); expect(leaks(s)).toEqual([]);
    const w = computeLicenceWaste({ products: [s.product], holders: s.holders, activityWindowDays: 90, inactiveThresholdDays: 60, asOfUtc: NOW, prices: { [s.product.id]: { amount: '19', currency: 'USD', period: 'MONTH' } } }); if (!w.ok) throw new Error('x');
    expect(w.products[0]).toMatchObject({ enabledUnits: null, consumedUnits: 4, unassignedUnits: null, inactiveHolders: 1, inactiveBasis: 'LOWER_BOUND' });
    expect(w.products[0].cost).toMatchObject({ unassignedMinor: null, inactiveMinor: '19.00', label: 'POTENTIAL, UNVERIFIED' });
    const noPrice = computeLicenceWaste({ products: [s.product], holders: s.holders, activityWindowDays: 90, inactiveThresholdDays: 60, asOfUtc: NOW }); if (!noPrice.ok) throw new Error('x'); expect(noPrice.products[0].cost).toBeNull();
    expect(mapCopilotSeats({ seats: 'x' }, c).coverage).toBe('FAILED');
  });
});

describe('GitLab', () => {
  const c = { group: { id: 77, path: 'fake-group' }, nowUtc: NOW, hmac, pageComplete: true };
  it('members/all: numeric access levels map to names; effective level only so source=UNKNOWN; non-active members excluded and disclosed', () => {
    const r = mapMembersAll(GL_MEMBERS_ALL, c);
    expect(r.grants.map((g) => g.effectiveLevel).sort()).toEqual(['DEVELOPER', 'GUEST', 'OWNER']); expect(r.coverage).toBe('PARTIAL'); expect(r.reasons).toEqual(['NON_ACTIVE_MEMBERS_EXCLUDED']);
    expect(countByProvenance(r.grants).UNKNOWN).toBe(3); for (const g of r.grants) expect(validateGrant(g).ok).toBe(true); expect(leaks(r)).toEqual([]);
    expect(mapMembersAll([{ id: 1, access_level: 30 }, { id: 2, access_level: 35 }, { id: 3, access_level: '30' }, { id: 0, access_level: 30 }, { id: 4, access_level: 999 }], c).skipped).toBe(4);
    expect(mapMembersAll({}, c).coverage).toBe('FAILED'); expect(mapMembersAll([{ id: 1, access_level: 30 }], { ...c, pageComplete: false }).reasons).toContain('MORE_PAGES_NOT_FETCHED');
  });
  it('billable seat waste: never-active (null) is proven inactive without a window; invalid date is UNKNOWN; duplicate ids skipped; seats purchased unknown so unassigned is null', () => {
    const b = mapBillableMembers(GL_BILLABLE, c);
    expect(b.holders.length).toBe(4); expect(b.skipped).toBe(1); expect(b.coverage).toBe('PARTIAL'); expect(leaks(b)).toEqual([]);
    const w = computeLicenceWaste({ products: [b.product], holders: b.holders, activityWindowDays: GITLAB_ACTIVITY_WINDOW_DAYS, inactiveThresholdDays: 90, asOfUtc: NOW }); if (!w.ok) throw new Error('x');
    expect(w.products[0]).toMatchObject({ consumedUnits: 4, unassignedUnits: null, inactiveHolders: 2, inactiveBasis: 'LOWER_BOUND' });   // b2 (2026-06-01) and b3 (never); b4 undecidable
    expect(w.unknown.some((u) => u.reason.startsWith('ACTIVITY_UNKNOWN_OR_INVALID'))).toBe(true);
    expect(mapBillableMembers([{ id: 1 }], c).skipped).toBe(1);   // key last_activity_on absent: not assumed null
  });
});

describe('Entra ID', () => {
  const roles = parseRoleDefinitions(ROLE_DEFS); const su = parseUsersSignIn(USERS_SIGNIN);
  const c = { tenant: ENTRA.TENANT, nowUtc: NOW, hmac, roles, userIds: new Set(su.users.keys()) };
  it('role definitions: isPrivileged only when a boolean is present (otherwise null = unclassified)', () => {
    expect(roles.get(ENTRA.RD_GA)!.isPrivileged).toBe(true); expect(roles.get(ENTRA.RD_READER)!.isPrivileged).toBe(false); expect(roles.get(ENTRA.RD_NEW)!.isPrivileged).toBeNull();
  });
  it('active assignments have UNKNOWN provenance; eligible instances carry documented memberType provenance; unknown memberType stays UNKNOWN; group principals are not mapped to people', () => {
    const a = mapRoleGrants('ACTIVE_ASSIGNMENTS', ROLE_ASSIGNMENTS, c), e = mapRoleGrants('ELIGIBLE_INSTANCES', ROLE_ELIGIBLE, c);
    expect(a.grants.length).toBe(4); expect(a.reasons).toEqual(['PRINCIPAL_NOT_A_KNOWN_USER']); expect(a.coverage).toBe('PARTIAL');
    expect(a.grants.every((g) => g.source === 'UNKNOWN' && g.activation === 'ACTIVE')).toBe(true);
    expect(e.grants.map((g) => g.source).sort()).toEqual(['DIRECT', 'GROUP', 'UNKNOWN']); expect(e.grants.every((g) => g.activation === 'ELIGIBLE')).toBe(true);
    for (const g of [...a.grants, ...e.grants]) expect(validateGrant(g).ok).toBe(true); expect(leaks([a, e])).toEqual([]);
    // active and eligible grants for the same person+role are distinct keys (eligible is not standing)
    expect(a.grants.some((g) => g.resource.id!.includes('@/administrativeUnits/au-1'))).toBe(true);
  });
  it('stale-privilege policy: standing privileged role + old sign-in = STALE; unknown sign-in is UNKNOWN (not stale); eligible-only is not standing; unclassified roles are counted, not flagged', () => {
    const a = mapRoleGrants('ACTIVE_ASSIGNMENTS', ROLE_ASSIGNMENTS, c), e = mapRoleGrants('ELIGIBLE_INSTANCES', ROLE_ELIGIBLE, c);
    const r = evaluateStalePrivilege({ grants: [...a.grants, ...e.grants], roles, signIns: su.users, hmac, tenant: ENTRA.TENANT, asOfUtc: NOW, staleDays: 90 });
    const codes = r.findings.map((f) => `${f.code}:${f.role}`).sort();
    expect(codes).toEqual(['STALE_PRIVILEGE:Global Administrator', 'STANDING_PRIVILEGE:Global Administrator', 'STANDING_PRIVILEGE:Global Administrator']);
    expect(r.unclassifiedRoles).toBe(1);
    const unknownFor = evaluateStalePrivilege({ grants: a.grants, roles, signIns: new Map(), hmac, tenant: ENTRA.TENANT, asOfUtc: NOW, staleDays: 90 });
    expect(unknownFor.findings.filter((f) => f.code === 'SIGNIN_ACTIVITY_UNKNOWN').length).toBe(2); expect(unknownFor.findings.some((f) => f.code === 'STALE_PRIVILEGE')).toBe(false);
    expect(() => evaluateStalePrivilege({ grants: [], roles, signIns: su.users, hmac, tenant: ENTRA.TENANT, asOfUtc: 'x', staleDays: 90 })).toThrow('POLICY_INPUT_INVALID');
    expect(() => evaluateStalePrivilege({ grants: [], roles, signIns: su.users, hmac, tenant: ENTRA.TENANT, asOfUtc: NOW, staleDays: 0 })).toThrow('POLICY_INPUT_INVALID');
  });
  it('sign-in parse: missing property is UNKNOWN; present with all-null is "never signed in"; falls back to the later of the other two timestamps; invalid strings ignored', () => {
    const p = parseUsersSignIn({ value: [{ id: ENTRA.U[0] }, { id: ENTRA.U[1], signInActivity: { lastSuccessfulSignInDateTime: null, lastSignInDateTime: null } }, { id: ENTRA.U[2], signInActivity: { lastSignInDateTime: '2026-01-01T00:00:00Z', lastNonInteractiveSignInDateTime: '2026-05-01T00:00:00Z', lastSuccessfulSignInDateTime: 'garbage' } }, { id: 'no' }] });
    expect(p.users.get(ENTRA.U[0])).toEqual({ lastSignInUtc: null, known: false }); expect(p.users.get(ENTRA.U[1])).toEqual({ lastSignInUtc: null, known: true }); expect(p.users.get(ENTRA.U[2])!.lastSignInUtc).toBe('2026-05-01T00:00:00Z'); expect(p.skipped).toBe(1);
  });
  it('hostile: bad ids/scopes skipped; prototype keys ignored; wrong shapes FAILED', () => {
    const bad = { value: [{ principalId: ENTRA.U[0], roleDefinitionId: ENTRA.RD_GA, directoryScopeId: 'no-slash' }, { principalId: 'x', roleDefinitionId: ENTRA.RD_GA, directoryScopeId: '/' }, { principalId: ENTRA.U[0], roleDefinitionId: ENTRA.RD_GA, directoryScopeId: '/' }] };
    const r = mapRoleGrants('ACTIVE_ASSIGNMENTS', bad, c); expect(r.grants.length).toBe(1); expect(r.skipped).toBe(2);
    expect(mapRoleGrants('ACTIVE_ASSIGNMENTS', JSON.parse('{"__proto__":{"value":[]}}'), c).coverage).toBe('FAILED');
    for (const b of [null, 5, [], { value: 'x' }]) expect(mapRoleGrants('ELIGIBLE_INSTANCES', b, c).coverage).toBe('FAILED');
  });
});
