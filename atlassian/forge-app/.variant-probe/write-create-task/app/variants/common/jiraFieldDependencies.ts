/**
 * Dependency READ for the bulk clean-up path (R77 operational execution): which saved filters reference a custom field. VARIANT code (not in `src/`), transport-injected, GET only.
 * Operation: `GET /rest/api/3/filter/search?expand=jql&startAt=N&maxResults=100` (documented paginated list of filters with their JQL; needs the filter read scopes, UNVERIFIED set until a staging run).
 * HONEST LIMIT: the platform returns only the filters the ACTING person may see. Private filters of other people are not visible, so this scan can reduce risk but can never establish "no filter uses this field":
 * the domain keeps PRIVATE_FILTERS_OF_OTHER_USERS in the NOT-INSPECTED list whatever this returns.
 * Completeness: every page must start where it was asked to start, must not exceed its page size, must carry a consistent total, the total must not change between pages, and the last page must be reached with the cumulative count equal to
 * the total, within MAX_PAGES; anything else is ERROR (UNKNOWN), never "no references". A match is a JQL reference by `cf[N]`, `customfield_N`, or the exact field name in quotes, case-insensitive.
 */
import type { JiraTransport } from '../write-config-restore/jiraConfigRestorePort';
import type { FieldDependencyPort } from '../../src/domain/enterprise/writes/bulkCleanup';
import type { PortOutcome } from '../../src/domain/enterprise/writes/writePort';

export const FILTER_PAGE_SIZE = 100; export const FILTER_MAX_PAGES = 20;
export const filterSearchPath = (startAt: number): string => `/rest/api/3/filter/search?expand=jql&startAt=${startAt}&maxResults=${FILTER_PAGE_SIZE}`;
export const filterSearchAllowed = (path: string): boolean => /^\/rest\/api\/3\/filter\/search\?expand=jql&startAt=[0-9]{1,6}&maxResults=100$/.test(path);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function createJiraFieldDependencyPort(transport: JiraTransport): FieldDependencyPort {
  return {
    async readFilterReferences(fieldId: string, fieldName: string): Promise<PortOutcome<{ readonly referencingFilterIds: readonly string[]; readonly scope: 'FILTERS_VISIBLE_TO_THE_ACTING_USER' }>> {
      const num = /^customfield_([0-9]{1,10})$/.exec(fieldId); if (!num) throw new Error('WRITE_PATH_NOT_ALLOWED');
      const re = new RegExp(`cf\\[${num[1]}\\]|customfield_${num[1]}\\b${fieldName.trim().length > 0 ? `|"${esc(fieldName.trim())}"` : ''}`, 'i');
      const hits: string[] = []; let seen = 0, total: number | null = null;
      try {
        for (let page = 0; page < FILTER_MAX_PAGES; page += 1) {
          const startAt = seen; const path = filterSearchPath(startAt); if (!filterSearchAllowed(path)) throw new Error('WRITE_PATH_NOT_ALLOWED');
          const r = await transport.request('GET', path);
          if (r.status === 401 || r.status === 403) return { status: 'FORBIDDEN' }; if (r.status === 429) return { status: 'RATE_LIMITED', retryAfterSec: null }; if (!r.ok) return { status: 'ERROR', transient: r.status >= 500, detail: 'FILTER_READ_FAILED' };
          let b: { values?: unknown; startAt?: unknown; maxResults?: unknown; total?: unknown; isLast?: unknown } | null; try { b = (await r.json()) as typeof b; } catch { return { status: 'ERROR', transient: false, detail: 'FILTER_PAGE_UNREADABLE' }; }
          if (!b || typeof b !== 'object' || !Array.isArray(b.values) || !isInt(b.total) || typeof b.isLast !== 'boolean' || b.startAt !== startAt || !isInt(b.maxResults) || b.values.length > b.maxResults) return { status: 'ERROR', transient: false, detail: 'FILTER_PAGINATION_INVALID' };
          if (total !== null && b.total !== total) return { status: 'ERROR', transient: false, detail: 'FILTER_TOTAL_CHANGED' };
          total = b.total;
          for (const f of b.values as { id?: unknown; jql?: unknown }[]) { if (!f || (typeof f.id !== 'string' && typeof f.id !== 'number')) return { status: 'ERROR', transient: false, detail: 'FILTER_ENTRY_INVALID' }; if (typeof f.jql === 'string' && re.test(f.jql)) hits.push(String(f.id)); }
          seen += b.values.length;
          if (b.isLast) { if (seen !== total) return { status: 'ERROR', transient: false, detail: 'FILTER_TOTAL_MISMATCH' }; return { status: 'OK', value: { referencingFilterIds: [...new Set(hits)].sort(), scope: 'FILTERS_VISIBLE_TO_THE_ACTING_USER' } }; }
          if (b.values.length === 0) return { status: 'ERROR', transient: false, detail: 'FILTER_PAGINATION_STALLED' };   // not the last page yet nothing returned: cannot make progress
        }
        return { status: 'ERROR', transient: false, detail: 'FILTER_SCAN_BOUND_EXCEEDED' };
      } catch (e) { if (e instanceof Error && e.message === 'WRITE_PATH_NOT_ALLOWED') throw e; return { status: 'ERROR', transient: true, detail: 'FILTER_READ_THREW' }; }
    },
  };
}
