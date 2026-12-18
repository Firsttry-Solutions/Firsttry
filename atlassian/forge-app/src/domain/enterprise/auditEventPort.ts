/**
 * AuditEventSource port (R77 CR-13). PURE: no I/O of its own, no @forge import. "Who changed" ingestion must not depend on one Atlassian endpoint (RFC-160 proposes deprecating the Jira
 * Audit Records API in favour of the Workspace Events API), so the collector below talks only to this port. A source adapter (src/infra/enterprise) translates ONE wire shape into
 * NeutralAuditEvent pages; the collector owns everything that must be identical for every source: flag and scope gate, pseudonymisation, bounded paging, watermark with overlap,
 * dedupe by event id, partial/unknown states, TTL storage. Unknown or unreadable shapes are reported (UNKNOWN / PARTIAL), never guessed.
 * Flag ENTERPRISE_AUDIT_RECORD_SOURCE stays default OFF; nothing here is wired to a resolver, scheduler or manifest scope. docs/enterprise/AUDIT_EVENT_PORT_R77.md.
 */
import type { KvStore } from './kvPort';
import { NO_ACTOR, containsDirectIdentifier, type ActorRef } from './actorRef';
import { buildChangeAttribution, emptyAttribution, type AttributionEntry, type ChangeAttribution } from './changeAttribution';
import { AUDIT_TTL_MAX_DAYS } from './auditRetention';
import { auditRecordDayKey, auditRecordWatermarkKey } from './storageKeys';

export const AUDIT_RECORD_FLAG = 'ENTERPRISE_AUDIT_RECORD_SOURCE' as const;
export const PAGE_SIZE = 100, MAX_PAGES = 20, OVERLAP_MS = 10 * 60_000, INITIAL_WINDOW_DAYS = 30, MAX_ENTRIES_STORED = 5000, DAY_MS = 86_400_000;
export const MAX_EVENT_ID_LENGTH = 100;

/** One change event in the source-neutral form. `authorId` is the platform account id, TRANSIENT: the collector pseudonymises it and never stores it. */
export interface NeutralAuditEvent { readonly eventId: string; readonly createdUtc: string; readonly category: string; readonly eventSource: string | null; readonly summary: string; readonly objectType: string | null; readonly authorId: string | null }
export interface AuditPageRequest { readonly cursor: string | null; readonly fromMs: number; readonly toMs: number; readonly limit: number }
export type AuditPageResult =
  | { readonly kind: 'PAGE'; readonly events: readonly NeutralAuditEvent[]; readonly unreadable: number; readonly nextCursor: string | null }
  | { readonly kind: 'DENIED'; readonly status: 401 | 403 }
  | { readonly kind: 'RATE_LIMITED'; readonly retryAfterSeconds: number }
  | { readonly kind: 'FAILED'; readonly reason: string };
export interface AuditEventSource {
  readonly id: 'JIRA_AUDIT_RECORDS' | 'WORKSPACE_EVENTS';
  /** Any one of these scope sets, fully granted, is sufficient. `grantedScopes === null` means "not determinable here": the platform answer (401/403) decides. */
  readonly acceptedScopeSets: ReadonlyArray<readonly string[]>;
  fetchPage(r: AuditPageRequest): Promise<AuditPageResult>;
}
export interface AuditSourceContext { env: Readonly<Record<string, string | undefined>>; grantedScopes: readonly string[] | null; nowMs: number; deriveActor: (sourceActorId: string) => ActorRef; retentionTtlDays: number; outOfTime?: () => boolean }
export interface Watermark { readonly schema: 1; readonly coveredToMs: number; readonly coveredFromMs: number }
export interface CollectOutcome { readonly attribution: ChangeAttribution; readonly newlyStored: number; readonly retryAfterSeconds: number | null; readonly callsMade: number }

/** Printable ASCII only, bounded; identifier-shaped or e-mail-shaped text is replaced, never stored. Shared by every adapter so the minimisation is identical. */
export const cleanText = (v: unknown, max: number): string => { const s = typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').slice(0, max) : ''; return containsDirectIdentifier(s) || /@/.test(s) ? 'REDACTED' : s; };
export const isValidEventId = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= MAX_EVENT_ID_LENGTH && /^[A-Za-z0-9_.:-]+$/.test(s);
export const parseRetryAfter = (h: string | null): number => { const n = Number(h); return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 3600) : 60; };
/** An opaque continuation token is accepted only in a conservative alphabet and length, so a hostile or foreign value never reaches a request path. */
export const isSafeCursor = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_\-=.]{1,512}$/.test(s);

