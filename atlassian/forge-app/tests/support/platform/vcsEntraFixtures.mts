/**
 * WS6 FAKE GitHub, GitLab and Entra ID payloads (XP22 ranks 4-6). Shapes from priv/xplat/{github,gitlab,entra_id}_feasibility.md (earlier-session verification; docs hosts NOT reachable now, so not re-fetched).
 * UNVERIFIED: GitHub Copilot seat shape, GitLab last_activity_on format, Entra isPrivileged property. Every id, login, name, e-mail and date is invented. Sentinels sit in fields mappers must never copy.
 */
export const SENTINELS = ['fake-login-one', 'fake-login-two', 'Fake Person One', 'fake.one@example.invalid', 'fake.two@example.invalid', 'Fake Person Two', 'Fake Admin Person'];
// ---- GitHub
const gh = (id: number, login: string, role: string) => ({ login, id, node_id: `N${id}`, avatar_url: 'https://x.invalid/a.png', html_url: `https://github.invalid/${login}`, type: 'User', site_admin: false, permissions: { pull: true, triage: true, push: role !== 'read', maintain: role === 'maintain' || role === 'admin', admin: role === 'admin' }, role_name: role });
export const GH_COLLABORATORS = [gh(1001, 'fake-login-one', 'admin'), gh(1002, 'fake-login-two', 'write'), gh(1003, 'fake-login-three', 'read'), gh(1004, 'fake-login-four', 'Custom Auditor')];
const seat = (id: number, login: string, last: string | null, pending: string | null = null) => ({ created_at: '2026-01-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', pending_cancellation_date: pending, last_activity_at: last, last_activity_editor: 'vscode/1.90', plan_type: 'business', assignee: { login, id, type: 'User', html_url: `https://github.invalid/${login}`, email: `${login}@example.invalid` } });
/** s1 active, s2 inactive (2026-08-01), s3 null activity (UNKNOWN), s4 pending cancellation (excluded), s5 invalid date. */
export const GH_COPILOT_SEATS = { total_seats: 5, seats: [seat(2001, 'fake-login-one', '2026-12-08T10:00:00Z'), seat(2002, 'fake-login-two', '2026-08-01T10:00:00Z'), seat(2003, 'fake-login-three', null), seat(2004, 'fake-login-four', '2026-01-01T00:00:00Z', '2026-12-31'), seat(2005, 'fake-login-five', 'soon')] };
// ---- GitLab
const gl = (id: number, username: string, level: number, state = 'active') => ({ id, username, name: `Fake Person ${id}`, state, avatar_url: 'https://x.invalid/a.png', web_url: `https://gitlab.invalid/${username}`, access_level: level, created_at: '2026-01-01T00:00:00.000Z', expires_at: null, email: 'fake.one@example.invalid' });
export const GL_MEMBERS_ALL = [gl(3001, 'fake-login-one', 50), gl(3002, 'fake-login-two', 30), gl(3003, 'fake-login-three', 10), gl(3004, 'fake-login-four', 40, 'blocked')];
const bm = (id: number, username: string, last: string | null, type = 'group_member') => ({ id, username, name: `Fake Person ${id}`, state: 'active', avatar_url: 'x', web_url: 'x', last_activity_on: last, membership_type: type, removable: true, created_at: '2026-01-01T00:00:00.000Z', last_login_at: '2026-12-01T00:00:00.000Z' });
/** b1 active, b2 inactive (2026-06-01), b3 never active (null), b4 invalid date, b5 duplicate of b1. */
export const GL_BILLABLE = [bm(3001, 'fake-login-one', '2026-12-09'), bm(3002, 'fake-login-two', '2026-06-01'), bm(3003, 'fake-login-three', null, 'project_member'), bm(3005, 'fake-login-five', '09/12/2026'), bm(3001, 'fake-login-one', '2026-12-09')];
// ---- Entra
const G = (n: number) => `aaaaaaaa-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
export const ENTRA = { U: [G(1), G(2), G(3)], GROUP: G(9), RD_GA: G(21), RD_READER: G(22), RD_NEW: G(23), TENANT: 'fake-tenant' };
export const ROLE_DEFS = { value: [{ id: ENTRA.RD_GA, displayName: 'Global Administrator', isBuiltIn: true, isPrivileged: true, templateId: ENTRA.RD_GA }, { id: ENTRA.RD_READER, displayName: 'Directory Readers', isBuiltIn: true, isPrivileged: false, templateId: ENTRA.RD_READER }, { id: ENTRA.RD_NEW, displayName: 'Some Newer Role', isBuiltIn: true, templateId: ENTRA.RD_NEW }] };
export const ROLE_ASSIGNMENTS = { value: [
  { id: 'ra1', principalId: ENTRA.U[0], roleDefinitionId: ENTRA.RD_GA, directoryScopeId: '/', appScopeId: null },
  { id: 'ra2', principalId: ENTRA.U[1], roleDefinitionId: ENTRA.RD_GA, directoryScopeId: '/', appScopeId: null },
  { id: 'ra3', principalId: ENTRA.U[2], roleDefinitionId: ENTRA.RD_READER, directoryScopeId: '/', appScopeId: null },
  { id: 'ra4', principalId: ENTRA.U[2], roleDefinitionId: ENTRA.RD_NEW, directoryScopeId: '/administrativeUnits/au-1', appScopeId: null },
  { id: 'ra5', principalId: ENTRA.GROUP, roleDefinitionId: ENTRA.RD_GA, directoryScopeId: '/', appScopeId: null }] };
export const ROLE_ELIGIBLE = { value: [
  { id: 'e1', principalId: ENTRA.U[2], roleDefinitionId: ENTRA.RD_GA, directoryScopeId: '/', appScopeId: null, startDateTime: '2026-11-01T00:00:00Z', endDateTime: '2027-11-01T00:00:00Z', memberType: 'Direct' },
  { id: 'e2', principalId: ENTRA.U[1], roleDefinitionId: ENTRA.RD_GA, directoryScopeId: '/', appScopeId: null, startDateTime: '2026-11-01T00:00:00Z', endDateTime: null, memberType: 'Group' },
  { id: 'e3', principalId: ENTRA.U[0], roleDefinitionId: ENTRA.RD_READER, directoryScopeId: '/', appScopeId: null, memberType: 'SomethingNew' }] };
const u = (id: string, upn: string, sia?: unknown) => ({ id, userPrincipalName: upn, displayName: 'Fake Admin Person', ...(sia === undefined ? {} : { signInActivity: sia }) });
/** U0 signed in recently; U1 last success 2026-06-01 (stale); U2 has no signInActivity property (unknown: no P1/P2). */
export const USERS_SIGNIN = { value: [u(ENTRA.U[0], 'fake.one@example.invalid', { lastSignInDateTime: '2026-12-09T08:00:00Z', lastNonInteractiveSignInDateTime: null, lastSuccessfulSignInDateTime: '2026-12-09T08:00:00Z' }), u(ENTRA.U[1], 'fake.two@example.invalid', { lastSignInDateTime: '2026-06-01T08:00:00Z', lastNonInteractiveSignInDateTime: '2026-12-08T08:00:00Z', lastSuccessfulSignInDateTime: '2026-06-01T08:00:00Z' }), u(ENTRA.U[2], 'fake.three@example.invalid')] };
