/**
 * R77 FAKE Confluence Cloud REST fixtures. Shapes follow the public REST references as recalled by the author: v2 spaces and space permissions
 * (principal {type, id} + operation {key, targetType}, cursor in _links.next), v1 group list and membersByGroupId (start/limit/size, _links.next).
 * Provenance label: RECORDED_FROM_DOCS_KNOWLEDGE (not re-fetched from developer.atlassian.com in this session). All values are invented.
 */
import type { ReadTransport, TransportRequest, TransportResponse } from '../../../src/domain/platform/contracts';

export const SITE = 'fake-site';
export const CSENTINELS = ['Casey Example', 'casey.example@example.invalid', 'Drew Example', 'drew.example@example.invalid'];
export const ACC = { casey: '5b10ac8d82e05b22cc7d4ef5', drew: '712020:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' };
export const G = { users: 'grp-0001', admins: 'grp-0002' };
const ok = (body: unknown, extra: Partial<TransportResponse> = {}): TransportResponse => ({ status: 200, body, ...extra });
const perm = (id: string, type: string, pid: string, key: string, targetType = 'space') => ({ id, principal: { type, id: pid }, operation: { key, targetType } });

export function confluenceBase(req: TransportRequest): TransportResponse | undefined {
  const d = req.dataset;
  if (d === 'spaces') return req.continuation == null
    ? ok({ results: [{ id: '196611', key: 'ENG', name: 'Engineering', type: 'global', status: 'current', authorId: ACC.casey, createdAt: '2025-01-01T00:00:00.000Z', homepageId: '1', description: null }], _links: { next: '/wiki/api/v2/spaces?cursor=c2&limit=250' } })
    : ok({ results: [{ id: '196612', key: 'HR', name: 'People Ops', type: 'global', status: 'current', authorId: ACC.drew, createdAt: '2025-02-01T00:00:00.000Z', homepageId: '2' }], _links: {} });
  if (d === 'groups') return ok({ results: [{ type: 'group', name: 'confluence-users', id: G.users }, { type: 'group', name: 'confluence-administrators', id: G.admins }], start: 0, limit: 200, size: 2, _links: {} });
  if (d === 'perms:196611') return ok({ results: [perm('1', 'group', G.users, 'read'), perm('2', 'group', G.users, 'create', 'page'), perm('3', 'group', G.admins, 'administer'), perm('4', 'user', ACC.casey, 'delete', 'page'), perm('5', 'role', 'role-viewer', 'read')], _links: {} });
  if (d === 'perms:196612') return ok({ results: [perm('6', 'group', G.admins, 'read'), perm('7', 'user', ACC.drew, 'administer')], _links: {} });
  if (d === `members:${G.users}`) return ok({ results: [{ type: 'known', accountId: ACC.casey, accountType: 'atlassian', email: 'casey.example@example.invalid', publicName: 'Casey Example', displayName: 'Casey Example' }, { type: 'known', accountId: ACC.drew, accountType: 'atlassian', email: 'drew.example@example.invalid', publicName: 'Drew Example', displayName: 'Drew Example' }], start: 0, limit: 200, size: 2, _links: {} });
  if (d === `members:${G.admins}`) return ok({ results: [{ type: 'known', accountId: ACC.casey, accountType: 'atlassian', email: 'casey.example@example.invalid', displayName: 'Casey Example' }], start: 0, limit: 200, size: 1, _links: {} });
  return undefined;
}
export interface FakeConfluence extends ReadTransport { calls: TransportRequest[] }
export function fakeConfluence(override?: (req: TransportRequest) => TransportResponse | undefined): FakeConfluence {
  const calls: TransportRequest[] = [];
  return { calls, async get(req) { calls.push(req); const o = override?.(req); if (o) return o; return confluenceBase(req) ?? { status: 404, body: {} }; } };
}
