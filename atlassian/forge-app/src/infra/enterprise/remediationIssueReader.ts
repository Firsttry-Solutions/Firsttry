/**
 * Read-only issue adapter for remediation discovery (R71). Every call is made AS THE VIEWING USER through the injected `request` (the Forge binding is
 * `api.asUser().requestJira`; see `forgeViewerRequest`), so Jira itself applies Browse Projects and issue-level security: an issue the viewer may not see is never
 * returned by search and answers 404 on read. There is NO asApp read and NO write call in this file (GET and the documented read-only POST search only).
 * Rate limits: every request goes through the shared QuotaGovernor (`execute`), so 429 handling, pacing and the hourly cap are the collection plane's, not a second copy.
 * Failures: quota waits and 5xx become UNAVAILABLE (never a pass, never "not visible"); a malformed body or an unexpected 4xx THROWS.
 */
import type { GovernedCall, GovernedOutcome, HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import { DISCOVERY_CONVENTIONS, type ExplicitMarker, type IssueDiscoveryPort, type IssueRead, type IssueSearch, type IssueView, type StatusCategory } from '../../domain/enterprise/remediationDiscovery/types';

export type ViewerRequest = (path: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string }) => Promise<HttpResponseLike>;
export interface Governed { execute(spec: GovernedCall): Promise<GovernedOutcome> }

const FIELDS = ['summary', 'status', 'resolution', 'labels', 'project'];
const CATEGORY: Record<string, StatusCategory> = { new: 'TODO', indeterminate: 'IN_PROGRESS', done: 'DONE' };
const HEX64 = /^[0-9a-f]{64}$/;
const q = (s: string): string => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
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
  return { authority: 'VIEWER', issueId: r.id, key: r.key, projectId: proj.id, summary: f.summary, statusCategory: (typeof cat === 'string' && CATEGORY[cat]) || 'UNKNOWN', resolved: f.resolution !== null && f.resolution !== undefined, markers };
}

export function viewerIssueReader(request: ViewerRequest, gov: Governed): IssueDiscoveryPort {
  const H = { Accept: 'application/json', 'Content-Type': 'application/json' };
  const run = (endpoint: string, call: () => Promise<HttpResponseLike>) => gov.execute({ endpoint, call });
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
    async search(s): Promise<IssueSearch> {
      const id = q(s.findingId);
      const jql = `(labels = "${DISCOVERY_CONVENTIONS.labelPrefix}${id}" OR text ~ "\\"${id}\\"") ORDER BY updated DESC`;
      const body = JSON.stringify({ jql, maxResults: Math.min(s.limit, 100), fields: FIELDS, properties: [DISCOVERY_CONVENTIONS.issuePropertyKey], ...(s.cursor ? { nextPageToken: s.cursor } : {}) });
      const o = await run('search/jql', () => request('/rest/api/3/search/jql', { method: 'POST', headers: H, body }));
      if (o.kind !== 'OK') { if (o.kind === 'HTTP_FAILURE' && o.status !== 429 && o.status < 500) throw new Error(`SEARCH_HTTP_${o.status}`); return { outcome: 'UNAVAILABLE', code: unavailable(o) }; }
      const b = rec(o.body); if (!b || !Array.isArray(b.issues)) throw new Error('SEARCH_BODY_MALFORMED');
      const issues: IssueView[] = [];
      for (const [n, raw] of b.issues.entries()) issues.push(toIssueView(raw, n < 10 ? await links(String(rec(raw)?.id ?? '')) : []));
      return { outcome: 'OK', issues, nextCursor: typeof b.nextPageToken === 'string' && b.nextPageToken !== '' ? b.nextPageToken : null };
    },
    async getIssue(issueId): Promise<IssueRead> {
      const path = `/rest/api/3/issue/${encodeURIComponent(issueId)}?fields=${FIELDS.join(',')}&properties=${encodeURIComponent(DISCOVERY_CONVENTIONS.issuePropertyKey)}`;
      const o = await run('issue/get', () => request(path, { method: 'GET', headers: H }));
      if (o.kind === 'HTTP_FAILURE' && (o.status === 404 || o.status === 403)) return { outcome: 'NOT_VISIBLE_OR_GONE' };
      if (o.kind !== 'OK') { if (o.kind === 'HTTP_FAILURE' && o.status !== 429 && o.status < 500) throw new Error(`ISSUE_HTTP_${o.status}`); return { outcome: 'UNAVAILABLE', code: unavailable(o) }; }
      return { outcome: 'VISIBLE', issue: toIssueView(o.body, await links(issueId)) };
    },
  };
}

/** Forge binding: the VIEWER's authority (`asUser`). Only reachable from an interactive resolver after central authorisation; never from the scheduled or queue entries. */
export function forgeViewerRequest(): ViewerRequest {
  const api = require('@forge/api') as { default: any; route: any };
  const route = api.route;
  return (path, init) => (api.default as any).asUser().requestJira(route([path] as unknown as TemplateStringsArray), init);
}
