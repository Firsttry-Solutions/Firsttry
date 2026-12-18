/**
 * Completeness check of ONE page of a platform read (R77 operational execution). VARIANT code (not in `src/`). A list read may be used as "this is everything" (for example "the field has no contexts") only when the
 * response SAYS it is complete and says so consistently. Anything else is UNKNOWN: a malformed body, a missing or contradictory pagination block, a page that is not the last, a page that does not start where it was asked
 * to start, a `total` that contradicts the values returned, an `isLast` that contradicts `total`. An empty `values` array is NOT evidence of "none" unless the pagination block confirms an empty, complete result.
 * The platform's paginated beans carry startAt, maxResults, total and isLast; documented for the read operations used by the adapters (see docs/enterprise/OPEXEC_R77.md section 2).
 */
export type PageReason = 'NOT_AN_OBJECT' | 'VALUES_MISSING' | 'PAGINATION_MISSING' | 'PAGINATION_INCONSISTENT' | 'NOT_LAST_PAGE' | 'WRONG_START';
export type PageVerdict = { readonly ok: true; readonly values: readonly unknown[] } | { readonly ok: false; readonly reason: PageReason };
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** `requestedStart` is the startAt that was sent (0 for every single-page read here). */
export function completePage(body: unknown, requestedStart = 0): PageVerdict {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, reason: 'NOT_AN_OBJECT' };
  const b = body as { values?: unknown; isLast?: unknown; total?: unknown; startAt?: unknown; maxResults?: unknown };
  if (!Array.isArray(b.values)) return { ok: false, reason: 'VALUES_MISSING' };
  const n = b.values.length;
  const hasLast = b.isLast !== undefined, hasTotal = b.total !== undefined;
  if (!hasLast && !hasTotal) return { ok: false, reason: 'PAGINATION_MISSING' };
  if (hasLast && typeof b.isLast !== 'boolean') return { ok: false, reason: 'PAGINATION_INCONSISTENT' };
  if (hasTotal && !isInt(b.total)) return { ok: false, reason: 'PAGINATION_INCONSISTENT' };
  if (b.startAt !== undefined) { if (!isInt(b.startAt)) return { ok: false, reason: 'PAGINATION_INCONSISTENT' }; if (b.startAt !== requestedStart) return { ok: false, reason: 'WRONG_START' }; }
  if (b.maxResults !== undefined && (!isInt(b.maxResults) || b.maxResults < n)) return { ok: false, reason: 'PAGINATION_INCONSISTENT' };   // more values than the page size the platform claims
  if (hasTotal && n > (b.total as number) - requestedStart) return { ok: false, reason: 'PAGINATION_INCONSISTENT' };   // a total lower than what was returned
  if (b.isLast === false) return { ok: false, reason: 'NOT_LAST_PAGE' };
  if (hasTotal && (b.total as number) !== requestedStart + n) return { ok: false, reason: b.isLast === true ? 'PAGINATION_INCONSISTENT' : 'NOT_LAST_PAGE' };   // a total higher than what was returned: the answer is partial, or isLast lies
  return { ok: true, values: b.values };
}
