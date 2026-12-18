/**
 * WS6 FAKE JSM Cloud REST fixtures (XP22). Shapes follow the public JSM Cloud REST docs fetched 2026-12-10:
 * https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-servicedesk/ (servicedesk: id, projectId, projectName, projectKey, _links)
 * https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-requesttype/ (id, name, description, helpText, issueTypeId, serviceDeskId, portalId, groupIds, icon; paging values/start/limit/size/isLastPage/_links)
 * https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-organization/ (id, name, scimManaged; same paging wrapper; `uuid` was NOT visible and is omitted)
 * UNVERIFIED: any API field for a project's customer-access setting; the per-desk organisation endpoint response. Every value is invented. Sentinels (e-mail addresses, names) sit in
 * fields the adapter must never copy, so tests can prove they do not reach the output.
 */
import type { ReadTransport, TransportRequest, TransportResponse } from '../../../src/domain/platform/contracts';
export const SCOPE = 'fake-site';
export const SENTINELS = ['fake.customer@example.invalid', 'Fake Customer Person', 'Fake Helpdesk Lead'];
export const ok = (body: unknown, extra: Partial<TransportResponse> = {}): TransportResponse => ({ status: 200, body, ...extra });
const page = (values: unknown[], start: number, limit: number, last: boolean) => ({ _expands: [], size: values.length, start, limit, isLastPage: last, _links: { base: 'https://fake-site.atlassian.invalid/rest/servicedeskapi', context: '', next: last ? undefined : `https://evil.invalid/next?start=${start + values.length}` }, values });
const desk = (id: string, key: string, name: string) => ({ id, projectId: `10${id}00`, projectName: name, projectKey: key, _links: { self: `https://fake-site.atlassian.invalid/rest/servicedeskapi/servicedesk/${id}` } });
const rt = (id: string, deskId: string, name: string, groupIds: string[]) => ({ id, _links: { self: 'x' }, name, description: 'Fake Helpdesk Lead decides', helpText: 'contact fake.customer@example.invalid', issueTypeId: '10100', serviceDeskId: deskId, portalId: deskId, groupIds, _expands: [], icon: { id: '10500', _links: { iconUrls: { '48x48': 'https://fake-site.atlassian.invalid/i.png' } } } });

export function baseRouter(req: TransportRequest): TransportResponse | undefined {
  const start = req.continuation ? Number(req.continuation) : 0;
  if (req.dataset === 'servicedesks') return ok(start === 0 ? page([desk('1', 'HELP', 'Help Desk'), desk('2', 'IT', 'IT Support')], 0, 2, false) : page([desk('3', 'HR', 'HR Desk')], 2, 2, true));
  if (req.dataset === 'requesttypes:1') return ok(page([rt('11', '1', 'Get IT help', ['1']), rt('12', '1', 'Request a laptop', ['1', '2'])], 0, 50, true));
  if (req.dataset === 'requesttypes:2') return ok(page([rt('21', '2', 'Report an incident', ['3'])], 0, 50, true));
  if (req.dataset === 'requesttypes:3') return ok(page([], 0, 50, true));
  if (req.dataset === 'organizations') return ok(page([{ _links: { self: 'x' }, id: '501', name: 'Acme Fake Org', scimManaged: true }, { _links: { self: 'x' }, id: '502', name: 'Contoso Fake Org', scimManaged: false }], 0, 50, true));
  return undefined;
}
export interface FakeJsm extends ReadTransport { calls: TransportRequest[] }
export function fakeJsm(override?: (req: TransportRequest) => TransportResponse | undefined): FakeJsm {
  const calls: TransportRequest[] = [];
  return { calls, async get(req) { calls.push(req); const o = override?.(req); if (o) return o; return baseRouter(req) ?? { status: 404, body: {} }; } };
}
