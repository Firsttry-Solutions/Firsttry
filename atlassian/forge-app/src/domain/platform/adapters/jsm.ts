/**
 * WS6 (XP22, rank 1) Jira Service Management PROTOTYPE adapter + PortalExposure policy, exercised ONLY with fake fixtures (tests/support/platform/jsmFixtures.mts).
 * No platform support is claimed; no manifest, scope or dependency is changed; the read-only transport is a port, the host (not this file) would supply it.
 *
 * Response shapes follow the public JSM Cloud REST docs (field status per dataset in docs/enterprise/XPLAT_FIXTURE_CONTRACTS_R77.md):
 *  - GET /rest/servicedeskapi/servicedesk                             {values:[{id,projectId,projectName,projectKey,_links}], start,limit,size,isLastPage}   re-fetched 2026-12-10 (fields); scope read:servicedesk:jira-service-management
 *  - GET /rest/servicedeskapi/servicedesk/{id}/requesttype            {values:[{id,name,description,helpText,issueTypeId,serviceDeskId,portalId,groupIds,icon}], ...}  re-fetched 2026-12-10; scope read:requesttype:jira-service-management
 *  - GET /rest/servicedeskapi/organization                            {values:[{id,name,scimManaged}], ...}                                                 re-fetched 2026-12-10; scope read:organization:jira-service-management
 *  Docs: https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-servicedesk/ , .../api-group-requesttype/ , .../api-group-organization/
 * UNVERIFIED: any REST field that exposes a project's customer-access setting (Public sign-up / Open / Closed). It is an administrator setting in the product UI; the policy therefore takes it as an
 * INPUT (`accessSettings`) and reports UNKNOWN when absent. Request types hidden from non-admin readers are not returned by the API, so a non-admin read is never COMPLETE.
 * `groupIds` are request-type GROUPS shown on the portal (a display category), NOT an access restriction: they are never read as one.
 * Privacy: customer accounts, e-mail addresses and display names are never requested or copied; organisation names pass the direct-identifier filter.
 */
import { asArray, collectPages, own } from '../collect';
import { DEFAULT_LIMITS, makeEvidenceRecord, makeResourceRef, sortFacts, worstCoverage, type CollectionAdapter, type CollectionContext, type CollectionDiagnostic, type CollectionResult, type Coverage, type PermissionFact, type PlatformCapabilities, type ResourceRef } from '../contracts';

export const JSM_CAPABILITIES: PlatformCapabilities = {
  platform: 'JSM_CLOUD',
  evidence: [
    { kind: 'PERMISSION_FACTS', readable: true, basis: 'INFERRED', note: 'portal exposure derived from an owner-supplied customer-access setting; no REST field for the setting is documented' },
    { kind: 'PRINCIPALS', readable: false, basis: 'DOCUMENTED', note: 'customers are not read: customer and organisation-user lists carry e-mail addresses and are out of scope' },
    { kind: 'RESOURCES', readable: true, basis: 'DOCUMENTED', note: 'service desks, request types, organisations' },
    { kind: 'MEMBERSHIPS', readable: false, basis: 'UNKNOWN', note: 'per-desk organisation endpoint response shape was not visible in the fetched docs' },
    { kind: 'AUDIT_EVENTS', readable: false, basis: 'UNKNOWN', note: 'not assessed' },
  ],
  pagination: { style: 'OFFSET', maxPageSize: null, basis: 'DOCUMENTED' },
  rateLimit: { model: 'platform-managed; 429 handled by shared collector', basis: 'UNKNOWN', onThrottle: 'STOP_AND_MARK_PARTIAL' },
  auditLogRetentionDays: null, auditRetentionBasis: 'UNKNOWN', writeSupported: false, maturity: 'PROTOTYPE_FAKE_FIXTURES',
};

