/**
 * Jira audit-record source (R77, flag ENTERPRISE_AUDIT_RECORD_SOURCE, default OFF). Reads GET /rest/api/3/auditing/record through an injected read-only port; NOT wired to any resolver, scheduler
 * or consumer. Requires read:audit-log:jira + read:user:jira (or the classic manage:jira-configuration, rejected by policy) at runtime: scope missing or 401/403 means NOT_PERMITTED, never an empty list.
 * Minimisation: author account ids become pseudonyms through the injected deriveActor (the app's actor derivation, which yields NONE while identity persistence is not consented) and are not stored in the clear; authorKey, remoteAddress, objectItem names, associatedItems, changedValues and the description
 * are DROPPED. Storage: family AUDIT_RECORD, day shards plus one watermark, TTL = the customer's audit retention (<= 365 days). Incremental: the watermark advances only after a COMPLETE read and the next
 * read starts OVERLAP before it; records are deduplicated by Jira record id, so a replay or an overlap never duplicates.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import { NO_ACTOR, containsDirectIdentifier, type ActorRef } from '../../domain/enterprise/actorRef';
import { buildChangeAttribution, emptyAttribution, type AttributionEntry, type ChangeAttribution } from '../../domain/enterprise/changeAttribution';
import { AUDIT_TTL_MAX_DAYS } from '../../domain/enterprise/auditRetention';
import { auditRecordDayKey, auditRecordWatermarkKey } from '../../domain/enterprise/storageKeys';

export const AUDIT_RECORD_FLAG = 'ENTERPRISE_AUDIT_RECORD_SOURCE' as const;
export const AUDIT_RECORD_SCOPES = Object.freeze(['read:audit-log:jira', 'read:user:jira'] as const);
export const CLASSIC_AUDIT_SCOPE = 'manage:jira-configuration';
export const PAGE_SIZE = 100, MAX_PAGES = 20, OVERLAP_MS = 10 * 60_000, INITIAL_WINDOW_DAYS = 30, MAX_ENTRIES_STORED = 5000, DAY_MS = 86_400_000;
export interface AuditReadPort { get(path: string): Promise<HttpResponseLike> }
export interface AuditSourceContext { env: Readonly<Record<string, string | undefined>>; grantedScopes: readonly string[] | null; nowMs: number; deriveActor: (accountId: string) => ActorRef; retentionTtlDays: number; outOfTime?: () => boolean }
export interface Watermark { readonly schema: 1; readonly coveredToMs: number; readonly coveredFromMs: number }
export const watermarkKey = auditRecordWatermarkKey;
export const dayKey = auditRecordDayKey;

const cleanText = (v: unknown, max: number): string => { const s = typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').slice(0, max) : ''; return containsDirectIdentifier(s) || /@/.test(s) ? 'REDACTED' : s; };
function toEntry(raw: unknown, derive: (accountId: string) => ActorRef): AttributionEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { id?: unknown; created?: unknown; category?: unknown; eventSource?: unknown; summary?: unknown; authorAccountId?: unknown; objectItem?: { typeName?: unknown } | null };
  if (!Number.isSafeInteger(o.id) || (o.id as number) < 0) return null;
  const ms = typeof o.created === 'string' ? Date.parse(o.created.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : NaN;   // Jira writes +0000
  const cat = cleanText(o.category, 60); if (!Number.isFinite(ms) || cat === '') return null;
  let actor: ActorRef = NO_ACTOR;
  if (typeof o.authorAccountId === 'string') { try { actor = derive(o.authorAccountId); } catch { actor = NO_ACTOR; } }
  const ot = cleanText(o.objectItem?.typeName, 40);
  return { recordId: String(o.id), createdUtc: new Date(ms).toISOString(), category: cat, eventSource: cleanText(o.eventSource, 60) || null, summary: cleanText(o.summary, 80), objectType: ot || null, actor };
}
const retryAfter = (r: HttpResponseLike): number => { const n = Number(r.headers.get('Retry-After')); return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 3600) : 60; };

export interface CollectOutcome { readonly attribution: ChangeAttribution; readonly newlyStored: number; readonly retryAfterSeconds: number | null; readonly callsMade: number }
export async function collectAuditRecords(kv: KvStore, port: AuditReadPort, c: AuditSourceContext): Promise<CollectOutcome> {
  const out = (a: ChangeAttribution, n = 0, ra: number | null = null, calls = 0): CollectOutcome => ({ attribution: a, newlyStored: n, retryAfterSeconds: ra, callsMade: calls });
  if (c.env[AUDIT_RECORD_FLAG] !== 'true') return out(emptyAttribution('DISABLED', 'FLAG_OFF'));
  if (c.grantedScopes !== null && !c.grantedScopes.includes(CLASSIC_AUDIT_SCOPE) && !AUDIT_RECORD_SCOPES.every((s) => c.grantedScopes!.includes(s))) return out(emptyAttribution('NOT_PERMITTED', 'SCOPE_NOT_GRANTED'));
  const wm = await kv.get(watermarkKey()) as Watermark | undefined;
  const validWm = wm && wm.schema === 1 && Number.isSafeInteger(wm.coveredToMs) && wm.coveredToMs <= c.nowMs ? wm : null;
  const ttl = Math.min(Math.max(1, Math.floor(c.retentionTtlDays)), AUDIT_TTL_MAX_DAYS);
  const fromMs = validWm ? Math.max(validWm.coveredToMs - OVERLAP_MS, c.nowMs - ttl * DAY_MS) : c.nowMs - INITIAL_WINDOW_DAYS * DAY_MS;
  const found = new Map<string, AttributionEntry>(); let at = 0, pages = 0, bad = 0, state: 'COMPLETE' | 'PARTIAL' = 'COMPLETE', reason: string | null = null, ra: number | null = null;
  for (;;) {
    if (pages >= MAX_PAGES) { state = 'PARTIAL'; reason = 'PAGE_LIMIT'; break; }
    if (c.outOfTime?.()) { state = 'PARTIAL'; reason = 'TIME_BUDGET'; break; }
    let r: HttpResponseLike;
    try { r = await port.get(`/rest/api/3/auditing/record?offset=${at}&limit=${PAGE_SIZE}&from=${encodeURIComponent(new Date(fromMs).toISOString())}&to=${encodeURIComponent(new Date(c.nowMs).toISOString())}`); } catch { return out(await view(kv, c, 'UNKNOWN', 'READ_FAILED'), 0, null, pages); }
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) { if (pages === 0) return out(await view(kv, c, 'NOT_PERMITTED', 'HTTP_' + r.status), 0, null, 1); state = 'PARTIAL'; reason = 'HTTP_' + r.status; break; }
      if (r.status === 429) { state = 'PARTIAL'; reason = 'RATE_LIMITED'; ra = retryAfter(r); break; }
      if (pages === 0) return out(await view(kv, c, 'UNKNOWN', 'HTTP_' + r.status), 0, null, 1);
      state = 'PARTIAL'; reason = 'HTTP_' + r.status; break;
    }
    let b: unknown; try { b = await r.json(); } catch { b = undefined; }
    const recs = b && typeof b === 'object' && Array.isArray((b as { records?: unknown }).records) ? (b as { records: unknown[] }).records : null;
    if (recs === null) { if (pages === 0) return out(await view(kv, c, 'UNKNOWN', 'RESPONSE_SHAPE_UNEXPECTED'), 0, null, 1); state = 'PARTIAL'; reason = 'RESPONSE_SHAPE_UNEXPECTED'; break; }
    if (recs.length > PAGE_SIZE * 2) { if (pages === 0) return out(await view(kv, c, 'UNKNOWN', 'OVERSIZED_PAGE'), 0, null, 1); state = 'PARTIAL'; reason = 'OVERSIZED_PAGE'; break; }
    pages++;
    for (const x of recs) { const e = toEntry(x, c.deriveActor); if (e === null) bad++; else found.set(e.recordId, e); }
    at += recs.length;
    const total = Number.isSafeInteger((b as { total?: unknown }).total) ? (b as { total: number }).total : null;
    if (recs.length === 0 || recs.length < PAGE_SIZE && total === null || total !== null && at >= total) break;
    if (recs.length < PAGE_SIZE && total === null) break;
  }
  if (bad > 0 && state === 'COMPLETE') { state = 'PARTIAL'; reason = 'UNREADABLE_RECORDS'; }
  const stored = await merge(kv, [...found.values()], ttl);
  if (state === 'COMPLETE') await kv.set(watermarkKey(), { schema: 1, coveredToMs: c.nowMs, coveredFromMs: validWm?.coveredFromMs ?? fromMs } satisfies Watermark, { ttl: { unit: 'DAYS', value: ttl } });
  return out(await view(kv, c, state === 'COMPLETE' ? 'COMPLETE_WINDOW' : 'PARTIAL', reason), stored, ra, pages);
}

async function merge(kv: KvStore, entries: readonly AttributionEntry[], ttl: number): Promise<number> {
  const byDay = new Map<string, AttributionEntry[]>(); for (const e of entries) { const d = e.createdUtc.slice(0, 10); byDay.set(d, [...(byDay.get(d) ?? []), e]); }
  let added = 0;
  for (const [d, es] of byDay) {
    const cur = ((await kv.get(dayKey(d))) as { entries?: AttributionEntry[] } | undefined)?.entries ?? [];
    const ids = new Set(cur.map((e) => e.recordId)); const next = [...cur];
    for (const e of es) if (!ids.has(e.recordId)) { next.push(e); added++; }
    next.sort((a, b) => (a.recordId < b.recordId ? -1 : 1));
    if (next.length > MAX_ENTRIES_STORED) next.splice(0, next.length - MAX_ENTRIES_STORED);
    await kv.set(dayKey(d), { entries: next }, { ttl: { unit: 'DAYS', value: ttl } });
  }
  return added;
}
/** Read the stored shards inside the covered window and build the DTO. A window older than the retention TTL is simply absent (expired shards are not claimed). */
export async function readAttribution(kv: KvStore, nowMs: number): Promise<ChangeAttribution> {
  const wm = await kv.get(watermarkKey()) as Watermark | undefined;
  if (!wm || wm.schema !== 1) return emptyAttribution('UNKNOWN', 'NO_COLLECTION_YET');
  return build(kv, wm.coveredFromMs, wm.coveredToMs, 'COMPLETE_WINDOW', null);
}
async function build(kv: KvStore, fromMs: number, toMs: number, state: 'COMPLETE_WINDOW' | 'PARTIAL' | 'NOT_PERMITTED' | 'UNKNOWN', reason: string | null): Promise<ChangeAttribution> {
  const entries: AttributionEntry[] = [];
  for (let t = Date.UTC(new Date(fromMs).getUTCFullYear(), new Date(fromMs).getUTCMonth(), new Date(fromMs).getUTCDate()); t <= toMs; t += DAY_MS) {
    const s = (await kv.get(dayKey(new Date(t).toISOString().slice(0, 10)))) as { entries?: AttributionEntry[] } | undefined;
    for (const e of s?.entries ?? []) { const ms = Date.parse(e.createdUtc); if (ms >= fromMs && ms <= toMs) entries.push(e); }
  }
  return buildChangeAttribution({ state, reason, window: { fromUtc: new Date(fromMs).toISOString(), toUtc: new Date(toMs).toISOString() }, entries });
}
async function view(kv: KvStore, c: AuditSourceContext, state: 'COMPLETE_WINDOW' | 'PARTIAL' | 'NOT_PERMITTED' | 'UNKNOWN', reason: string | null): Promise<ChangeAttribution> {
  const wm = await kv.get(watermarkKey()) as Watermark | undefined;
  if (state === 'NOT_PERMITTED' || state === 'UNKNOWN' || !wm || wm.schema !== 1) return emptyAttribution(state === 'COMPLETE_WINDOW' ? 'UNKNOWN' : state === 'PARTIAL' ? 'UNKNOWN' : state, reason);
  return build(kv, wm.coveredFromMs, wm.coveredToMs, state, reason);   // PARTIAL: the last fully read span only
}
