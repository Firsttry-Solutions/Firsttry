/**
 * S0 scope probe (NON-PRODUCTION variant). The probe table is the ONLY source of endpoints and methods: a caller names a probe id and fixture parameters that are validated against the declared kind; it never supplies a path,
 * a query string, a method or a body. S0-A is GET only. S0-B adds exactly the documented read-only bulk permission check (POST /rest/api/3/permissions/check, a question about the EXECUTING principal; no account id is ever sent).
 * No write scope and no manage scope is requested. Only the sanitised result below is retained: a count, a status class, shape/paging keys and booleans. NEVER retained or logged: an account id, name, e-mail, group/project/role/scheme
 * name, a URL carrying a fixture identifier, a response body, an error text or a header.
 *
 * The six questions are kept apart and none is inferred from another:
 *   A accessibility  - did the endpoint answer (status class)?            B scope sufficiency - ONLY from a baseline-vs-expanded comparison on the same fixture and principal (compareBuilds); never from one status.
 *   C principal      - ONLY from an asApp-vs-asUser comparison (comparePrincipals).    D shape - did the body have the declared envelope?
 *   E pagination     - did the walk reach a proven last page within the bound (a successful but unfinished walk is INCOMPLETE, never complete)?   F semantics - the count/boolean against an independent expectation, and only when E is complete.
 */