export const ACCESS_SETTINGS = ['PUBLIC', 'OPEN', 'CLOSED'] as const;
export type PortalAccess = (typeof ACCESS_SETTINGS)[number] | 'UNKNOWN';
export type FindingSeverity = 'HIGH' | 'MEDIUM' | 'INFO' | 'UNKNOWN';
export interface PortalFinding { readonly code: string; readonly severity: FindingSeverity; readonly deskId: string | null; readonly detail: string | null }
export interface PortalExposure {
  readonly desk: ResourceRef;
  readonly access: PortalAccess;
  readonly requestTypeCount: number | null;
  readonly requestTypeCoverage: Coverage;
  readonly findings: readonly PortalFinding[];
}
export interface SiteExposure { readonly organizationCount: number | null; readonly organizationsScimManaged: number | null; readonly organizationCoverage: Coverage; readonly findings: readonly PortalFinding[] }
export interface JsmOptions {
  /** Customer-access setting per desk id, supplied by the owner (not readable by REST as far as the fetched docs show). */
  accessSettings?: Readonly<Record<string, string>>;
  /** Whether the reading identity is a project administrator: request types hidden from non-admins are not returned. null = not known. */
  readerIsAdmin?: boolean | null;
  maxDesks?: number;
}
const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const idStr = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? String(v) : null);
/** Offset paging by the documented `start`/`size`/`isLastPage` fields. The `_links.next` URL is never followed, so a foreign or absolute link cannot redirect the collector. */
const nextOf = (b: unknown): string | null => {
  const last = own(b, 'isLastPage'); if (last === true) return null; if (last !== false) throw new Error('bad');
  const start = own(b, 'start'), size = own(b, 'size');
  if (typeof start !== 'number' || typeof size !== 'number' || !Number.isSafeInteger(start) || !Number.isSafeInteger(size) || start < 0 || size < 1) throw new Error('bad');
  return String(start + size);
};
const values = (b: unknown) => asArray(own(b, 'values'));

/** Pure policy: one desk's exposure findings from its access setting and request-type read. */
export function evaluateDeskExposure(deskId: string, access: PortalAccess, requestTypeCount: number | null, requestTypeCoverage: Coverage): PortalFinding[] {
  const f: PortalFinding[] = [];
  if (access === 'PUBLIC') f.push({ code: 'PORTAL_PUBLIC_SIGNUP', severity: 'HIGH', deskId, detail: 'anyone may sign up and raise requests' });
  else if (access === 'OPEN') f.push({ code: 'PORTAL_OPEN_ACCESS', severity: 'MEDIUM', deskId, detail: 'customers outside the project may raise requests without being added' });
  else if (access === 'CLOSED') f.push({ code: 'PORTAL_CLOSED', severity: 'INFO', deskId, detail: null });
  else f.push({ code: 'PORTAL_ACCESS_SETTING_UNKNOWN', severity: 'UNKNOWN', deskId, detail: 'setting not supplied and not readable by the documented REST API' });
  if (access === 'PUBLIC' && (requestTypeCount ?? 0) > 0) f.push({ code: 'PUBLIC_PORTAL_EXPOSES_REQUEST_TYPES', severity: 'HIGH', deskId, detail: `count=${requestTypeCount}` });
  if (requestTypeCoverage !== 'COMPLETE') f.push({ code: 'REQUEST_TYPE_LIST_NOT_COMPLETE', severity: 'UNKNOWN', deskId, detail: 'request types hidden from non-admin readers are not returned; count is a lower bound' });
  return f;
}

export class JsmAdapter implements CollectionAdapter {
  readonly id = 'jsm-prototype';
  constructor(private readonly opts: JsmOptions = {}) {}
  capabilities(): PlatformCapabilities { return JSM_CAPABILITIES; }
  async collect(ctx: CollectionContext): Promise<CollectionResult> { return (await this.collectExposure(ctx)).result; }

