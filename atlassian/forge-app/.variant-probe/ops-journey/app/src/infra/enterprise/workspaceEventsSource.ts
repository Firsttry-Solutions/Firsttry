/**
 * Workspace Events audit source, adapter 2 behind AuditEventSource (R77 CR-13). FIXTURE-DRIVEN ONLY: it is not wired to a resolver, scheduler or manifest, requires an injected read port, and makes no
 * call by itself. Enabling it needs a new scope decision and hosted proof (docs/enterprise/AUDIT_EVENT_PORT_R77.md).
 *
 * Wire facts (see the doc for sources and dates):
 *   VERIFIED    paths GET /audit-log/v1/workspaces/{workspaceId}/events and /event-actions on the api.atlassian.com gateway (not /ex/jira/{cloudId}); workspaceId is an ARI; cursor-based pagination and
 *               typed filters from, to, action, actor.id, q (RFC-144); event-actions answers JSON:API {data:[{id,type,attributes}],links,meta}; scopes: manage:jira-configuration (classic) and
 *               read:audit-log:jira + read:user:jira (RFC-160 thread); a Forge asApp requestAtlassian call to the path failed with INVALID_TARGET_URL on @forge/api 8.2.0 (community report, not Atlassian).
 *   UNVERIFIED  the field names INSIDE an event of the /events response. This adapter assumes the same JSON:API envelope as event-actions and the Organizations events API
 *               ({data:[{id,type,attributes:{time,action:{id,displayName,groupDisplayName},actor:{id},source,object:{type}}}],links:{next},meta:{next,page_size}}). Any response that does not fit is
 *               reported as RESPONSE_SHAPE_UNEXPECTED (UNKNOWN / PARTIAL) and never guessed.
 */
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import { cleanText, isSafeCursor, isValidEventId, parseRetryAfter, type AuditEventSource, type AuditPageResult, type NeutralAuditEvent } from '../../domain/enterprise/auditEventPort';

export interface WorkspaceEventsReadPort { get(path: string): Promise<HttpResponseLike> }
export const WORKSPACE_EVENTS_SCOPE_SETS: ReadonlyArray<readonly string[]> = Object.freeze([['manage:jira-configuration'], ['read:audit-log:jira', 'read:user:jira']]);
const WORKSPACE_ARI = /^ari:cloud:jira::site\/[A-Za-z0-9-]{1,64}$/;

function toEvent(raw: unknown): NeutralAuditEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { id?: unknown; attributes?: { time?: unknown; action?: { id?: unknown; displayName?: unknown; groupDisplayName?: unknown } | null; actor?: { id?: unknown } | null; source?: unknown; object?: { type?: unknown } | null } | null };
  const a = o.attributes; if (!a || typeof a !== 'object' || !isValidEventId(o.id)) return null;
  const ms = typeof a.time === 'string' ? Date.parse(a.time) : NaN;
  const cat = cleanText(a.action?.groupDisplayName, 60); if (!Number.isFinite(ms) || cat === '') return null;
  return { eventId: o.id, createdUtc: new Date(ms).toISOString(), category: cat, eventSource: cleanText(a.source, 60) || null, summary: cleanText(a.action?.displayName, 80), objectType: cleanText(a.object?.type, 40) || null, authorId: typeof a.actor?.id === 'string' ? a.actor.id : null };
}
/** The continuation must stay on this workspace's events path; a link to another host, path or workspace is foreign and is refused. Returns the cursor, null (none) or undefined (foreign/invalid). */
function nextCursor(b: { meta?: { next?: unknown } | null; links?: { next?: unknown } | null }, workspaceId: string): string | null | undefined {
  const m = b.meta?.next, l = b.links?.next;
  if (m !== undefined && m !== null) return isSafeCursor(m) ? m : undefined;
  if (l === undefined || l === null) return null;
  if (typeof l !== 'string' || l.length > 2048) return undefined;
  const mm = /^(?:https:\/\/api\.atlassian\.com)?(\/audit-log\/v1\/workspaces\/([^/?#]+)\/events)\?(.*)$/.exec(l); if (!mm) return undefined;
  let ws: string; try { ws = decodeURIComponent(mm[2]); } catch {
    // AUDIT-ALLOW: a malformed workspace segment makes the next link unusable (undefined): the page chain stops as unsafe-cursor and is reported, never followed
    return undefined;
  }
  if (ws !== workspaceId) return undefined;
  const c = new URLSearchParams(mm[3]).get('cursor'); return isSafeCursor(c) ? c : undefined;
}
export function workspaceEventsSource(port: WorkspaceEventsReadPort, workspaceId: string): AuditEventSource {
  return {
    id: 'WORKSPACE_EVENTS',
    acceptedScopeSets: WORKSPACE_EVENTS_SCOPE_SETS,
    async fetchPage(q): Promise<AuditPageResult> {
      if (!WORKSPACE_ARI.test(workspaceId)) return { kind: 'FAILED', reason: 'WORKSPACE_ID_INVALID' };
      if (q.cursor !== null && !isSafeCursor(q.cursor)) return { kind: 'FAILED', reason: 'CURSOR_INVALID' };
      const r = await port.get(`/audit-log/v1/workspaces/${encodeURIComponent(workspaceId)}/events?limit=${q.limit}&from=${encodeURIComponent(new Date(q.fromMs).toISOString())}&to=${encodeURIComponent(new Date(q.toMs).toISOString())}${q.cursor === null ? '' : '&cursor=' + encodeURIComponent(q.cursor)}`);
      if (!r.ok) return r.status === 401 || r.status === 403 ? { kind: 'DENIED', status: r.status } : r.status === 429 ? { kind: 'RATE_LIMITED', retryAfterSeconds: parseRetryAfter(r.headers.get('Retry-After')) } : { kind: 'FAILED', reason: 'HTTP_' + r.status };
      let b: unknown; try { b = await r.json(); } catch { b = undefined; }
      const data = b && typeof b === 'object' && Array.isArray((b as { data?: unknown }).data) ? (b as { data: unknown[] }).data : null;
      if (data === null) return { kind: 'FAILED', reason: 'RESPONSE_SHAPE_UNEXPECTED' };
      if (data.length > q.limit * 2) return { kind: 'FAILED', reason: 'OVERSIZED_PAGE' };
      const next = nextCursor(b as never, workspaceId); if (next === undefined) return { kind: 'FAILED', reason: 'FOREIGN_CONTINUATION' };
      const events: NeutralAuditEvent[] = []; let unreadable = 0;
      for (const x of data) { const e = toEvent(x); if (e === null) unreadable++; else events.push(e); }
      return { kind: 'PAGE', events, unreadable, nextCursor: data.length === 0 ? null : next };
    },
  };
}
