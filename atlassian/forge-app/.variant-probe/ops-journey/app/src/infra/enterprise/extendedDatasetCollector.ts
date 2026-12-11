/**
 * Collector for the extended datasets (R77). Takes an injected READ-ONLY port (`get(path)`), imports nothing from Forge and is NOT wired into any resolver, scheduler or consumer: it
 * runs only in tests until the owner approves the scope package and the flag. Bounded: page count, stored items, fan-out and oversized pages are capped and reported as PARTIAL with a reason.
 * 401/403 is NOT_PERMITTED (never an empty list); 429 pauses with Retry-After; a malformed body is UNKNOWN; nothing personal is kept (see the normalisers).
 */
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import { EXTENDED_DATASET_PLAN, auditBucket, normaliseApplicationRole, normaliseGroupMemberTotal, scopeDecision, NORMALISERS, type CoverageState, type ExtendedDatasetId, type ExtendedDatasetPlan, type ExtendedEntry, type ExtendedResult, extendedDatasetsEnabled, planOf } from '../../domain/enterprise/inventory/extendedDatasets';

export interface ExtendedReadPort { get(path: string): Promise<HttpResponseLike> }
export interface ExtendedCollectOptions { readonly env: Readonly<Record<string, string | undefined>>; readonly grantedScopes: readonly string[] | null; readonly subjects?: readonly string[]; readonly outOfTime?: () => boolean }
export const MAX_FANOUT = 200;
export const OVERSIZE_FACTOR = 2;   // a page with more than 2x the requested size is refused as malformed

const result = (id: ExtendedDatasetId, state: CoverageState, reason: string | null, extra: Partial<ExtendedResult> = {}): ExtendedResult =>
  ({ id, state, reason, readCount: 0, unreadable: 0, pagesRead: 0, retryAfterSeconds: null, items: [], missingScopes: [], ...extra });