import { createHash } from 'node:crypto';
export type S0Stage = 'S0-A' | 'S0-B';
export type S0ParamKind = 'int' | 'uuid' | 'enumList' | 'intList' | 'alias';
export interface S0Param { readonly name: string; readonly in: 'path' | 'query' | 'body'; readonly kind: S0ParamKind; readonly required: boolean; readonly values?: readonly string[] }
export type S0Paging = 'startAt/maxResults' | 'start/limit' | 'none' | 'cursor';
export interface S0Probe { readonly id: string; readonly stage: S0Stage; readonly method: 'GET' | 'POST'; readonly path: string; readonly needsFixture: 'NONE' | 'ENTERPRISE'; readonly scopes: readonly string[]; readonly paging: S0Paging; readonly params: readonly S0Param[]; readonly envelope: 'array' | 'values' | 'object' | 'results' | 'records' }
export const S0_PERMISSION_KEYS: readonly string[] = Object.freeze(['ADMINISTER', 'SYSTEM_ADMIN', 'BROWSE_PROJECTS', 'ADMINISTER_PROJECTS', 'EDIT_ISSUES', 'MANAGE_GROUP_FILTER_SUBSCRIPTIONS']);
export const S0_PROJECT_PERMISSION_KEYS: readonly string[] = Object.freeze(['BROWSE_PROJECTS', 'ADMINISTER_PROJECTS', 'EDIT_ISSUES', 'CREATE_ISSUES', 'ASSIGN_ISSUES', 'CLOSE_ISSUES', 'TRANSITION_ISSUES', 'VIEW_DEV_TOOLS']);
/** Fixture subjects are named by ALIAS only. The alias -> account id map is deployment configuration of the authorised synthetic environment (FT_S0_SUBJECTS); a caller can pick an alias but can never supply an account id. 'executing' = the invoking principal (no account id is sent). */
export const S0_SUBJECT_ALIAS = /^(executing|admin2|ordinary|contractor|u[1-6])$/;
const SD: S0Param = { name: 'serviceDeskId', in: 'path', kind: 'int', required: true };
export const S0_PROBES: readonly S0Probe[] = Object.freeze([
  { id: 'group-member', stage: 'S0-A', method: 'GET', path: '/rest/api/3/group/member', needsFixture: 'NONE', scopes: ['read:group:jira', 'read:user:jira', 'read:avatar:jira'], paging: 'startAt/maxResults', params: [{ name: 'groupId', in: 'query', kind: 'uuid', required: true }], envelope: 'values' },
  { id: 'application-role', stage: 'S0-A', method: 'GET', path: '/rest/api/3/applicationrole', needsFixture: 'NONE', scopes: ['read:application-role:jira'], paging: 'none', params: [], envelope: 'array' },
  { id: 'audit-records', stage: 'S0-A', method: 'GET', path: '/rest/api/3/auditing/record', needsFixture: 'ENTERPRISE', scopes: ['read:audit-log:jira', 'read:user:jira'], paging: 'startAt/maxResults', params: [], envelope: 'records' },
  { id: 'issue-security-members', stage: 'S0-A', method: 'GET', path: '/rest/api/3/issuesecurityschemes/level/member', needsFixture: 'ENTERPRISE', scopes: ['read:issue-security-level:jira', 'read:project-role:jira', 'read:user:jira', 'read:field:jira'], paging: 'startAt/maxResults', params: [{ name: 'issueSecuritySchemeId', in: 'query', kind: 'intList', required: false }, { name: 'levelId', in: 'query', kind: 'intList', required: false }], envelope: 'values' },
  { id: 'permissions-check', stage: 'S0-B', method: 'POST', path: '/rest/api/3/permissions/check', needsFixture: 'ENTERPRISE', scopes: ['read:permission:jira'], paging: 'none', params: [{ name: 'subject', in: 'body', kind: 'alias', required: false }, { name: 'globalPermissions', in: 'body', kind: 'enumList', required: false, values: S0_PERMISSION_KEYS }, { name: 'projectPermissions', in: 'body', kind: 'enumList', required: false, values: S0_PROJECT_PERMISSION_KEYS }, { name: 'projects', in: 'body', kind: 'intList', required: false }], envelope: 'object' },
  { id: 'jsm-servicedesk-list', stage: 'S0-A', method: 'GET', path: '/rest/servicedeskapi/servicedesk', needsFixture: 'NONE', scopes: ['read:servicedesk:jira-service-management'], paging: 'start/limit', params: [], envelope: 'values' },
  { id: 'jsm-servicedesk-customers', stage: 'S0-A', method: 'GET', path: '/rest/servicedeskapi/servicedesk/{serviceDeskId}/customer', needsFixture: 'NONE', scopes: ['read:servicedesk.customer:jira-service-management', 'read:user:jira'], paging: 'start/limit', params: [SD], envelope: 'values' },
  { id: 'jsm-org-global', stage: 'S0-A', method: 'GET', path: '/rest/servicedeskapi/organization', needsFixture: 'NONE', scopes: ['read:organization:jira-service-management'], paging: 'start/limit', params: [], envelope: 'values' },
  { id: 'jsm-org-per-desk', stage: 'S0-A', method: 'GET', path: '/rest/servicedeskapi/servicedesk/{serviceDeskId}/organization', needsFixture: 'NONE', scopes: ['read:servicedesk.organization:jira-service-management'], paging: 'start/limit', params: [SD], envelope: 'values' },
  { id: 'jsm-requesttype', stage: 'S0-A', method: 'GET', path: '/rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype', needsFixture: 'NONE', scopes: ['read:requesttype:jira-service-management'], paging: 'start/limit', params: [SD], envelope: 'values' },
]);
/** Positive control (S0-C, no fixture): `GET /rest/api/3/myself`. Classic scope read:jira-user, which the BASELINE manifest already holds, so a denial of this probe is a general authentication/transport problem, not a missing endpoint-specific scope. */
export const S0_CONTROL_PROBE: S0Probe = Object.freeze({ id: 'jira-myself', stage: 'S0-A', method: 'GET', path: '/rest/api/3/myself', needsFixture: 'NONE', scopes: ['read:jira-user'], paging: 'none', params: [], envelope: 'object' } as S0Probe);
export const probeById = (id: unknown): S0Probe | undefined => typeof id === 'string' ? (id === S0_CONTROL_PROBE.id ? S0_CONTROL_PROBE : S0_PROBES.find((p) => p.id === id)) : undefined;
/** Documented contract of POST /rest/api/3/permissions/check (200): { globalPermissions?: string[], projectPermissions?: [{ permission: string, projects: number[], issues?: number[] }] }; UNGRANTED permissions are simply absent. So a missing KEY for a permission we asked about is a valid denial, but a requested KIND whose container is absent or not an array, a row that is not an object, a row without a string `permission`, a row whose `projects` is not an array of finite numbers, or a duplicated permission row is MALFORMED evidence and never becomes a denial. */
export type S0PermissionParse = { readonly ok: true; readonly granted: Record<string, boolean>; readonly projectGranted: Record<string, boolean[]> } | { readonly ok: false };
/** Digest of the PRINCIPAL-AGNOSTIC part of an expectation (members, ids, granted, projectGranted - canonical key order). count and accessible are deliberately excluded: they may legitimately differ between app and user. null when the expectation carries none of them. Imported lazily so the plan module stays pure. */
export function expectDigestOf(e: S0Expectation | undefined): string | undefined {
  if (!e || !(e.members || e.ids || e.granted || e.projectGranted)) return undefined;
  const sortObj = (o: Readonly<Record<string, unknown>> | undefined) => o ? Object.keys(o).sort().map((k) => [k, o[k]]) : null;
  const canon = JSON.stringify({ m: e.members ? [...e.members].sort() : null, i: e.ids ? e.ids.map(String).sort() : null, g: sortObj(e.granted), p: sortObj(e.projectGranted) });
  return createHash('sha256').update(canon).digest('hex').slice(0, 16);
}
export function parsePermissionGrants(body: unknown, asked: { readonly globalPermissions?: readonly string[]; readonly projectPermissions?: readonly { readonly permissions: readonly string[]; readonly projects: readonly number[] }[] }): S0PermissionParse {
  const o = recOf(body); if (!o) return { ok: false };
  const granted: Record<string, boolean> = {}; const projectGranted: Record<string, boolean[]> = {};
  if (asked.globalPermissions && asked.globalPermissions.length) {
    const g = o.globalPermissions; if (!Array.isArray(g) || g.some((x) => typeof x !== 'string')) return { ok: false };
    const got = new Set(g as string[]); for (const k of asked.globalPermissions) granted[k] = got.has(k);
  }
  if (asked.projectPermissions && asked.projectPermissions.length) {
    const rows = o.projectPermissions; if (!Array.isArray(rows)) return { ok: false };
    const seen = new Set<string>(); const byPerm = new Map<string, number[]>();
    for (const r of rows) {
      const row = recOf(r); if (!row || typeof row.permission !== 'string' || seen.has(row.permission)) return { ok: false };
      if (!Array.isArray(row.projects) || row.projects.some((x) => typeof x !== 'number' || !Number.isFinite(x))) return { ok: false };
      seen.add(row.permission); byPerm.set(row.permission, row.projects as number[]);
    }
    for (const q of asked.projectPermissions) for (const perm of q.permissions) projectGranted[perm] = q.projects.map((pid) => (byPerm.get(perm) ?? []).includes(pid));
  }
  return { ok: true, granted, projectGranted };
}