export async function collectAuditEvents(kv: KvStore, source: AuditEventSource, c: AuditSourceContext): Promise<CollectOutcome> {
  const out = (a: ChangeAttribution, n = 0, ra: number | null = null, calls = 0): CollectOutcome => ({ attribution: a, newlyStored: n, retryAfterSeconds: ra, callsMade: calls });
  if (c.env[AUDIT_RECORD_FLAG] !== 'true') return out(emptyAttribution('DISABLED', 'FLAG_OFF'));
  if (c.grantedScopes !== null && !source.acceptedScopeSets.some((set) => set.every((s) => c.grantedScopes!.includes(s)))) return out(emptyAttribution('NOT_PERMITTED', 'SCOPE_NOT_GRANTED'));
  const wm = await kv.get(auditRecordWatermarkKey()) as Watermark | undefined;
  const validWm = wm && wm.schema === 1 && Number.isSafeInteger(wm.coveredToMs) && wm.coveredToMs <= c.nowMs ? wm : null;
  const ttl = Math.min(Math.max(1, Math.floor(c.retentionTtlDays)), AUDIT_TTL_MAX_DAYS);
  const fromMs = validWm ? Math.max(validWm.coveredToMs - OVERLAP_MS, c.nowMs - ttl * DAY_MS) : c.nowMs - INITIAL_WINDOW_DAYS * DAY_MS;
  const found = new Map<string, AttributionEntry>(); const seen = new Set<string>();
  let cursor: string | null = null, pages = 0, bad = 0, state: 'COMPLETE' | 'PARTIAL' = 'COMPLETE', reason: string | null = null, ra: number | null = null;
  for (;;) {
    if (pages >= MAX_PAGES) { state = 'PARTIAL'; reason = 'PAGE_LIMIT'; break; }
    if (c.outOfTime?.()) { state = 'PARTIAL'; reason = 'TIME_BUDGET'; break; }
    let r: AuditPageResult;
    try { r = await source.fetchPage({ cursor, fromMs, toMs: c.nowMs, limit: PAGE_SIZE }); } catch { return out(await view(kv, 'UNKNOWN', 'READ_FAILED'), 0, null, pages); }
    const first = pages === 0;
    if (r.kind === 'DENIED') { if (first) return out(await view(kv, 'NOT_PERMITTED', 'HTTP_' + r.status), 0, null, 1); state = 'PARTIAL'; reason = 'HTTP_' + r.status; break; }
    if (r.kind === 'RATE_LIMITED') { state = 'PARTIAL'; reason = 'RATE_LIMITED'; ra = Math.min(Math.max(1, Math.floor(r.retryAfterSeconds)), 3600); break; }
    if (r.kind === 'FAILED') { if (first) return out(await view(kv, 'UNKNOWN', r.reason), 0, null, 1); state = 'PARTIAL'; reason = r.reason; break; }
    if (!Array.isArray(r.events) || r.events.length > PAGE_SIZE * 2) { if (first) return out(await view(kv, 'UNKNOWN', 'OVERSIZED_PAGE'), 0, null, 1); state = 'PARTIAL'; reason = 'OVERSIZED_PAGE'; break; }
    pages++; bad += r.unreadable;
    for (const ev of r.events) { const e = toEntry(ev, c.deriveActor); if (e === null) bad++; else found.set(e.recordId, e); }
    if (r.nextCursor === null) break;
    if (r.nextCursor === cursor || seen.has(r.nextCursor)) { state = 'PARTIAL'; reason = 'CURSOR_LOOP'; break; }
    seen.add(r.nextCursor); cursor = r.nextCursor;
  }
  if (bad > 0 && state === 'COMPLETE') { state = 'PARTIAL'; reason = 'UNREADABLE_RECORDS'; }
  const stored = await merge(kv, [...found.values()], ttl);
  if (state === 'COMPLETE') await kv.set(auditRecordWatermarkKey(), { schema: 1, coveredToMs: c.nowMs, coveredFromMs: validWm?.coveredFromMs ?? fromMs } satisfies Watermark, { ttl: { unit: 'DAYS', value: ttl } });
  return out(await view(kv, state === 'COMPLETE' ? 'COMPLETE_WINDOW' : 'PARTIAL', reason), stored, ra, pages);
}

