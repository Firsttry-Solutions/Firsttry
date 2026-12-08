/**
 * Read-only issue adapter for remediation discovery (R71). Every call is made AS THE VIEWING USER through the injected `request` (the Forge binding is
 * `api.asUser().requestJira`; see `forgeViewerRequest`), so Jira itself applies Browse Projects and issue-level security: an issue the viewer may not see is never
 * returned by search and answers 404 on read. There is NO asApp read and NO write call in this file (GET and the documented read-only POST search only).
 * Rate limits: every request goes through the shared QuotaGovernor (`execute`), so 429 handling, pacing and the hourly cap are the collection plane's, not a second copy.
 * Failures: quota waits and 5xx become UNAVAILABLE (never a pass, never "not visible"); a malformed body or an unexpected 4xx THROWS.
 */
import type { GovernedCall, GovernedOutcome, HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import { DISCOVERY_CONVENTIONS, LIMITS, type ExplicitMarker, type FindingContext, type IssueDiscoveryPort, type IssueRead, type IssueSearch, type IssueView, type StatusCategory } from '../../domain/enterprise/remediationDiscovery/types';

export type ViewerRequest = (path: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string }) => Promise<HttpResponseLike>;
export interface Governed { execute(spec: GovernedCall): Promise<GovernedOutcome> }

const FIELDS = ['summary', 'status', 'resolution', 'labels', 'project', 'issuetype', 'components', 'fixVersions', 'created', 'issuelinks'];
const CATEGORY: Record<string, StatusCategory> = { new: 'TODO', indeterminate: 'IN_PROGRESS', done: 'DONE' };
const HEX64 = /^[0-9a-f]{64}$/;
const DQ = String.fromCharCode(34), BSL = String.fromCharCode(92);
/** Escapes backslash and double quote for a JQL string (written without a quote inside a regex literal: the static state scan masks strings and would mis-read it). */
const q = (s: string): string => s.split(BSL).join(BSL + BSL).split(DQ).join(BSL + DQ);
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function toIssueView(raw: unknown, remoteLinks: readonly unknown[]): IssueView {
  const r = rec(raw), f = rec(r?.fields);
  if (!r || !f || typeof r.id !== 'string' || typeof r.key !== 'string' || typeof f.summary !== 'string') throw new Error('ISSUE_BODY_MALFORMED');
  const proj = rec(f.project); if (!proj || typeof proj.id !== 'string') throw new Error('ISSUE_BODY_MALFORMED');
  const cat = rec(rec(f.status)?.statusCategory)?.key;
  const markers: ExplicitMarker[] = [];
  const prop = rec(rec(r.properties)?.[DISCOVERY_CONVENTIONS.issuePropertyKey]);
  if (prop && typeof prop.findingId === 'string') markers.push({ source: 'PROPERTY', findingId: prop.findingId, evidenceHash: typeof prop.evidenceHash === 'string' && HEX64.test(prop.evidenceHash) ? prop.evidenceHash : null });
  if (Array.isArray(f.labels)) for (const l of f.labels) if (typeof l === 'string' && l.startsWith(DISCOVERY_CONVENTIONS.labelPrefix)) markers.push({ source: 'LABEL', findingId: l.slice(DISCOVERY_CONVENTIONS.labelPrefix.length), evidenceHash: null });
  for (const l of remoteLinks) { const g = rec(l)?.globalId; if (typeof g === 'string' && g.startsWith(DISCOVERY_CONVENTIONS.remoteLinkGlobalIdPrefix)) markers.push({ source: 'REMOTE_LINK', findingId: g.slice(DISCOVERY_CONVENTIONS.remoteLinkGlobalIdPrefix.length), evidenceHash: null }); }
  const names = (v: unknown): string[] => (Array.isArray(v) ? v.map(x => rec(x)?.name).filter((n): n is string => typeof n === 'string').slice(0, 20) : []);
  const created = typeof f.created === 'string' ? Date.parse(f.created) : NaN;
  // issue links: ids only (never the embedded stub, never its fields): every linked issue is re-read as the viewer before it counts for anything
  const linked: string[] = [];
  if (Array.isArray(f.issuelinks)) for (const l of f.issuelinks.slice(0, 50)) { const o = rec(l); const id = rec(o?.inwardIssue)?.id ?? rec(o?.outwardIssue)?.id; if (typeof id === 'string' && /^[0-9]{1,18}$/.test(id)) linked.push(id); }
  return {
    authority: 'VIEWER', issueId: r.id, key: r.key, projectId: proj.id, summary: f.summary, statusCategory: (typeof cat === 'string' && CATEGORY[cat]) || 'UNKNOWN', resolved: f.resolution !== null && f.resolution !== undefined, markers,
    issueType: typeof rec(f.issuetype)?.name === 'string' ? (rec(f.issuetype)!.name as string) : null, components: names(f.components), labels: Array.isArray(f.labels) ? f.labels.filter((l): l is string => typeof l === 'string').slice(0, 30) : [],
    fixVersions: names(f.fixVersions), createdAtMs: Number.isFinite(created) ? created : null, linkedIssueIds: [...new Set(linked)],
  };
}

