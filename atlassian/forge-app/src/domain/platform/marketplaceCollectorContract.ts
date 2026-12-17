/**
 * XP23 collector contract (pure, no I/O): how a vendor-side collector (NOT the Forge app: Marketplace REST v3 reporting is not callable by Forge/OAuth apps) must page through
 * results and map failures. The fetcher is injected so tests use fakes; nothing here holds a credential or calls a network. A failure is NEVER converted into a zero or an empty total:
 * it yields an explicit error kind and the caller records UNKNOWN.
 */
export type CollectorErrorKind = 'AUTH' | 'FORBIDDEN' | 'RATE_LIMIT' | 'SCHEMA' | 'NETWORK' | 'PAGINATION_LIMIT' | 'DUPLICATE_PAGE';
export type CollectorResult<T> = { readonly ok: true; readonly items: readonly T[]; readonly pages: number } | { readonly ok: false; readonly kind: CollectorErrorKind; readonly retryAfterMs?: number; readonly pagesRead: number };

export interface PageResponse<T> { readonly status: number; readonly items?: readonly T[]; readonly retryAfterSeconds?: number; readonly hasMore?: boolean }
export type FetchPage<T> = (offset: number, limit: number) => Promise<PageResponse<T>>;

export const MAX_LIMIT = 50;

export function classifyStatus(status: number): CollectorErrorKind | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401) return 'AUTH';
  if (status === 403 || status === 410) return 'FORBIDDEN';
  if (status === 429) return 'RATE_LIMIT';
  if (status >= 500 || status === 0) return 'NETWORK';
  return 'SCHEMA';
}

/** Offset/limit pagination (Marketplace licences style): limit clamped to 1..50, hard page cap, stops on an empty page, refuses a repeated page, never returns partial data as complete. */
export async function collectOffsetPages<T>(fetchPage: FetchPage<T>, opts: { readonly limit?: number; readonly maxPages: number; readonly keyOf?: (t: T) => string }): Promise<CollectorResult<T>> {
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(opts.limit ?? MAX_LIMIT)));
  const out: T[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (let page = 0; page < opts.maxPages; page++) {
    let r: PageResponse<T>;
    try { r = await fetchPage(offset, limit); } catch { return { ok: false, kind: 'NETWORK', pagesRead: page }; }
    const kind = classifyStatus(r.status);
    if (kind) return { ok: false, kind, pagesRead: page, ...(kind === 'RATE_LIMIT' && typeof r.retryAfterSeconds === 'number' && r.retryAfterSeconds >= 0 ? { retryAfterMs: Math.round(r.retryAfterSeconds * 1000) } : {}) };
    if (!Array.isArray(r.items)) return { ok: false, kind: 'SCHEMA', pagesRead: page };
    if (r.items.length > limit) return { ok: false, kind: 'SCHEMA', pagesRead: page };
    if (opts.keyOf) {
      for (const it of r.items) {
        const k = opts.keyOf(it);
        if (seen.has(k)) return { ok: false, kind: 'DUPLICATE_PAGE', pagesRead: page };
        seen.add(k);
      }
    }
    out.push(...r.items);
    if (r.items.length === 0 || r.hasMore === false || r.items.length < limit) return { ok: true, items: out, pages: page + 1 };
    offset += r.items.length;
  }
  return { ok: false, kind: 'PAGINATION_LIMIT', pagesRead: opts.maxPages };
}
