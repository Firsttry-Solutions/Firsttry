/**
 * Jira audit-record source (R77, flag ENTERPRISE_AUDIT_RECORD_SOURCE, default OFF). Reads GET /rest/api/3/auditing/record through an injected read-only port; NOT wired to any resolver, scheduler
 * or consumer. Requires read:audit-log:jira + read:user:jira (or the classic manage:jira-configuration, rejected by policy) at runtime: scope missing or 401/403 means NOT_PERMITTED, never an empty list.
 * Minimisation: author account ids become pseudonyms through the injected deriveActor (the app's actor derivation, which yields NONE while identity persistence is not consented) and are not stored in the clear; authorKey, remoteAddress, objectItem names, associatedItems, changedValues and the description
 * are DROPPED. Storage: family AUDIT_RECORD, day shards plus one watermark, TTL = the customer's audit retention (<= 365 days). Incremental: the watermark advances only after a COMPLETE read and the next
 * read starts OVERLAP before it; records are deduplicated by Jira record id, so a replay or an overlap never duplicates.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import { cleanText, collectAuditEvents, parseRetryAfter, PAGE_SIZE, AUDIT_RECORD_FLAG, OVERLAP_MS, MAX_PAGES, INITIAL_WINDOW_DAYS, MAX_ENTRIES_STORED, DAY_MS, readAttribution,
  type AuditEventSource, type AuditPageResult, type AuditSourceContext, type CollectOutcome, type NeutralAuditEvent, type Watermark } from '../../domain/enterprise/auditEventPort';
import { auditRecordDayKey, auditRecordWatermarkKey } from '../../domain/enterprise/storageKeys';

// Kept as the public surface of this module (R77 scopes); the logic now lives behind the AuditEventSource port (domain/enterprise/auditEventPort.ts).
export { AUDIT_RECORD_FLAG, PAGE_SIZE, MAX_PAGES, OVERLAP_MS, INITIAL_WINDOW_DAYS, MAX_ENTRIES_STORED, DAY_MS, readAttribution };
export type { AuditSourceContext, Watermark, CollectOutcome };
export const AUDIT_RECORD_SCOPES = Object.freeze(['read:audit-log:jira', 'read:user:jira'] as const);
export const CLASSIC_AUDIT_SCOPE = 'manage:jira-configuration';
export interface AuditReadPort { get(path: string): Promise<HttpResponseLike> }
export const watermarkKey = auditRecordWatermarkKey;
export const dayKey = auditRecordDayKey;

/** Adapter 1: GET /rest/api/3/auditing/record (offset paging; shape from the Jira OpenAPI v3 example). The cursor is the numeric offset. */
function toEvent(raw: unknown): NeutralAuditEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { id?: unknown; created?: unknown; category?: unknown; eventSource?: unknown; summary?: unknown; authorAccountId?: unknown; objectItem?: { typeName?: unknown } | null };
  if (!Number.isSafeInteger(o.id) || (o.id as number) < 0) return null;
  const ms = typeof o.created === 'string' ? Date.parse(o.created.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : NaN;   // Jira writes +0000
  const cat = cleanText(o.category, 60); if (!Number.isFinite(ms) || cat === '') return null;
  return { eventId: String(o.id), createdUtc: new Date(ms).toISOString(), category: cat, eventSource: cleanText(o.eventSource, 60) || null, summary: cleanText(o.summary, 80), objectType: cleanText(o.objectItem?.typeName, 40) || null, authorId: typeof o.authorAccountId === 'string' ? o.authorAccountId : null };
}
export function jiraAuditRecordSource(port: AuditReadPort): AuditEventSource {
  return {
    id: 'JIRA_AUDIT_RECORDS',
    acceptedScopeSets: [[CLASSIC_AUDIT_SCOPE], [...AUDIT_RECORD_SCOPES]],
    async fetchPage(q): Promise<AuditPageResult> {
      if (q.cursor !== null && !/^\d{1,9}$/.test(q.cursor)) return { kind: 'FAILED', reason: 'CURSOR_INVALID' };
      const at = q.cursor === null ? 0 : Number(q.cursor);
      const r = await port.get(`/rest/api/3/auditing/record?offset=${at}&limit=${q.limit}&from=${encodeURIComponent(new Date(q.fromMs).toISOString())}&to=${encodeURIComponent(new Date(q.toMs).toISOString())}`);
      if (!r.ok) return r.status === 401 || r.status === 403 ? { kind: 'DENIED', status: r.status } : r.status === 429 ? { kind: 'RATE_LIMITED', retryAfterSeconds: parseRetryAfter(r.headers.get('Retry-After')) } : { kind: 'FAILED', reason: 'HTTP_' + r.status };
      let b: unknown; try { b = await r.json(); } catch { b = undefined; }
      const recs = b && typeof b === 'object' && Array.isArray((b as { records?: unknown }).records) ? (b as { records: unknown[] }).records : null;
      if (recs === null) return { kind: 'FAILED', reason: 'RESPONSE_SHAPE_UNEXPECTED' };
      if (recs.length > q.limit * 2) return { kind: 'FAILED', reason: 'OVERSIZED_PAGE' };
      const events: NeutralAuditEvent[] = []; let unreadable = 0;
      for (const x of recs) { const e = toEvent(x); if (e === null) unreadable++; else events.push(e); }
      const next = at + recs.length; const total = Number.isSafeInteger((b as { total?: unknown }).total) ? (b as { total: number }).total : null;
      const done = recs.length === 0 || (recs.length < q.limit && total === null) || (total !== null && next >= total);
      return { kind: 'PAGE', events, unreadable, nextCursor: done ? null : String(next) };
    },
  };
}

export const collectAuditRecords = (kv: KvStore, port: AuditReadPort, c: AuditSourceContext): Promise<CollectOutcome> => collectAuditEvents(kv, jiraAuditRecordSource(port), c);
