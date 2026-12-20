/**
 * S0 scope probe (NON-PRODUCTION variant, INERT: no resolver reaches it until a separately authorised app, environment and site exist). READ-ONLY GETs only; no write scope; no manage scope.
 * Every probe is run by the SAME code in the baseline build (shipped scopes) and in the expanded build (this variant's scopes) against comparable fixtures; only the sanitised outcome below is retained.
 * Retained per probe: endpoint id, HTTP status class, a scope/permission classification, pagination shape (which paging keys exist, page size, isLast flag presence), result COUNT and a
 * fixture-expectation verdict. NEVER retained or logged: any account id, name, e-mail, group/project/role/scheme name, URL with a synthetic identifier, response body, error text or header.
 */
export interface S0Probe { readonly id: string; readonly method: 'GET'; readonly path: string; readonly needsFixture: 'NONE' | 'ENTERPRISE'; readonly scopes: readonly string[]; readonly paging: 'startAt/maxResults' | 'start/limit' | 'none' | 'cursor' }
export const S0_PROBES: readonly S0Probe[] = Object.freeze([
  { id: 'group-member', method: 'GET', path: '/rest/api/3/group/member', needsFixture: 'NONE', scopes: ['read:group:jira', 'read:user:jira', 'read:avatar:jira'], paging: 'startAt/maxResults' },
  { id: 'application-role', method: 'GET', path: '/rest/api/3/applicationrole', needsFixture: 'NONE', scopes: ['read:application-role:jira'], paging: 'none' },
  { id: 'audit-records', method: 'GET', path: '/rest/api/3/auditing/record', needsFixture: 'ENTERPRISE', scopes: ['read:audit-log:jira', 'read:user:jira'], paging: 'startAt/maxResults' },
  { id: 'issue-security-members', method: 'GET', path: '/rest/api/3/issuesecurityschemes/level/member', needsFixture: 'ENTERPRISE', scopes: ['read:issue-security-level:jira', 'read:project-role:jira', 'read:user:jira', 'read:field:jira'], paging: 'startAt/maxResults' },
  { id: 'permissions-check', method: 'GET', path: '/rest/api/3/permissions/check', needsFixture: 'ENTERPRISE', scopes: ['read:permission:jira'], paging: 'none' },
  { id: 'jsm-servicedesk-list', method: 'GET', path: '/rest/servicedeskapi/servicedesk', needsFixture: 'NONE', scopes: ['read:servicedesk:jira-service-management'], paging: 'start/limit' },
  { id: 'jsm-servicedesk-customers', method: 'GET', path: '/rest/servicedeskapi/servicedesk/{serviceDeskId}/customer', needsFixture: 'NONE', scopes: ['read:servicedesk.customer:jira-service-management', 'read:user:jira'], paging: 'start/limit' },
  { id: 'jsm-org-global', method: 'GET', path: '/rest/servicedeskapi/organization', needsFixture: 'NONE', scopes: ['read:organization:jira-service-management'], paging: 'start/limit' },
  { id: 'jsm-org-per-desk', method: 'GET', path: '/rest/servicedeskapi/servicedesk/{serviceDeskId}/organization', needsFixture: 'NONE', scopes: ['read:servicedesk.organization:jira-service-management'], paging: 'start/limit' },
  { id: 'jsm-requesttype', method: 'GET', path: '/rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype', needsFixture: 'NONE', scopes: ['read:requesttype:jira-service-management'], paging: 'start/limit' },
]);
export type S0Class = 'OK' | 'SCOPE_DENIED' | 'PERMISSION_DENIED' | 'NOT_FOUND_OR_NOT_ENABLED' | 'RATE_LIMITED' | 'OTHER_4XX' | 'SERVER_ERROR' | 'NETWORK';
export interface S0Result { readonly id: string; readonly statusClass: string; readonly classification: S0Class; readonly count: number | null; readonly pagingKeys: readonly string[]; readonly pageSize: number | null; readonly isLastPresent: boolean }
const PAGING_KEYS = ['startAt', 'maxResults', 'total', 'isLast', 'start', 'limit', 'size', 'isLastPage', 'nextPage'] as const;
const classify = (status: number): S0Class => status >= 200 && status < 300 ? 'OK' : status === 401 ? 'SCOPE_DENIED' : status === 403 ? 'PERMISSION_DENIED' : status === 404 ? 'NOT_FOUND_OR_NOT_ENABLED' : status === 429 ? 'RATE_LIMITED' : status >= 400 && status < 500 ? 'OTHER_4XX' : status >= 500 ? 'SERVER_ERROR' : 'OTHER_4XX';
/** Reduces ONE response to the sanitised record. The body is inspected in memory for SHAPE only (key names of the paging envelope, array length); nothing from it is returned. 401 vs 403 is recorded as observed: whether 401 means a missing scope is itself what S0 establishes, not assumed here. */
export function sanitiseProbe(id: string, status: number | null, body: unknown): S0Result {
  if (status === null) return { id, statusClass: 'none', classification: 'NETWORK', count: null, pagingKeys: [], pageSize: null, isLastPresent: false };
  const o = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  const arr = Array.isArray(body) ? body : o && Array.isArray(o.values) ? o.values as unknown[] : o && Array.isArray(o.results) ? o.results as unknown[] : o && Array.isArray(o.records) ? o.records as unknown[] : null;
  const keys = o ? PAGING_KEYS.filter((k) => k in o) : [];
  const size = o && typeof (o.maxResults ?? o.limit) === 'number' ? (o.maxResults ?? o.limit) as number : null;
  return { id, statusClass: `${Math.floor(status / 100)}xx`, classification: classify(status), count: arr ? arr.length : null, pagingKeys: keys, pageSize: size, isLastPresent: !!o && ('isLast' in o || 'isLastPage' in o) };
}
/** Verdict against the independent expected-result fixture (Jira Permission Helper output captured separately): only booleans cross this boundary, never identifiers. */
export const verdict = (r: S0Result, expectedAllowed: boolean): 'MATCH' | 'MISMATCH' => (r.classification === 'OK') === expectedAllowed ? 'MATCH' : 'MISMATCH';