/** Final validation of an adapter event (defence in depth: an adapter bug cannot put a raw identifier or an unbounded string into storage). */
function toEntry(ev: NeutralAuditEvent, derive: (sourceActorId: string) => ActorRef): AttributionEntry | null {
  if (!ev || typeof ev !== 'object' || !isValidEventId(ev.eventId)) return null;
  const ms = typeof ev.createdUtc === 'string' ? Date.parse(ev.createdUtc) : NaN; const cat = cleanText(ev.category, 60);
  if (!Number.isFinite(ms) || cat === '') return null;
  let actor: ActorRef = NO_ACTOR;
  if (typeof ev.authorId === 'string') { try { actor = derive(ev.authorId); } catch { actor = NO_ACTOR; } }
  return { recordId: ev.eventId, createdUtc: new Date(ms).toISOString(), category: cat, eventSource: cleanText(ev.eventSource, 60) || null, summary: cleanText(ev.summary, 80), objectType: cleanText(ev.objectType, 40) || null, actor };
}
async function merge(kv: KvStore, entries: readonly AttributionEntry[], ttl: number): Promise<number> {
  const byDay = new Map<string, AttributionEntry[]>(); for (const e of entries) { const d = e.createdUtc.slice(0, 10); byDay.set(d, [...(byDay.get(d) ?? []), e]); }
  let added = 0;
  for (const [d, es] of byDay) {
    const cur = ((await kv.get(auditRecordDayKey(d))) as { entries?: AttributionEntry[] } | undefined)?.entries ?? [];
    const ids = new Set(cur.map((e) => e.recordId)); const next = [...cur];
    for (const e of es) if (!ids.has(e.recordId)) { next.push(e); added++; }
    next.sort((a, b) => (a.recordId < b.recordId ? -1 : 1));
    if (next.length > MAX_ENTRIES_STORED) next.splice(0, next.length - MAX_ENTRIES_STORED);
    await kv.set(auditRecordDayKey(d), { entries: next }, { ttl: { unit: 'DAYS', value: ttl } });
  }
  return added;
}
/** Read the stored shards inside the covered window and build the DTO. A window older than the retention TTL is simply absent (expired shards are not claimed). */
export async function readAttribution(kv: KvStore, _nowMs: number): Promise<ChangeAttribution> {
  const wm = await kv.get(auditRecordWatermarkKey()) as Watermark | undefined;
  if (!wm || wm.schema !== 1) return emptyAttribution('UNKNOWN', 'NO_COLLECTION_YET');
  return build(kv, wm.coveredFromMs, wm.coveredToMs, 'COMPLETE_WINDOW', null);
}
async function build(kv: KvStore, fromMs: number, toMs: number, state: 'COMPLETE_WINDOW' | 'PARTIAL' | 'NOT_PERMITTED' | 'UNKNOWN', reason: string | null): Promise<ChangeAttribution> {
  const entries: AttributionEntry[] = [];
  for (let t = Date.UTC(new Date(fromMs).getUTCFullYear(), new Date(fromMs).getUTCMonth(), new Date(fromMs).getUTCDate()); t <= toMs; t += DAY_MS) {
    const s = (await kv.get(auditRecordDayKey(new Date(t).toISOString().slice(0, 10)))) as { entries?: AttributionEntry[] } | undefined;
    for (const e of s?.entries ?? []) { const ms = Date.parse(e.createdUtc); if (ms >= fromMs && ms <= toMs) entries.push(e); }
  }
  return buildChangeAttribution({ state, reason, window: { fromUtc: new Date(fromMs).toISOString(), toUtc: new Date(toMs).toISOString() }, entries });
}
async function view(kv: KvStore, state: 'COMPLETE_WINDOW' | 'PARTIAL' | 'NOT_PERMITTED' | 'UNKNOWN', reason: string | null): Promise<ChangeAttribution> {
  const wm = await kv.get(auditRecordWatermarkKey()) as Watermark | undefined;
  if (state === 'NOT_PERMITTED' || state === 'UNKNOWN' || !wm || wm.schema !== 1) return emptyAttribution(state === 'COMPLETE_WINDOW' || state === 'PARTIAL' ? 'UNKNOWN' : state, reason);
  return build(kv, wm.coveredFromMs, wm.coveredToMs, state, reason);   // PARTIAL: the last fully read span only
}