/** JQL-safe phrase: letters, digits, space, dot, dash, underscore only (anything else is dropped: a customer-controlled name must never alter the query). */
/** One quoted-phrase text clause (the phrase is already JQL-safe). */
const phraseClause = (t: string): string => 'text ~ ' + DQ + BSL + DQ + t + BSL + DQ + DQ;
export const jqlPhrase = (t: string): string => String(t).replace(/[^A-Za-z0-9 ._-]/g, '').trim().slice(0, 80);

/**
 * `maxRequests` is the per-view request budget (one reader per invocation): every Jira request of one discovery view counts, and past the budget the reader answers UNAVAILABLE
 * (WAIT_QUOTA_LOCAL_HOURLY_CAP) instead of sending more. Cost model (UNVERIFIED points per request; the governor charges 1 per request): worst case per view is 60 requests,
 * typically 5 to 12 (1 project read, 1 explicit search, 1 context search, 0 to 1 related search, up to 5 visibility re-reads, 2 for an existing task).
 */
export type ViewerIssueReader = IssueDiscoveryPort & {
  /** Key of a project AS THE VIEWER (GET /rest/api/3/project/{id}, read:jira-work, 404 when the viewer cannot browse it): null when unreadable, unknown or unavailable. */
  projectKey(projectId: string): Promise<string | null>;
};
export function viewerIssueReader(request: ViewerRequest, gov: Governed, opts: { maxRequests?: number } = {}): ViewerIssueReader {
  const H = { Accept: 'application/json', 'Content-Type': 'application/json' };
  const maxRequests = opts.maxRequests ?? LIMITS.MAX_VIEW_REQUESTS; let used = 0;
  const run = async (endpoint: string, call: () => Promise<HttpResponseLike>): Promise<GovernedOutcome> => {
    if (used >= maxRequests) return { kind: 'WAIT_QUOTA', resumeAfterMs: 0, reason: 'LOCAL_HOURLY_CAP' };
    used++; return gov.execute({ endpoint, call });
  };
  const unavailable = (o: GovernedOutcome): string => (o.kind === 'WAIT_QUOTA' ? `WAIT_QUOTA_${o.reason}` : o.kind === 'RETRY_LATER' ? o.code : o.kind === 'HTTP_FAILURE' ? `HTTP_${o.status}` : 'UNKNOWN');
  /** Remote links of one issue as the viewer. A 404 means the viewer lost sight of it between calls: no markers (never a throw, never content). */
  const links = async (id: string): Promise<unknown[]> => {
    const o = await run('issue/remotelink', () => request(`/rest/api/3/issue/${encodeURIComponent(id)}/remotelink`, { method: 'GET', headers: H }));
    if (o.kind === 'OK') { if (!Array.isArray(o.body)) throw new Error('REMOTELINK_BODY_MALFORMED'); return o.body; }
    if (o.kind === 'HTTP_FAILURE' && (o.status === 404 || o.status === 403)) return [];
    if (o.kind === 'HTTP_FAILURE' && o.status !== 429) throw new Error(`REMOTELINK_HTTP_${o.status}`);
    return [];   // quota/5xx: markers from property and label remain; absence of a remote-link marker is not a verdict
  };
  return {
    async projectKey(projectId): Promise<string | null> {
      if (!/^[0-9]{1,18}$/.test(projectId)) return null;   // 'SITE' (a site-wide item) has no project
      const o = await run('project/get', () => request(`/rest/api/3/project/${encodeURIComponent(projectId)}`, { method: 'GET', headers: H }));
      const key = o.kind === 'OK' ? rec(o.body)?.key : null;
      return typeof key === 'string' && /^[A-Za-z][A-Za-z0-9_]{1,31}$/.test(key) ? key : null;
    },
    async search(s): Promise<IssueSearch> {
      const id = q(s.findingId);
      const source = s.source ?? 'EXPLICIT';
      let jql: string;
      if (source === 'CONTEXT') {
        const phrases = [...new Set(s.terms.map(jqlPhrase).filter(t => t.length >= 4))].slice(0, 6);
        if (phrases.length === 0) return { outcome: 'OK', issues: [], nextCursor: null };
        jql = '(' + phrases.map(phraseClause).join(' OR ') + ') ORDER BY updated DESC';
      } else if (source === 'RELATED') {
        const ids = (s.ids ?? []).filter(x => /^[0-9]{1,18}$/.test(x)).slice(0, LIMITS.MAX_RELATED_IDS);
        if (ids.length === 0) return { outcome: 'OK', issues: [], nextCursor: null };
        jql = `id in (${ids.join(',')}) ORDER BY updated DESC`;
      } else if (s.findingIds && s.findingIds.length > 0) {
        // list view: ONE query for the findings of a page (bounded), instead of one per finding
        const ids = [...new Set(s.findingIds.map(q))].slice(0, LIMITS.LIST_PAGE_SIZE);
        jql = `(labels in (${ids.map(i => DQ + DISCOVERY_CONVENTIONS.labelPrefix + i + DQ).join(',')}) OR ${ids.map(i => 'text ~ ' + DQ + BSL + DQ + i + BSL + DQ + DQ).join(' OR ')}) ORDER BY updated DESC`;
      } else jql = `(labels = "${DISCOVERY_CONVENTIONS.labelPrefix}${id}" OR text ~ "\\"${id}\\"") ORDER BY updated DESC`;
      const body = JSON.stringify({ jql, maxResults: Math.min(s.limit, 100), fields: FIELDS, properties: [DISCOVERY_CONVENTIONS.issuePropertyKey], ...(s.cursor ? { nextPageToken: s.cursor } : {}) });
      const o = await run('search/jql', () => request('/rest/api/3/search/jql', { method: 'POST', headers: H, body }));
      if (o.kind !== 'OK') {
        // a query the customer's own names made invalid (400) is not a verdict and must not crash the view: the context and related sources report UNAVAILABLE; the explicit query is ours and a 400 there is a defect
        if (o.kind === 'HTTP_FAILURE' && o.status === 400 && source !== 'EXPLICIT') return { outcome: 'UNAVAILABLE', code: 'JQL_REJECTED' };
        if (o.kind === 'HTTP_FAILURE' && o.status !== 429 && o.status < 500) throw new Error(`SEARCH_HTTP_${o.status}`);
        return { outcome: 'UNAVAILABLE', code: unavailable(o) };
      }
      const b = rec(o.body); if (!b || !Array.isArray(b.issues)) throw new Error('SEARCH_BODY_MALFORMED');
      const issues: IssueView[] = [];
      for (const [n, raw] of b.issues.entries()) issues.push(toIssueView(raw, source === 'EXPLICIT' && n < 10 ? await links(String(rec(raw)?.id ?? '')) : []));
      return { outcome: 'OK', issues, nextCursor: typeof b.nextPageToken === 'string' && b.nextPageToken !== '' ? b.nextPageToken : null };
    },
    async getIssue(issueId, o2): Promise<IssueRead> {
      const path = `/rest/api/3/issue/${encodeURIComponent(issueId)}?fields=${FIELDS.join(',')}&properties=${encodeURIComponent(DISCOVERY_CONVENTIONS.issuePropertyKey)}`;
      const o = await run('issue/get', () => request(path, { method: 'GET', headers: H }));
      if (o.kind === 'HTTP_FAILURE' && (o.status === 404 || o.status === 403)) return { outcome: 'NOT_VISIBLE_OR_GONE' };
      if (o.kind !== 'OK') { if (o.kind === 'HTTP_FAILURE' && o.status !== 429 && o.status < 500) throw new Error(`ISSUE_HTTP_${o.status}`); return { outcome: 'UNAVAILABLE', code: unavailable(o) }; }
      return { outcome: 'VISIBLE', issue: toIssueView(o.body, o2?.light ? [] : await links(issueId)) };
    },
  };
}

/** Forge binding: the VIEWER's authority (`asUser`). Only reachable from an interactive resolver after central authorisation; never from the scheduled or queue entries. */
export function forgeViewerRequest(): ViewerRequest {
  const api = require('@forge/api') as { default: any; route: any };
  const route = api.route;
  return (path, init) => (api.default as any).asUser().requestJira(route([path] as unknown as TemplateStringsArray), init);
}
