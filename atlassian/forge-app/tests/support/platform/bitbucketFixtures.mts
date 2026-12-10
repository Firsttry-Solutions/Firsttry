/**
 * WS6 FAKE Bitbucket Cloud workspace-permission payloads (XP22 rank 2): three families, shapes from the Bitbucket Cloud REST v2 permission endpoints as described in
 * priv/xplat/bitbucket_cloud_feasibility.md (levels owner/collaborator/member and admin/write/read; effective-level semantics). The live API pages were NOT re-fetched this session: UNVERIFIED.
 * Every value is invented. Sentinel personal data sits in fields the mapper must never copy.
 */
export const WS = 'fake-workspace';
export const SENTINELS = ['Fake Dev One', 'fake_dev_one', 'fake.dev.one@example.invalid', 'Fake Dev Two', 'fake_dev_two'];
const U1 = '{11111111-aaaa-4aaa-8aaa-111111111111}', U2 = '{22222222-bbbb-4bbb-8bbb-222222222222}', U3 = '{33333333-cccc-4ccc-8ccc-333333333333}';
export const UUIDS = { U1, U2, U3 };
const user = (uuid: string, n: string) => ({ type: 'user', uuid, display_name: n, nickname: n.toLowerCase().replace(/ /g, '_'), account_id: `acct-${n}`, links: { self: { href: 'https://api.bitbucket.invalid/2.0/users/x' }, avatar: { href: 'https://x.invalid/a.png' } } });
const workspace = { type: 'workspace', uuid: '{99999999-dddd-4ddd-8ddd-999999999999}', slug: WS, name: 'Fake Workspace' };
const repo = (uuid: string, name: string) => ({ type: 'repository', uuid, name, full_name: `${WS}/${name}`, links: { self: { href: 'x' } } });
const R1 = '{aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa}', R2 = '{bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb}';
export const RUUIDS = { R1, R2 };
export const WORKSPACE_MEMBERSHIPS = { pagelen: 10, page: 1, size: 3, values: [
  { type: 'workspace_membership', permission: 'owner', last_accessed: '2026-12-01T10:00:00.000000+00:00', added_on: '2024-01-01T00:00:00.000000+00:00', user: user(U1, 'Fake Dev One'), workspace },
  { type: 'workspace_membership', permission: 'collaborator', last_accessed: null, added_on: '2025-03-01T00:00:00.000000+00:00', user: user(U2, 'Fake Dev Two'), workspace },
  { type: 'workspace_membership', permission: 'member', last_accessed: '2026-11-20T10:00:00.000000+00:00', added_on: '2025-06-01T00:00:00.000000+00:00', user: { ...user(U3, 'Fake Dev Three'), account_id: undefined }, workspace }] };
export const WORKSPACE_REPOSITORIES = { pagelen: 10, page: 1, size: 3, values: [
  { type: 'repository_permission', permission: 'admin', user: user(U1, 'Fake Dev One'), repository: repo(R1, 'alpha'), workspace },
  { type: 'repository_permission', permission: 'write', user: user(U2, 'Fake Dev Two'), repository: repo(R1, 'alpha'), workspace },
  { type: 'repository_permission', permission: 'read', user: user(U2, 'Fake Dev Two'), repository: repo(R2, 'beta'), workspace }] };
export const REPOSITORY_PERMISSIONS = { pagelen: 10, page: 1, size: 2, values: [
  { type: 'repository_permission', permission: 'admin', user: user(U1, 'Fake Dev One'), repository: repo(R1, 'alpha') },
  { type: 'repository_permission', permission: 'read', user: user(U3, 'Fake Dev Three'), repository: repo(R1, 'alpha') }] };
