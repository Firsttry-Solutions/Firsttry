/**
 * LIVE affected-project reader for a permission scheme (R77), shared by access removal, permission-grant restoration and deployment. ONE implementation of the complete-or-unknown pager: project search (50 per page, each page must echo the
 * requested startAt, never exceed the page size, never be empty before the last page, never repeat a project, agree with total/isLast), then each project's assigned scheme. The adapter supplies `getJson` (its own allow-listed GET,
 * classification and JSON parsing); any failed, contradictory, unreadable or oversized answer is an ERROR outcome, NEVER an empty list. MAX_SCHEME_PROJECT_PROBES is an interim fail-closed bound, not a product ceiling.
 */
import type { PortOutcome } from './writePort';

/** Live, complete answer to "which projects use this permission scheme right now" (sorted project keys). */
export interface SchemeProjectsPort { projectsUsing(schemeId: string): Promise<PortOutcome<readonly string[]>> }
export const MAX_SCHEME_PROJECT_PROBES = 300;
const SCHEME = /^[0-9]{1,10}$/; const KEY = /^[A-Z][A-Z0-9_]{1,9}$/; const PAGE = 50;
const INCOMPLETE: PortOutcome<never> = { status: 'ERROR', transient: false, detail: 'READ_INCOMPLETE' };
/** The adapter's GET: a failure outcome, or the parsed body. A path outside its allowlist must THROW (programming error) rather than answer. */
export type GetJson = (path: string) => Promise<PortOutcome<unknown>>;

export function createSchemeProjectsReader(getJson: GetJson): SchemeProjectsPort {
  return {
    async projectsUsing(schemeId) {
      if (!SCHEME.test(schemeId)) return { status: 'ERROR', transient: false, detail: 'SCHEME_ID_INVALID' };
      const keys: string[] = []; const seen = new Set<string>();
      for (let start = 0, pages = 0; ; pages++) {
        if (pages > MAX_SCHEME_PROJECT_PROBES + 1) return INCOMPLETE;
        const r = await getJson(`/rest/api/3/project/search?startAt=${start}&maxResults=${PAGE}`); if (r.status !== 'OK') return r;
        const b = r.value as { values?: { key?: unknown }[]; isLast?: unknown; startAt?: unknown; total?: unknown } | null;
        if (!b || !Array.isArray(b.values) || typeof b.isLast !== 'boolean' || !b.values.every((v) => v && typeof v.key === 'string' && KEY.test(v.key))) return INCOMPLETE;
        if (b.startAt !== start || b.values.length > PAGE || (b.values.length === 0 && !b.isLast)) return INCOMPLETE;
        for (const v of b.values) { const k = String(v.key); if (seen.has(k)) return INCOMPLETE; seen.add(k); keys.push(k); }
        if (keys.length > MAX_SCHEME_PROJECT_PROBES) return { status: 'ERROR', transient: false, detail: 'TOO_MANY_PROJECTS_TO_PROBE' };
        start += b.values.length;
        if (b.total !== undefined && (typeof b.total !== 'number' || !Number.isInteger(b.total) || b.total < start || (b.isLast && b.total !== start) || (!b.isLast && b.total === start))) return INCOMPLETE;
        if (b.isLast) break;
      }
      const using: string[] = [];
      for (const k of keys) {
        const r = await getJson(`/rest/api/3/project/${k}/permissionscheme`); if (r.status !== 'OK') return r;
        const b = r.value as { id?: unknown } | null; if (!b || (typeof b.id !== 'number' && typeof b.id !== 'string')) return INCOMPLETE;
        if (String(b.id) === schemeId) using.push(k);
      }
      return { status: 'OK', value: using.sort() };
    },
  };
}
