/**
 * R77 bounded, fail-soft paging over the read-only transport port. Shared by every adapter so hostile responses are handled identically:
 * malformed pages, oversized pages, throttling, denied access, endless continuation tokens and record floods never throw out of the adapter and never
 * produce a COMPLETE coverage claim. Diagnostics carry fixed codes only; response bodies are never echoed.
 */
import { DEFAULT_LIMITS, worstCoverage, type CollectionDiagnostic, type CollectionLimits, type Coverage, type ReadTransport, type TransportRequest } from './contracts';

export interface PagedOutcome { readonly records: unknown[]; readonly coverage: Coverage; readonly diagnostics: CollectionDiagnostic[] }

/** `extract` returns the page's records, or null when the page does not have the expected shape. `nextOf` reads a continuation marker from the body when the transport did not supply one. */
export async function collectPages(transport: ReadTransport, first: Omit<TransportRequest, 'continuation'>, extract: (body: unknown) => unknown[] | null, limits: CollectionLimits = DEFAULT_LIMITS, nextOf?: (body: unknown) => string | null): Promise<PagedOutcome> {
  const records: unknown[] = []; const diagnostics: CollectionDiagnostic[] = []; const seen = new Set<string>();
  let continuation: string | null = null; let pages = 0; let state: Coverage = 'COMPLETE';
  const stop = (code: string, cov: Coverage) => { diagnostics.push({ dataset: first.dataset, code, detail: null }); state = worstCoverage([state, records.length > 0 || cov === 'PARTIAL' ? 'PARTIAL' : cov]); };
  for (;;) {
    if (pages >= limits.maxPagesPerDataset) { stop('PAGE_LIMIT_REACHED', 'PARTIAL'); break; }
    let res;
    try { res = await transport.get({ ...first, continuation }); } catch { stop('TRANSPORT_ERROR', 'FAILED'); break; }
    pages++;
    if (!res || typeof res.status !== 'number') { stop('TRANSPORT_MALFORMED', 'FAILED'); break; }
    if (res.status === 429) { diagnostics.push({ dataset: first.dataset, code: 'RATE_LIMITED', detail: typeof res.retryAfterSeconds === 'number' && Number.isFinite(res.retryAfterSeconds) && res.retryAfterSeconds >= 0 ? `retry-after=${Math.min(res.retryAfterSeconds, 86_400)}s` : null }); state = worstCoverage([state, records.length > 0 ? 'PARTIAL' : 'FAILED']); break; }
    if (res.status === 401 || res.status === 403) { stop('ACCESS_DENIED', 'FAILED'); break; }
    if (res.status === 404) { stop('NOT_FOUND', 'FAILED'); break; }
    if (res.status < 200 || res.status >= 300) { stop(res.status >= 500 ? 'UPSTREAM_ERROR' : 'REQUEST_REJECTED', 'FAILED'); break; }
    if (typeof res.retryAfterSeconds === 'number' && Number.isFinite(res.retryAfterSeconds) && res.retryAfterSeconds > 0) diagnostics.push({ dataset: first.dataset, code: 'RETRY_AFTER_ADVISED', detail: `retry-after=${Math.min(res.retryAfterSeconds, 86_400)}s` });
    let size: number;
    try { size = Buffer.byteLength(JSON.stringify(res.body) ?? '', 'utf8'); } catch { stop('MALFORMED_PAGE', 'FAILED'); break; }
    if (size > limits.maxBodyBytes) { stop('PAGE_TOO_LARGE', 'PARTIAL'); break; }
    let page: unknown[] | null;
    try { page = extract(res.body); } catch { page = null; }
    if (!page) { stop('MALFORMED_PAGE', 'FAILED'); break; }
    const room = limits.maxRecordsPerDataset - records.length;
    if (page.length > room) { records.push(...page.slice(0, Math.max(0, room))); stop('RECORD_LIMIT_REACHED', 'PARTIAL'); break; }
    records.push(...page);
    let next: string | null = typeof res.next === 'string' && res.next !== '' ? res.next : null;
    if (next === null && nextOf) { try { next = nextOf(res.body); } catch { stop('MALFORMED_CONTINUATION', 'PARTIAL'); break; } }
    if (next === null) break;
    if (seen.has(next)) { stop('CONTINUATION_LOOP', 'PARTIAL'); break; }
    seen.add(next); continuation = next;
  }
  return { records, coverage: state, diagnostics };
}

/** Reads an own, plain, string-keyed property without touching the prototype chain. */
export const own = (o: unknown, k: string): unknown => (o && typeof o === 'object' && !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, k) ? (o as Record<string, unknown>)[k] : undefined);
export const asArray = (v: unknown): unknown[] | null => (Array.isArray(v) ? v : null);
