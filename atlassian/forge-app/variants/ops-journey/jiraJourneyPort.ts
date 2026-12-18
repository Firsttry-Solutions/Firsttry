/**
 * Jira-backed adapter of the OPS-JOURNEY port (R77). VARIANT: NOT part of `src/`, not built, not imported by any shipped code or resolver; the write scope it needs (`delete:field:jira`, which technically also
 * covers permanent delete: only the allowlist below stands in the way) exists only in `variants/write-trash-field/manifest.write-trash-field.variant.yml`. It runs over an injected `JiraTransport` (the synthetic
 * Jira in tests, `forgeAsUserTransport()` as the invoking administrator in a variant build). Reads reuse the reviewed restore adapter (field state and association lists); this file adds exactly two things:
 *   - `listFields`: paged GET of custom fields (read). Completeness is NEVER assumed: a failed page makes the whole read ERROR (no partial inventory), and a read that hits the page cap reports `truncated: true`;
 *   - `trashField`: the single POST `/rest/api/3/field/{customfield_N}/trash`, behind the installation kill switch (read before EVERY write, unreadable = closed) and at-most-one send per idempotency key.
 * No restore, no delete, no other path exists on the returned object; a path outside the allowlist throws WRITE_PATH_NOT_ALLOWED (a programming error, never a Jira answer).
 */
import { createJiraConfigRestoreAdapter, type JiraResponse, type JiraTransport } from '../write-config-restore/jiraConfigRestorePort';
import type { JourneyPort, ListedField } from '../../src/domain/enterprise/opintel/journey';
import type { PortOutcome } from '../../src/domain/enterprise/writes/writePort';
import { createJiraFieldDependencyPort } from '../common/jiraFieldDependencies';
import { parseRetryAfter } from '../../src/domain/enterprise/collection/retryAfter';

export type { JourneyPort, ListedField };
export interface JourneyAdapterDeps { readonly transport: JiraTransport; readonly nowMs: () => number; readonly allowWrites: () => Promise<boolean>; readonly maxPages?: number }
const PAGE = 50;
export const journeyPathAllowed = (method: 'GET' | 'POST', path: string): boolean => typeof path === 'string' && path.length < 200 && (method === 'POST'
  ? /^\/rest\/api\/3\/field\/customfield_[0-9]{1,10}\/trash$/.test(path) : /^\/rest\/api\/3\/field\/search\?type=custom&maxResults=50&startAt=[0-9]{1,6}$/.test(path));

export function createJourneyPort(deps: JourneyAdapterDeps): JourneyPort {
  const reads = createJiraConfigRestoreAdapter({ transport: deps.transport, nowMs: deps.nowMs, allowWrites: async () => false }).fields;   // the restore adapter is given a CLOSED switch: its restore write can never run from here
  const sent = new Map<string, PortOutcome<null>>(); const maxPages = deps.maxPages ?? 20;
  const classify = (r: JiraResponse): Exclude<PortOutcome<never>, { status: 'OK' }> | null => {
    if (r.ok) return null; if (r.status === 401 || r.status === 403) return { status: 'FORBIDDEN' }; if (r.status === 404) return { status: 'NOT_FOUND' }; if (r.status === 409 || r.status === 400) return { status: 'CONFLICT' };
    if (r.status === 429) { const ra = parseRetryAfter(r.headers.get('Retry-After'), deps.nowMs()); return { status: 'RATE_LIMITED', retryAfterSec: ra.kind === 'SECONDS' ? ra.seconds : null }; }
    return { status: 'ERROR', transient: r.status >= 500 };
  };
  const dependencies = createJiraFieldDependencyPort(deps.transport);   // GET only, its own allowlist; complete scan or UNKNOWN
  return {
    dependencies,
    readField: (id) => reads.readField(id),
    readAssociations: (id) => reads.readAssociations(id),
    async listFields() {
      const out: ListedField[] = [];
      for (let page = 0; page < maxPages; page++) {
        const path = `/rest/api/3/field/search?type=custom&maxResults=${PAGE}&startAt=${page * PAGE}`; if (!journeyPathAllowed('GET', path)) throw new Error('WRITE_PATH_NOT_ALLOWED');
        let r: JiraResponse; try { r = await deps.transport.request('GET', path); } catch { return { status: 'ERROR', transient: true }; }
        const f = classify(r); if (f) return f;
        let b: { values?: unknown; isLast?: unknown; startAt?: unknown } | null; try { b = (await r.json()) as typeof b; } catch { return { status: 'ERROR', transient: true }; }
        if (!b || !Array.isArray(b.values) || typeof b.isLast !== 'boolean' || (b.startAt !== undefined && b.startAt !== page * PAGE)) return { status: 'ERROR', transient: false, detail: 'LIST_PAGINATION_INVALID' };   // completeness is never assumed from a body that does not say so
        if (b.values.length === 0) return { status: 'ERROR', transient: false, detail: 'LIST_PAGINATION_STALLED' };   // not the last page yet nothing returned
        for (const v of b.values as { id?: unknown; name?: unknown; schema?: { custom?: unknown; type?: unknown } }[]) {
          if (v && typeof v.id === 'string' && /^customfield_[0-9]{1,10}$/.test(v.id)) out.push({ fieldId: v.id, name: typeof v.name === 'string' ? v.name : '', fieldType: typeof v.schema?.custom === 'string' ? v.schema.custom : typeof v.schema?.type === 'string' ? v.schema.type : 'unknown' });
        }
        if (b.isLast === true) return { status: 'OK', value: { fields: out, truncated: false } };
      }
      return { status: 'OK', value: { fields: out, truncated: true } };   // the cap was reached while pages remained: the caller must not claim completeness
    },
    async trashField(fieldId, idempotencyKey) {
      if (!/^customfield_[0-9]{1,10}$/.test(fieldId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      const path = `/rest/api/3/field/${fieldId}/trash`; if (!journeyPathAllowed('POST', path)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      const prior = sent.get(idempotencyKey); if (prior && prior.status === 'OK') return prior;
      let allowed: boolean; try { allowed = await deps.allowWrites(); } catch { return { status: 'FORBIDDEN' }; }
      if (!allowed) return { status: 'FORBIDDEN' };
      try { const r = await deps.transport.request('POST', path); const f = classify(r); const o: PortOutcome<null> = f ?? { status: 'OK', value: null }; sent.set(idempotencyKey, o); return o; }
      catch { const o: PortOutcome<null> = { status: 'ERROR', transient: true }; sent.set(idempotencyKey, o); return o; }   // the write MAY have been applied: the engine reads back
    },
  };
}
