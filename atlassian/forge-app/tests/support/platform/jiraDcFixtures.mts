/**
 * R77 FAKE Jira Data Center REST fixtures. Shapes follow the Data Center REST reference AS RECALLED BY THE AUTHOR and are UNVERIFIED against live documentation or a real instance:
 * GET /rest/api/2/project (array), GET /rest/api/2/permissionscheme?expand=permissions ({permissionSchemes:[{id,permissions:[{holder:{type,parameter},permission}]}]}),
 * GET /rest/api/2/project/{key}/permissionscheme, GET /rest/api/2/groups/picker ({groups:[{name}]}), GET /rest/api/2/group/member (offset paged with isLast; users carry key + name).
 * All values are invented.
 */
import type { ReadTransport, TransportRequest, TransportResponse } from '../../../src/domain/platform/contracts';

export const SITE = 'fake-dc-instance';
export const DSENTINELS = ['Casey Example', 'casey.example@example.invalid', 'Drew Example', 'drew.example@example.invalid'];
export const U = { casey: { key: 'JIRAUSER10100', name: 'casey.u' }, drew: { key: 'JIRAUSER10101', name: 'drew.u' }, ghost: { name: 'ghost.u' } };
export const GRP = { users: 'jira-users', admins: 'jira-administrators' };
const ok = (body: unknown, extra: Partial<TransportResponse> = {}): TransportResponse => ({ status: 200, body, ...extra });
const user = (u: { key: string; name: string }, display: string, mail: string) => ({ self: 'https://fake-dc.invalid/rest/api/2/user?username=' + u.name, key: u.key, name: u.name, emailAddress: mail, displayName: display, active: true, avatarUrls: { '48x48': 'https://fake-dc.invalid/a.png' } });
const grant = (id: number, permission: string, type: string, parameter?: string) => ({ id, holder: parameter === undefined ? { type } : { type, parameter }, permission });

export function jiraDcBase(req: TransportRequest): TransportResponse | undefined {
  const d = req.dataset;
  if (d === 'projects') return ok([{ id: '10000', key: 'ENG', name: 'Engineering', projectTypeKey: 'software', lead: user(U.casey, 'Casey Example', 'casey.example@example.invalid') }, { id: '10001', key: 'HR', name: 'People Ops', projectTypeKey: 'business' }]);
  if (d === 'permissionSchemes') return ok({ permissionSchemes: [
    { id: 10000, name: 'Engineering scheme', permissions: [grant(1, 'BROWSE_PROJECTS', 'group', GRP.users), grant(2, 'CREATE_ISSUES', 'projectRole', '10002'), grant(3, 'ADMINISTER_PROJECTS', 'group', GRP.admins), grant(4, 'EDIT_ISSUES', 'reporter')] },
    { id: 10001, name: 'People scheme', permissions: [grant(5, 'BROWSE_PROJECTS', 'anyone'), grant(6, 'ADMINISTER_PROJECTS', 'user', U.casey.name), grant(7, 'CREATE_ISSUES', 'applicationRole')] },
  ] });
  if (d === 'scheme-of:10000') return ok({ id: 10000, name: 'Engineering scheme' });
  if (d === 'scheme-of:10001') return ok({ id: 10001, name: 'People scheme' });
  if (d === 'groups') return ok({ header: 'Showing 2 of 2 matching groups', total: 2, groups: [{ name: GRP.users, html: '<b>jira</b>-users' }, { name: GRP.admins, html: 'x' }] });
  if (d === `members:${GRP.users}`) return req.continuation == null
    ? ok({ self: 'x', maxResults: 1, startAt: 0, total: 2, isLast: false, values: [user(U.casey, 'Casey Example', 'casey.example@example.invalid')] })
    : ok({ self: 'x', maxResults: 1, startAt: 1, total: 2, isLast: true, values: [user(U.drew, 'Drew Example', 'drew.example@example.invalid')] });
  if (d === `members:${GRP.admins}`) return ok({ maxResults: 50, startAt: 0, total: 1, isLast: true, values: [user(U.casey, 'Casey Example', 'casey.example@example.invalid')] });
  return undefined;
}
export interface FakeJiraDc extends ReadTransport { calls: TransportRequest[] }
export function fakeJiraDc(override?: (req: TransportRequest) => TransportResponse | undefined): FakeJiraDc {
  const calls: TransportRequest[] = [];
  return { calls, async get(req) { calls.push(req); const o = override?.(req); if (o) return o; return jiraDcBase(req) ?? { status: 404, body: {} }; } };
}