  async collectExposure(ctx: CollectionContext): Promise<{ result: CollectionResult; exposure: PortalExposure[]; site: SiteExposure }> {
    const limits = ctx.limits ?? DEFAULT_LIMITS; const T = ctx.transport; const scope = ctx.scope; const at = ctx.nowUtc;
    const diagnostics: CollectionDiagnostic[] = []; const cov: Record<string, Coverage> = {};
    const settings = this.opts.accessSettings ?? {};

    const sd = await collectPages(T, { dataset: 'servicedesks', path: '/rest/servicedeskapi/servicedesk', query: { limit: 50 } }, values, limits, nextOf);
    diagnostics.push(...sd.diagnostics); cov.servicedesks = sd.coverage;
    const desks: ResourceRef[] = []; let skipped = 0;
    for (const r of sd.records) { const o = asObj(r); const id = idStr(o?.id); if (!o || !id) { skipped++; continue; } desks.push(makeResourceRef('JSM_CLOUD', scope, 'CONTAINER', 'jsm.servicedesk', id, o.projectName)); }
    const cap = this.opts.maxDesks ?? desks.length; if (desks.length > cap) { desks.length = cap; diagnostics.push({ dataset: 'servicedesks', code: 'DESK_LIMIT', detail: `limit=${cap}` }); cov.servicedesks = worstCoverage([cov.servicedesks, 'PARTIAL']); }
    if (skipped) { diagnostics.push({ dataset: 'servicedesks', code: 'RECORDS_SKIPPED_MALFORMED', detail: `count=${skipped}` }); cov.servicedesks = worstCoverage([cov.servicedesks, 'PARTIAL']); }

    const adminCov: Coverage = this.opts.readerIsAdmin === true ? 'COMPLETE' : 'UNKNOWN';
    const exposure: PortalExposure[] = []; const resources: ResourceRef[] = [...desks]; const facts: PermissionFact[] = []; let rtBad = 0; let throttled = false;
    for (const desk of desks) {
      const rt = await collectPages(T, { dataset: `requesttypes:${desk.id}`, path: `/rest/servicedeskapi/servicedesk/${encodeURIComponent(desk.id as string)}/requesttype`, query: { limit: 50 } }, values, limits, nextOf);
      diagnostics.push(...rt.diagnostics);
      let n = 0; let bad = 0;
      for (const r of rt.records) { const o = asObj(r); const id = idStr(o?.id); if (!o || !id) { bad++; continue; } n++; resources.push(makeResourceRef('JSM_CLOUD', scope, 'CONTAINER', 'jsm.requesttype', `${desk.id}:${id}`, o.name)); }
      if (bad) diagnostics.push({ dataset: `requesttypes:${desk.id}`, code: 'RECORDS_SKIPPED_MALFORMED', detail: `count=${bad}` });
      let c = worstCoverage([rt.coverage, adminCov, bad ? 'PARTIAL' : 'COMPLETE']); if (rt.coverage === 'FAILED' && n === 0) c = 'FAILED'; if (c !== 'COMPLETE') rtBad++;
      const raw = Object.prototype.hasOwnProperty.call(settings, desk.id as string) ? settings[desk.id as string] : undefined;
      const access: PortalAccess = (ACCESS_SETTINGS as readonly string[]).includes(raw as string) ? (raw as PortalAccess) : 'UNKNOWN';
      if (raw !== undefined && access === 'UNKNOWN') diagnostics.push({ dataset: 'accessSettings', code: 'ACCESS_SETTING_VALUE_UNRECOGNISED', detail: null });
      exposure.push({ desk, access, requestTypeCount: rt.coverage === 'FAILED' ? null : n, requestTypeCoverage: c, findings: evaluateDeskExposure(desk.id as string, access, rt.coverage === 'FAILED' ? null : n, c) });
      if (access === 'PUBLIC' || access === 'OPEN') facts.push({ subject: access === 'PUBLIC' ? { type: 'ANYONE' } : { type: 'AUTHENTICATED_ANY' }, resource: desk, permission: 'portal.create_request', effect: 'ALLOW', grantKind: access === 'PUBLIC' ? 'PUBLIC' : 'AUTHENTICATED_ANY', source: { adapter: this.id, dataset: 'owner-supplied-access-setting', recordRef: null }, observedAtUtc: at, coverage: 'PARTIAL' });
      if (rt.diagnostics.some((d) => d.code === 'RATE_LIMITED')) { throttled = true; break; }
    }
    cov.requesttypes = desks.length === 0 ? cov.servicedesks : rtBad === 0 && !throttled ? 'COMPLETE' : exposure.some((e) => e.requestTypeCoverage !== 'FAILED') ? 'PARTIAL' : 'FAILED';
    if (cov.servicedesks !== 'COMPLETE') cov.requesttypes = worstCoverage([cov.requesttypes, 'PARTIAL']);

    const og = await collectPages(T, { dataset: 'organizations', path: '/rest/servicedeskapi/organization', query: { limit: 50 } }, values, limits, nextOf);
    diagnostics.push(...og.diagnostics); cov.organizations = og.coverage;
    let orgN = 0, scim = 0, orgBad = 0;
    for (const r of og.records) { const o = asObj(r); const id = idStr(o?.id); if (!o || !id) { orgBad++; continue; } orgN++; if (o.scimManaged === true) scim++; resources.push(makeResourceRef('JSM_CLOUD', scope, 'ORGANISATION', 'jsm.organization', id, o.name)); }
    if (orgBad) { diagnostics.push({ dataset: 'organizations', code: 'RECORDS_SKIPPED_MALFORMED', detail: `count=${orgBad}` }); cov.organizations = worstCoverage([cov.organizations, 'PARTIAL']); }
    const siteFindings: PortalFinding[] = [{ code: 'ORGANIZATION_SHARING_SETTING_NOT_READABLE', severity: 'UNKNOWN', deskId: null, detail: 'whether customers can see other customers in their organisation is a setting not exposed by the fetched docs' }];
    if (og.coverage !== 'FAILED' && orgN > 0) siteFindings.push({ code: 'ORGANIZATIONS_SITE_WIDE', severity: 'INFO', deskId: null, detail: `count=${orgN}; scimManaged=${scim}; per-desk membership not read` });
    const site: SiteExposure = { organizationCount: og.coverage === 'FAILED' ? null : orgN, organizationsScimManaged: og.coverage === 'FAILED' ? null : scim, organizationCoverage: cov.organizations, findings: siteFindings };

    // Overall coverage can never be COMPLETE: the access setting is not collected by this adapter, and per-desk organisation membership is not read.
    cov.portalAccessSetting = desks.every((d) => Object.prototype.hasOwnProperty.call(settings, d.id as string)) && desks.length > 0 ? 'PARTIAL' : 'UNKNOWN';
    diagnostics.push({ dataset: 'portalAccessSetting', code: 'NOT_COLLECTED_BY_REST', detail: null });
    const overall = worstCoverage(Object.values(cov));
    const sortedFacts = sortFacts(facts);
    const evidence = [
      makeEvidenceRecord({ platform: 'JSM_CLOUD', scope, kind: 'RESOURCES', observedAtUtc: at, coverage: worstCoverage([cov.servicedesks, cov.requesttypes, cov.organizations]), coverageReason: worstCoverage([cov.servicedesks, cov.requesttypes, cov.organizations]) === 'COMPLETE' ? null : 'RESOURCE_DATASET_INCOMPLETE', payload: resources.map((r) => ({ nativeKind: r.nativeKind, id: r.id, label: r.label })) }),
      makeEvidenceRecord({ platform: 'JSM_CLOUD', scope, kind: 'PERMISSION_FACTS', observedAtUtc: at, coverage: cov.portalAccessSetting, coverageReason: 'ACCESS_SETTING_OWNER_SUPPLIED_OR_ABSENT', payload: sortedFacts }),
    ];
    const result: CollectionResult = { platform: 'JSM_CLOUD', scope, observedAtUtc: at, resources, principals: [], facts: sortedFacts, evidence, coverageByDataset: cov, coverage: overall, diagnostics };
    return { result, exposure, site };
  }
}