const retryAfter = (r: HttpResponseLike): number => { const n = Number(r.headers.get('Retry-After')); return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 3600) : 60; };
async function body(r: HttpResponseLike): Promise<unknown | undefined> {
  try { return await r.json(); } catch {
    // AUDIT-ALLOW: an unreadable response body is undefined, which every caller maps to a RESPONSE_SHAPE_UNEXPECTED, unreadable or counted-bad result and never to data
    return undefined;
  }
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export async function collectExtended(id: ExtendedDatasetId, port: ExtendedReadPort, o: ExtendedCollectOptions): Promise<ExtendedResult> {
  if (!extendedDatasetsEnabled(o.env)) return result(id, 'DISABLED', 'FLAG_OFF');   // no call at all
  const plan = planOf(id);
  const sd = scopeDecision(plan, o.grantedScopes);
  if (sd.status === 'MISSING') return result(id, 'NOT_PERMITTED', 'SCOPE_NOT_GRANTED', { missingScopes: sd.missing });   // no call at all
  const outOfTime = o.outOfTime ?? (() => false);
  try {
    if (plan.id === 'licence') return await single(plan, port, (b) => (Array.isArray(b) ? b : null), normaliseApplicationRole);
    if (plan.fanOut) return await fan(plan, port, o.subjects ?? [], outOfTime);
    if (plan.id === 'auditLogSummary') return await audit(plan, port, outOfTime);
    return await paged(plan, port, outOfTime);
  } catch { return result(id, 'UNKNOWN', 'READ_FAILED'); }   // a thrown port error never becomes data
}

type Fail = { stop: ExtendedResult };
function httpFail(plan: ExtendedDatasetPlan, r: HttpResponseLike, partial: Partial<ExtendedResult>): Fail | null {
  if (r.ok) return null;
  if (r.status === 401 || r.status === 403) return { stop: result(plan.id, partial.readCount ? 'PARTIAL' : 'NOT_PERMITTED', 'HTTP_' + r.status, partial) };
  if (r.status === 429) return { stop: result(plan.id, 'PARTIAL', 'RATE_LIMITED', { ...partial, retryAfterSeconds: retryAfter(r) }) };
  return { stop: result(plan.id, partial.readCount ? 'PARTIAL' : 'UNKNOWN', 'HTTP_' + r.status, partial) };
}

async function single(plan: ExtendedDatasetPlan, port: ExtendedReadPort, pick: (b: unknown) => unknown[] | null, norm: (r: unknown) => ExtendedEntry | null): Promise<ExtendedResult> {
  const r = await port.get(plan.endpoint); const f = httpFail(plan, r, {}); if (f) return f.stop;
  const vs = pick(await body(r)); if (vs === null) return result(plan.id, 'UNKNOWN', 'RESPONSE_SHAPE_UNEXPECTED', { pagesRead: 1 });
  if (vs.length > plan.maxStored) return result(plan.id, 'UNKNOWN', 'OVERSIZED_RESPONSE', { pagesRead: 1 });
  const items: ExtendedEntry[] = []; let bad = 0; for (const v of vs) { const n = norm(v); if (n) items.push(n); else bad++; }
  return result(plan.id, bad === 0 ? 'COMPLETE' : 'PARTIAL', bad === 0 ? null : 'UNREADABLE_ENTRIES', { items, readCount: items.length, unreadable: bad, pagesRead: 1 });
}

async function paged(plan: ExtendedDatasetPlan, port: ExtendedReadPort, outOfTime: () => boolean, subject?: string, into?: ExtendedEntry[]): Promise<ExtendedResult> {
  const norm = (NORMALISERS as Record<string, (r: unknown) => ExtendedEntry | null>)[plan.id];
  const items: ExtendedEntry[] = into ?? []; let bad = 0, at = 0, pages = 0;
  const base = plan.endpoint.replace('{x}', encodeURIComponent(subject ?? ''));
  for (;;) {
    if (pages >= plan.maxPages) return result(plan.id, 'PARTIAL', 'PAGE_LIMIT', { items, readCount: items.length, unreadable: bad, pagesRead: pages });
    if (outOfTime()) return result(plan.id, 'PARTIAL', 'TIME_BUDGET', { items, readCount: items.length, unreadable: bad, pagesRead: pages });
    const r = await port.get(`${base}${base.includes('?') ? '&' : '?'}startAt=${at}&maxResults=${plan.pageSize}`);
    const f = httpFail(plan, r, { items, readCount: items.length, unreadable: bad, pagesRead: pages }); if (f) return f.stop;
    const b = await body(r); const vs = isObj(b) && Array.isArray(b.values) ? b.values : null;
    if (vs === null) return result(plan.id, items.length ? 'PARTIAL' : 'UNKNOWN', 'RESPONSE_SHAPE_UNEXPECTED', { items, readCount: items.length, unreadable: bad, pagesRead: pages });
    if (vs.length > plan.pageSize * OVERSIZE_FACTOR) return result(plan.id, items.length ? 'PARTIAL' : 'UNKNOWN', 'OVERSIZED_PAGE', { items, readCount: items.length, unreadable: bad, pagesRead: pages });
    pages++;
    for (const v of vs) { const n = norm(v); if (n === null) bad++; else if (items.length < plan.maxStored) items.push(n); else return result(plan.id, 'PARTIAL', 'STORAGE_CAP', { items, readCount: items.length, unreadable: bad, pagesRead: pages }); }
    if ((b as Record<string, unknown>).isLast === true) return result(plan.id, bad === 0 ? 'COMPLETE' : 'PARTIAL', bad === 0 ? null : 'UNREADABLE_ENTRIES', { items, readCount: items.length, unreadable: bad, pagesRead: pages });
    if (vs.length === 0) return result(plan.id, 'PARTIAL', 'EMPTY_PAGE_BEFORE_LAST', { items, readCount: items.length, unreadable: bad, pagesRead: pages });
    at += vs.length;
  }
}

async function fan(plan: ExtendedDatasetPlan, port: ExtendedReadPort, subjects: readonly string[], outOfTime: () => boolean): Promise<ExtendedResult> {
  const subs = [...new Set(subjects)].slice(0, MAX_FANOUT); const capped = new Set(subjects).size > MAX_FANOUT;
  if (subjects.length === 0) return result(plan.id, 'UNKNOWN', 'NO_SUBJECTS');
  const items: ExtendedEntry[] = []; let bad = 0, pages = 0;
  for (const s of subs) {
    if (outOfTime()) return result(plan.id, 'PARTIAL', 'TIME_BUDGET', { items, readCount: items.length, unreadable: bad, pagesRead: pages });
    if (plan.id === 'groupMemberCounts') {
      const r = await port.get(`/rest/api/3/group/member?groupId=${encodeURIComponent(s)}&startAt=0&maxResults=1`);
      const f = httpFail(plan, r, { items, readCount: items.length, unreadable: bad, pagesRead: pages }); if (f) return f.stop;
      pages++; const n = normaliseGroupMemberTotal(s, await body(r)); if (n) items.push(n); else bad++;
    } else {
      const sub = await paged(plan, port, outOfTime, s, items);   // appends to items
      pages += sub.pagesRead; bad += sub.unreadable;
      if (sub.state === 'NOT_PERMITTED' || sub.state === 'UNKNOWN' && sub.reason !== 'RESPONSE_SHAPE_UNEXPECTED') return result(plan.id, items.length ? 'PARTIAL' : sub.state, sub.reason, { items, readCount: items.length, unreadable: bad, pagesRead: pages, retryAfterSeconds: sub.retryAfterSeconds });
      if (sub.state === 'PARTIAL' && sub.reason === 'RATE_LIMITED') return result(plan.id, 'PARTIAL', 'RATE_LIMITED', { items, readCount: items.length, unreadable: bad, pagesRead: pages, retryAfterSeconds: sub.retryAfterSeconds });
      if (sub.state !== 'COMPLETE') bad++;   // a subject read only partly: the dataset cannot be COMPLETE
    }
  }
  return result(plan.id, !capped && bad === 0 ? 'COMPLETE' : 'PARTIAL', capped ? 'FANOUT_CAP' : bad > 0 ? 'UNREADABLE_ENTRIES' : null, { items, readCount: items.length, unreadable: bad, pagesRead: pages });
}

/** Audit records aggregate to `day|category` counts while paging by offset; records themselves are never kept. */
async function audit(plan: ExtendedDatasetPlan, port: ExtendedReadPort, outOfTime: () => boolean): Promise<ExtendedResult> {
  const counts = new Map<string, number>(); let at = 0, pages = 0, bad = 0, total: number | null = null;
  const out = (state: CoverageState, reason: string | null, extra: Partial<ExtendedResult> = {}) => result(plan.id, state, reason, { items: [...counts].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, n]) => ({ i: k, n: '', a: n })), readCount: [...counts.values()].reduce((s, n) => s + n, 0), unreadable: bad, pagesRead: pages, ...extra });
  for (;;) {
    if (pages >= plan.maxPages) return out('PARTIAL', 'PAGE_LIMIT');
    if (outOfTime()) return out('PARTIAL', 'TIME_BUDGET');
    const r = await port.get(`${plan.endpoint}?offset=${at}&limit=${plan.pageSize}`);
    const f = httpFail(plan, r, { readCount: pages, pagesRead: pages }); if (f) return counts.size && f.stop.state === 'NOT_PERMITTED' ? out('PARTIAL', f.stop.reason) : f.stop.readCount === pages && pages > 0 && f.stop.state !== 'NOT_PERMITTED' ? out(f.stop.state, f.stop.reason, { retryAfterSeconds: f.stop.retryAfterSeconds }) : f.stop;
    const b = await body(r); const recs = isObj(b) && Array.isArray(b.records) ? b.records : null;
    if (recs === null) return pages === 0 ? result(plan.id, 'UNKNOWN', 'RESPONSE_SHAPE_UNEXPECTED') : out('PARTIAL', 'RESPONSE_SHAPE_UNEXPECTED');
    if (recs.length > plan.pageSize * OVERSIZE_FACTOR) return pages === 0 ? result(plan.id, 'UNKNOWN', 'OVERSIZED_PAGE') : out('PARTIAL', 'OVERSIZED_PAGE');
    pages++; total = Number.isSafeInteger((b as { total?: unknown }).total) ? (b as { total: number }).total : total;
    for (const x of recs) { const k = auditBucket(x); if (k === null) bad++; else if (counts.has(k) || counts.size < plan.maxStored) counts.set(k, (counts.get(k) ?? 0) + 1); else return out('PARTIAL', 'STORAGE_CAP'); }
    at += recs.length;
    if (recs.length === 0 || (total !== null && at >= total)) return out(bad === 0 ? 'COMPLETE' : 'PARTIAL', bad === 0 ? null : 'UNREADABLE_ENTRIES');
  }
}
export const PLAN_IDS = EXTENDED_DATASET_PLAN.map((p) => p.id);