/** Observed outcome of one HTTP exchange. NO cause is inferred here: 401/403/404 each have several candidate causes (see CAUSE_CANDIDATES) that only the comparisons below can separate. */
export type S0Outcome = 'OK' | 'HTTP_401' | 'HTTP_403' | 'HTTP_404' | 'HTTP_429' | 'OTHER_4XX' | 'SERVER_ERROR' | 'NETWORK' | 'MALFORMED_BODY' | 'SHAPE_MISMATCH' | 'EXCEPTION_AUTH_REQUIRED' | 'EXCEPTION_PLATFORM_REJECTED' | 'EXCEPTION_NOT_ALLOWED' | 'EXCEPTION_UNCLASSIFIED';
/** Class of a transport EXCEPTION (no HTTP status was observed). Derived only from the documented Forge error classes; anything else is UNCLASSIFIED and is never turned into a status code. */
export type S0ExceptionClass = 'AUTH_REQUIRED' | 'PLATFORM_REJECTED' | 'NOT_ALLOWED' | 'FETCH_FAILED' | 'UNCLASSIFIED';
export const CAUSE_CANDIDATES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  HTTP_401: ['TOKEN_OR_AUTH_CONTEXT', 'SCOPE_NOT_GRANTED_OR_NOT_CONSENTED', 'PRINCIPAL_CONTEXT_MISSING'],
  HTTP_403: ['SCOPE_NOT_GRANTED_OR_NOT_CONSENTED', 'PRINCIPAL_LACKS_PERMISSION', 'PLAN_OR_PRODUCT_NOT_AVAILABLE', 'APP_NOT_ENABLED_FOR_PROJECT'],
  HTTP_404: ['FIXTURE_NOT_FOUND', 'PRODUCT_NOT_ENABLED_OR_UNSUPPORTED_PLAN', 'PRINCIPAL_CANNOT_SEE_OBJECT'],
  HTTP_429: ['RATE_LIMITED'], OTHER_4XX: ['REQUEST_REJECTED'], SERVER_ERROR: ['PLATFORM_ERROR'], NETWORK: ['TRANSPORT_FAILURE'], MALFORMED_BODY: ['NOT_JSON'], SHAPE_MISMATCH: ['ENVELOPE_NOT_AS_DECLARED'],
  EXCEPTION_AUTH_REQUIRED: ['USER_TOKEN_LACKS_SCOPE_FOR_ENDPOINT', 'USER_CONSENT_NOT_GRANTED', 'USER_CONTEXT_MISSING'],
  EXCEPTION_PLATFORM_REJECTED: ['FORGE_PROXY_REJECTED_REQUEST'], EXCEPTION_NOT_ALLOWED: ['ROUTE_OR_PRODUCT_NOT_PERMITTED_BY_MANIFEST'], EXCEPTION_UNCLASSIFIED: ['UNKNOWN_RUNTIME_EXCEPTION'],
});
export type S0Completeness = 'COMPLETE' | 'INCOMPLETE' | 'NOT_APPLICABLE' | 'NOT_EVALUABLE';
export interface S0Page { readonly status: number | null; readonly body: unknown; readonly malformed?: boolean; readonly exception?: S0ExceptionClass }
export interface S0Result {
  readonly id: string; readonly principal: 'app' | 'user'; readonly build: string;
  readonly outcome: S0Outcome; readonly statusClass: string; readonly accessible: boolean | null;
  readonly causeCandidates: readonly string[];
  readonly shape: 'VALID' | 'INVALID' | 'NOT_EVALUABLE'; readonly pagingKeys: readonly string[]; readonly pageSize: number | null; readonly isLastPresent: boolean;
  readonly pages: number; readonly retries: number; readonly count: number | null; readonly completeness: S0Completeness;
  /** Walk-integrity faults that make a walk non-evidence even though every HTTP status was 2xx. */
  readonly integrity: readonly S0IntegrityFault[];
  /** Set only when an expected membership was supplied: counts only, never the identities. */
  readonly membership?: S0Membership;
  /** Provenance of the observation (hashes only): the probe implementation, the fixture request and the site. compareBuilds refuses a pair that differs in any of them. */
  readonly implSha256?: string; readonly fixtureDigest?: string; readonly siteDigest?: string | null; readonly expectDigest?: string;
}
export type S0IntegrityFault = 'DUPLICATE_IDENTITY' | 'REPEATED_PAGE' | 'LAST_PAGE_CLAIM_INCONSISTENT' | 'TOTAL_NOT_REACHED' | 'UNKEYED_ITEM';
export interface S0Membership { readonly expected: number; readonly observed: number; readonly missing: number; readonly unexpected: number }
export interface S0Extras { readonly integrity?: readonly S0IntegrityFault[]; readonly membership?: S0Membership; readonly implSha256?: string; readonly fixtureDigest?: string; readonly siteDigest?: string | null; readonly expectDigest?: string }
const PAGING_KEYS = ['startAt', 'maxResults', 'total', 'isLast', 'start', 'limit', 'size', 'isLastPage', 'nextPage'] as const;
const recOf = (b: unknown): Record<string, unknown> | null => b && typeof b === 'object' && !Array.isArray(b) ? b as Record<string, unknown> : null;
const itemsOf = (p: S0Probe, b: unknown): unknown[] | null => {
  const o = recOf(b);
  switch (p.envelope) { case 'array': return Array.isArray(b) ? b : null; case 'values': return o && Array.isArray(o.values) ? o.values : null; case 'results': return o && Array.isArray(o.results) ? o.results : null; case 'records': return o && Array.isArray(o.records) ? o.records : null; case 'object': return o ? [o] : null; }
};
/** Identity keys of the items of one page, IN MEMORY ONLY (a user is keyed by account id, anything else by its own id/key). Never returned, stored or logged. */
export function keysOfPage(p: S0Probe, body: unknown): { keys: string[]; unkeyed: number } {
  const items = itemsOf(p, body) ?? []; const keys: string[] = []; let unkeyed = 0;
  for (const it of items) {
    const o = recOf(it); const id = o && (typeof o.accountId === 'string' ? `a:${o.accountId}` : typeof o.id === 'string' || typeof o.id === 'number' ? `i:${o.id}` : typeof o.key === 'string' ? `k:${o.key}` : null);
    if (id) keys.push(id); else unkeyed++;
  }
  return { keys, unkeyed };
}
export const outcomeOf = (status: number | null, malformed = false, exception?: S0ExceptionClass): S0Outcome => status === null ? (exception === 'AUTH_REQUIRED' ? 'EXCEPTION_AUTH_REQUIRED' : exception === 'PLATFORM_REJECTED' ? 'EXCEPTION_PLATFORM_REJECTED' : exception === 'NOT_ALLOWED' ? 'EXCEPTION_NOT_ALLOWED' : exception === 'UNCLASSIFIED' ? 'EXCEPTION_UNCLASSIFIED' : 'NETWORK') : status >= 200 && status < 300 ? (malformed ? 'MALFORMED_BODY' : 'OK') : status === 401 ? 'HTTP_401' : status === 403 ? 'HTTP_403' : status === 404 ? 'HTTP_404' : status === 429 ? 'HTTP_429' : status >= 500 ? 'SERVER_ERROR' : 'OTHER_4XX';
/** Page-level completeness: a page proves the end ONLY by an explicit last-page flag or by startAt+length reaching a reported total. Anything else (including a 200 with a full page and no flag) is NOT proof. */
export function pageIsLast(p: S0Probe, body: unknown, startAt: number): boolean {
  const o = recOf(body); if (!o) return false; const n = Array.isArray(o.values) ? o.values.length : Array.isArray(o.records) ? o.records.length : 0;
  if (p.paging === 'start/limit') return o.isLastPage === true;
  if (p.paging === 'startAt/maxResults') return o.isLast === true || (typeof o.total === 'number' && Number.isFinite(o.total) && startAt + n >= o.total);
  return false;
}
/** Reduces a WALK (one or more pages) to the sanitised record. Bodies are inspected in memory for shape only; nothing from them is returned except counts. `walkEnded` = the walk stopped because a last page was PROVEN (not because a bound was hit). */
export function sanitiseWalk(p: S0Probe, principal: 'app' | 'user', build: string, pages: readonly S0Page[], retries: number, walkEnded: boolean, x: S0Extras = {}): S0Result {
  const last = pages[pages.length - 1]; const integrity = x.integrity ?? []; const prov = { ...(x.implSha256 ? { implSha256: x.implSha256 } : {}), ...(x.fixtureDigest ? { fixtureDigest: x.fixtureDigest } : {}), ...(x.expectDigest ? { expectDigest: x.expectDigest } : {}), ...(x.siteDigest !== undefined ? { siteDigest: x.siteDigest } : {}) }; const base = { id: p.id, principal, build, pages: pages.length, retries, integrity, ...prov };
  if (!last) return { ...base, outcome: 'NETWORK', statusClass: 'none', accessible: null, causeCandidates: CAUSE_CANDIDATES.NETWORK!, shape: 'NOT_EVALUABLE', pagingKeys: [], pageSize: null, isLastPresent: false, count: null, completeness: 'NOT_EVALUABLE' };
  const firstBad = pages.find((x) => !(x.status !== null && x.status >= 200 && x.status < 300 && !x.malformed));
  if (firstBad) { const outcome = outcomeOf(firstBad.status, firstBad.malformed === true, firstBad.exception); return { ...base, outcome, statusClass: firstBad.status === null ? 'none' : `${Math.floor(firstBad.status / 100)}xx`, accessible: outcome === 'NETWORK' || outcome === 'HTTP_429' || outcome === 'SERVER_ERROR' || outcome.startsWith('EXCEPTION_') ? null : outcome === 'MALFORMED_BODY' ? true : false, causeCandidates: CAUSE_CANDIDATES[outcome] ?? [], shape: 'NOT_EVALUABLE', pagingKeys: [], pageSize: null, isLastPresent: false, count: null, completeness: 'NOT_EVALUABLE' }; }
  const lists = pages.map((x) => itemsOf(p, x.body)); const shapeOk = lists.every((l) => l !== null);
  const o = recOf(pages[0]!.body); const keys = o ? PAGING_KEYS.filter((k) => k in o) : []; const size = o && typeof (o.maxResults ?? o.limit) === 'number' ? (o.maxResults ?? o.limit) as number : null;
  const count = shapeOk ? lists.reduce((n, l) => n + (l as unknown[]).length, 0) : null;
  const completeness: S0Completeness = !shapeOk ? 'NOT_EVALUABLE' : p.paging === 'none' || p.paging === 'cursor' ? 'NOT_APPLICABLE' : walkEnded && !integrity.length ? 'COMPLETE' : 'INCOMPLETE';
  return { ...base, ...(x.membership ? { membership: x.membership } : {}), outcome: shapeOk ? 'OK' : 'SHAPE_MISMATCH', statusClass: '2xx', accessible: true, causeCandidates: shapeOk ? [] : CAUSE_CANDIDATES.SHAPE_MISMATCH!, shape: shapeOk ? 'VALID' : 'INVALID', pagingKeys: keys, pageSize: size, isLastPresent: !!o && ('isLast' in o || 'isLastPage' in o), count, completeness };
}
/** F. Semantic verdict against an INDEPENDENT expectation (Permission Helper booleans / fixture counts). Only a COMPLETE, shape-valid walk can MATCH; an incomplete or inaccessible result is NOT_EVALUABLE, never MATCH and never MISMATCH-as-scope. */
export type S0Verdict = 'MATCH' | 'MISMATCH' | 'NOT_EVALUABLE' | 'NO_EXPECTATION';
export interface S0Expectation { readonly accessible?: boolean; readonly count?: number; readonly granted?: Readonly<Record<string, boolean>>; readonly projectGranted?: Readonly<Record<string, readonly boolean[]>>; readonly members?: readonly string[]; readonly ids?: readonly (string | number)[] }
export interface S0Observed { readonly granted?: Readonly<Record<string, boolean>>; readonly projectGranted?: Readonly<Record<string, readonly boolean[]>> }
const hasExpectation = (e: S0Expectation): boolean => e.accessible !== undefined || e.count !== undefined || !!e.granted || !!e.projectGranted || !!e.members || !!e.ids;
/** A walk is EVIDENCE only when it is COMPLETE and free of integrity faults; HTTP success alone never is. */
export const walkIsEvidence = (r: S0Result): boolean => r.accessible === true && r.shape === 'VALID' && r.completeness !== 'INCOMPLETE' && r.completeness !== 'NOT_EVALUABLE' && r.integrity.length === 0;
export function semanticVerdict(r: S0Result, e: S0Expectation | undefined, observed?: S0Observed): S0Verdict {
  if (!e || !hasExpectation(e)) return 'NO_EXPECTATION';
  if (r.accessible === null || r.shape === 'INVALID') return 'NOT_EVALUABLE';
  if (e.accessible !== undefined && r.accessible !== e.accessible) return 'MISMATCH';
  if (r.accessible === false) return e.accessible === false && e.count === undefined && !e.granted && !e.projectGranted && !e.members && !e.ids ? 'MATCH' : 'NOT_EVALUABLE';
  if (!walkIsEvidence(r)) return 'NOT_EVALUABLE';
  if (e.count !== undefined && r.count !== e.count) return 'MISMATCH';
  if ((e.members || e.ids) && !r.membership) return 'NOT_EVALUABLE';
  if (r.membership && (r.membership.missing > 0 || r.membership.unexpected > 0)) return 'MISMATCH';
  if (e.granted) { if (!observed?.granted) return 'NOT_EVALUABLE'; for (const [k, v] of Object.entries(e.granted)) if (observed.granted[k] !== v) return 'MISMATCH'; }
  if (e.projectGranted) { if (!observed?.projectGranted) return 'NOT_EVALUABLE'; for (const [k, v] of Object.entries(e.projectGranted)) { const o = observed.projectGranted[k]; if (!o || o.length !== v.length || o.some((x, i) => x !== v[i])) return 'MISMATCH'; } }
  return 'MATCH';
}
/** The ONLY route to a complete-access statement: a MATCH on a membership/permission expectation over an evidence-grade walk. A 2xx, a count, or no expectation never establishes it. */
export const completeAccess = (r: S0Result, v: S0Verdict, e: S0Expectation | undefined): 'ESTABLISHED' | 'NOT_ESTABLISHED' => v === 'MATCH' && !!e && !!(e.members || e.ids || e.granted || e.projectGranted) && (r.id === 'permissions-check' || walkIsEvidence(r)) ? 'ESTABLISHED' : 'NOT_ESTABLISHED';
/** B. Scope sufficiency: ONLY a controlled pair (same probe, same fixture, same principal, same installation; baseline build vs expanded build) can attribute a change to the scopes. Denied-in-both is INDETERMINATE: it may be a missing permission, a plan limit or a missing fixture. */
export type S0ScopeFinding = 'SCOPE_SUFFICIENT_ESTABLISHED' | 'SCOPE_NOT_REQUIRED_ACCESSIBLE_IN_BASELINE' | 'INDETERMINATE_DENIED_IN_BOTH' | 'INDETERMINATE_NOT_COMPARABLE' | 'EXPANDED_WORSE_THAN_BASELINE';
export function compareBuilds(baseline: S0Result, expanded: S0Result): S0ScopeFinding {
  // genuinely equivalent: the pair must be exactly one 'baseline' and one 'expanded' build LABEL (derived from the generated build configuration, never from the caller), the same probe implementation, the same fixture request, the same site and principal, and neither walk may carry an integrity fault
  if (baseline.id !== expanded.id || baseline.principal !== expanded.principal || baseline.build !== 'baseline' || expanded.build !== 'expanded') return 'INDETERMINATE_NOT_COMPARABLE';
  if (!baseline.implSha256 || baseline.implSha256 !== expanded.implSha256 || !baseline.fixtureDigest || baseline.fixtureDigest !== expanded.fixtureDigest || !baseline.siteDigest || baseline.siteDigest !== expanded.siteDigest) return 'INDETERMINATE_NOT_COMPARABLE';
  if (baseline.expectDigest !== expanded.expectDigest) return 'INDETERMINATE_NOT_COMPARABLE';   // the independently frozen expectation must be identical (both absent counts as identical)
  if (baseline.integrity.length || expanded.integrity.length) return 'INDETERMINATE_NOT_COMPARABLE';
  if (baseline.accessible === null || expanded.accessible === null) return 'INDETERMINATE_NOT_COMPARABLE';
  if (baseline.accessible && !expanded.accessible) return 'EXPANDED_WORSE_THAN_BASELINE';
  if (baseline.accessible && expanded.accessible) return 'SCOPE_NOT_REQUIRED_ACCESSIBLE_IN_BASELINE';
  if (!baseline.accessible && expanded.accessible) return expanded.shape === 'VALID' ? 'SCOPE_SUFFICIENT_ESTABLISHED' : 'INDETERMINATE_NOT_COMPARABLE';
  return 'INDETERMINATE_DENIED_IN_BOTH';
}
/** C. Executing-principal permission: ONLY asApp vs asUser on the SAME build, probe and fixture. */
export type S0PrincipalFinding = 'ASAPP_ONLY' | 'ASUSER_ONLY' | 'BOTH_ACCESSIBLE' | 'NEITHER_ACCESSIBLE' | 'INDETERMINATE_NOT_COMPARABLE';
export function comparePrincipals(app: S0Result, user: S0Result): S0PrincipalFinding {
  if (app.id !== user.id || app.build !== user.build || !app.implSha256 || app.implSha256 !== user.implSha256 || !app.fixtureDigest || app.fixtureDigest !== user.fixtureDigest || app.expectDigest !== user.expectDigest || !app.siteDigest || app.siteDigest !== user.siteDigest || app.integrity.length || user.integrity.length || app.principal !== 'app' || user.principal !== 'user' || app.accessible === null || user.accessible === null) return 'INDETERMINATE_NOT_COMPARABLE';
  return app.accessible && user.accessible ? 'BOTH_ACCESSIBLE' : app.accessible ? 'ASAPP_ONLY' : user.accessible ? 'ASUSER_ONLY' : 'NEITHER_ACCESSIBLE';
}
