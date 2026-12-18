/**
 * Forge adapter of the create-task WRITE port (R77 C1, VARIANT: not part of src/, not built, not wired). Runs as the INVOKING, APPROVING administrator (`asUser`), never `asApp`. The only write it can express is
 * `POST /rest/api/3/issue` (documented: 201, scopes write:issue:jira, write:comment:jira, write:comment.property:jira, write:attachment:jira, read:issue:jira); everything else is a GET on three documented read
 * endpoints. Every path is allowlisted before a request is made. The issue body is built here from the approved plan only (project key, issue type id, summary, ADF description, labels); no other field is ever sent.
 */
import api from '@forge/api';
import type { IssueView, TargetInfo, TaskSpec, TaskWritePort } from '../../src/domain/enterprise/writes/createTask';
import type { PortOutcome } from '../../src/domain/enterprise/writes/writePort';
import { parseRetryAfter } from '../../src/domain/enterprise/collection/retryAfter';

const { assumeTrustedRoute } = require('@forge/api') as { assumeTrustedRoute: (r: string) => unknown };
interface Resp { readonly ok: boolean; readonly status: number; readonly headers: { get(n: string): string | null }; json(): Promise<any> }
export const CREATE_PATH = '/rest/api/3/issue';
export const pathAllowed = (method: 'GET' | 'POST', path: string): boolean => typeof path === 'string' && path.length < 400 && (method === 'POST' ? path === CREATE_PATH
  : /^\/rest\/api\/3\/issue\/createmeta\/[A-Z][A-Z0-9_]{1,9}\/issuetypes\?maxResults=100$/.test(path) || /^\/rest\/api\/3\/search\/jql\?jql=labels%20%3D%20%22ft-[0-9a-f]{24}%22&maxResults=3&fields=summary$/.test(path) || /^\/rest\/api\/3\/issue\/[A-Z][A-Z0-9_]{1,9}-[0-9]{1,9}\?fields=summary,labels,project$/.test(path));
function classify(res: Resp, nowMs: () => number): Exclude<PortOutcome<never>, { status: 'OK' }> | null {
  if (res.ok) return null; if (res.status === 401 || res.status === 403) return { status: 'FORBIDDEN' }; if (res.status === 404) return { status: 'NOT_FOUND' }; if (res.status === 400 || res.status === 409 || res.status === 422) return { status: 'CONFLICT' };
  if (res.status === 429) { const ra = parseRetryAfter(res.headers.get('Retry-After'), nowMs()); return { status: 'RATE_LIMITED', retryAfterSec: ra.kind === 'SECONDS' ? ra.seconds : null }; } return { status: 'ERROR', transient: res.status >= 500 };
}
const call = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<Resp> => {
  if (!pathAllowed(method, path)) throw new Error('WRITE_PATH_NOT_ALLOWED');
  return (api as any).asUser().requestJira(assumeTrustedRoute(path), method === 'GET' ? { headers: { Accept: 'application/json' } } : { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
};
const adf = (t: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: t ? [{ type: 'text', text: t }] : [] }] });
const guard = (e: unknown): PortOutcome<never> => { if (e instanceof Error && e.message === 'WRITE_PATH_NOT_ALLOWED') throw e; return { status: 'ERROR', transient: true }; };

/** Page size requested by the marker search (`maxResults=3` in the allow-listed path). */
export const MARKER_PAGE_SIZE = 3;
/**
 * A marker search answer (GET /rest/api/3/search/jql, token-based pagination: `issues`, `isLast`, `nextPageToken`) is trusted ONLY when it is one COMPLETE, consistent page: `issues` is an array of at most the requested page
 * size, every element has a well-formed, distinct key, `isLast` is exactly `true` and no `nextPageToken` is present. Anything else is UNKNOWN (an error outcome): a partial page (isLast false or a token not followed),
 * contradictory pagination metadata, a missing or non-boolean isLast, an oversized or duplicated page. It never reads as "no duplicate exists" or "exactly one exists". The page is deliberately NOT followed: the marker is
 * unique by construction, so a second page is itself an anomaly for a human to reconcile, and one request keeps the search bounded.
 */
export function markerKeys(b: any): PortOutcome<readonly string[]> {
  const unknown: PortOutcome<readonly string[]> = { status: 'ERROR', transient: true };
  if (!b || typeof b !== 'object' || !Array.isArray(b.issues)) return unknown;
  if (b.isLast !== true) return unknown;
  if (b.nextPageToken !== undefined && b.nextPageToken !== null) return unknown;
  if (b.issues.length > MARKER_PAGE_SIZE) return unknown;
  const keys: string[] = [];
  for (const i of b.issues) { const k = i && typeof i === 'object' ? i.key : undefined; if (typeof k !== 'string' || !/^[A-Z][A-Z0-9_]+-\d+$/.test(k) || keys.includes(k)) return unknown; keys.push(k); }
  return { status: 'OK', value: keys };
}

export function forgeTaskWritePort(nowMs: () => number = Date.now): TaskWritePort {
  return {
    async checkTarget(projectKey, issueTypeId): Promise<PortOutcome<TargetInfo>> {
      try { const r = await call('GET', `/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=100`); const c = classify(r, nowMs); if (c) return c; const b = await r.json(); const list: any[] = Array.isArray(b?.issueTypes) ? b.issueTypes : Array.isArray(b?.values) ? b.values : [];
        const t = list.find((x) => String(x?.id) === issueTypeId); return { status: 'OK', value: { projectKey, issueTypeId, issueTypeName: t && typeof t.name === 'string' ? t.name : '', createAllowed: !!t && t.subtask !== true } }; } catch (e) { return guard(e); }
    },
    async findByMarker(marker): Promise<PortOutcome<readonly string[]>> {
      try { const r = await call('GET', `/rest/api/3/search/jql?jql=labels%20%3D%20%22${marker}%22&maxResults=3&fields=summary`); const c = classify(r, nowMs); if (c) return c; const b = await r.json(); return markerKeys(b); } catch (e) { return guard(e); }
    },
    async readIssue(key): Promise<PortOutcome<IssueView | null>> {
      try { const r = await call('GET', `/rest/api/3/issue/${key}?fields=summary,labels,project`); if (r.status === 404) return { status: 'OK', value: null }; const c = classify(r, nowMs); if (c) return c; const b = await r.json(); const f = b?.fields;
        return { status: 'OK', value: f && typeof f.summary === 'string' ? { ...(typeof b.id === 'string' && /^[0-9]{1,18}$/.test(b.id) ? { id: b.id } : {}), key: String(b.key), projectKey: String(f.project?.key ?? ''), summary: f.summary, labels: Array.isArray(f.labels) ? f.labels.map(String) : [] } : null }; } catch (e) { return guard(e); }
    },
    async createIssue(spec: TaskSpec, _marker): Promise<PortOutcome<{ key: string }>> {
      try { const r = await call('POST', CREATE_PATH, { fields: { project: { key: spec.projectKey }, issuetype: { id: spec.issueTypeId }, summary: spec.summary, description: adf(spec.description), labels: spec.labels } }); const c = classify(r, nowMs); if (c) return c;
        const b = await r.json().catch(() => null); const k = b && typeof b.key === 'string' && /^[A-Z][A-Z0-9_]+-\d+$/.test(b.key) ? b.key : null; return k ? { status: 'OK', value: { key: k } } : { status: 'ERROR', transient: true }; } catch (e) { return guard(e); }   // 201 without a readable key = outcome unknown
    },
  };
}
