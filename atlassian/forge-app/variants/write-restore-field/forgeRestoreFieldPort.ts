/**
 * Forge adapter of the restore-field WRITE port (R77, VARIANT: NOT part of `src/`, not built, not imported by any resolver; the scope it needs, `write:field:jira`, exists only in
 * `variants/write-restore-field/manifest.write-restore-field.variant.yml`). At activation (owner decision) it moves into `src/infra/enterprise/` together with an explicit, reviewed exemption in the
 * repository's read-only static guards. It runs as the INVOKING, APPROVING administrator (`asUser`), never `asApp`. The only write it can express is
 * `POST /rest/api/3/field/{customfield_N}/restore` (documented: 204, Administer Jira permission); every other path or verb throws before any request is made.
 */
import api from '@forge/api';
import { MAX_ASSOCIATION_IDS, type FieldAssociations, type FieldRestoreWritePort, type FieldState, type PortOutcome } from '../../src/domain/enterprise/writes/writePort';
import { parseRetryAfter } from '../../src/domain/enterprise/collection/retryAfter';
import { completePage } from '../common/pagedRead';

const { assumeTrustedRoute } = require('@forge/api') as { assumeTrustedRoute: (r: string) => unknown };
const FIELD_ID = /^customfield_[0-9]{1,10}$/;
interface Resp { readonly ok: boolean; readonly status: number; readonly headers: { get(n: string): string | null }; json(): Promise<unknown> }
export const RESTORE_PATH = (id: string): string => `/rest/api/3/field/${id}/restore`;
export const READ_TRASHED_PATH = (id: string): string => `/rest/api/3/field/search/trashed?id=${id}&maxResults=1`;
export const READ_ACTIVE_PATH = (id: string): string => `/rest/api/3/field/search?id=${id}&maxResults=1`;
export const ASSOC_PATHS = {
  contexts: (id: string): string => `/rest/api/3/field/${id}/context?maxResults=${MAX_ASSOCIATION_IDS + 1}`,                    // documented: read:field:jira + read:custom-field-contextual-configuration:jira
  projects: (id: string): string => `/rest/api/3/field/${id}/association/project?maxResults=${MAX_ASSOCIATION_IDS + 1}`,       // documented: read:jira-work | read:field:jira + read:field-configuration:jira
  screens: (id: string): string => `/rest/api/3/field/${id}/screens?maxResults=${MAX_ASSOCIATION_IDS + 1}`,                    // documented: read:screen:jira + read:screen-tab:jira (+ project/avatar/category)
};
export const pathAllowed = (method: 'GET' | 'POST', path: string): boolean => typeof path === 'string' && path.length < 200 && (method === 'POST'
  ? /^\/rest\/api\/3\/field\/customfield_[0-9]{1,10}\/restore$/.test(path)
  : /^\/rest\/api\/3\/field\/search(\/trashed)?\?id=customfield_[0-9]{1,10}&maxResults=1$/.test(path) || /^\/rest\/api\/3\/field\/customfield_[0-9]{1,10}\/(context|association\/project|screens)\?maxResults=[0-9]{1,3}$/.test(path));

function classify(res: Resp, nowMs: () => number): Exclude<PortOutcome<never>, { status: 'OK' }> | null {
  if (res.ok) return null;
  if (res.status === 401 || res.status === 403) return { status: 'FORBIDDEN' };
  if (res.status === 404) return { status: 'NOT_FOUND' };
  if (res.status === 409 || res.status === 400) return { status: 'CONFLICT' };
  if (res.status === 429) { const ra = parseRetryAfter(res.headers.get('Retry-After'), nowMs()); return { status: 'RATE_LIMITED', retryAfterSec: ra.kind === 'SECONDS' ? ra.seconds : null }; }
  return { status: 'ERROR', transient: res.status >= 500 };
}
const send = async (method: 'GET' | 'POST', path: string): Promise<Resp> => {
  if (!pathAllowed(method, path)) throw new Error('WRITE_PATH_NOT_ALLOWED');
  return (api as any).asUser().requestJira(assumeTrustedRoute(path), method === 'GET' ? { headers: { Accept: 'application/json' } } : { method: 'POST', headers: { Accept: 'application/json' } });
};
/** null = the (complete) page holds no such field; 'UNKNOWN' = the page cannot be trusted (malformed, partial, contradictory): never read as "absent". */
const firstName = async (res: Resp, id: string): Promise<string | null | 'UNKNOWN'> => {
  let raw: unknown; try { raw = await res.json(); } catch { return 'UNKNOWN'; }
  const pg = completePage(raw); if (!pg.ok) return 'UNKNOWN';
  const v = (pg.values as { id?: unknown; name?: unknown }[]).find((x) => x && x.id === id);
  return v && typeof v.name === 'string' ? v.name : null;
};

export function forgeRestoreFieldWritePort(nowMs: () => number = Date.now): FieldRestoreWritePort {
  return {
    async readField(fieldId: string): Promise<PortOutcome<FieldState>> {
      if (!FIELD_ID.test(fieldId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      try {
        const t = await send('GET', READ_TRASHED_PATH(fieldId)); const tc = classify(t, nowMs); if (tc) return tc;
        const tn = await firstName(t, fieldId); if (tn === 'UNKNOWN') return { status: 'ERROR', transient: false, detail: 'READ_INCOMPLETE' }; if (tn !== null) return { status: 'OK', value: { state: 'TRASHED', name: tn } };
        const a = await send('GET', READ_ACTIVE_PATH(fieldId)); const ac = classify(a, nowMs); if (ac) return ac;
        const an = await firstName(a, fieldId); if (an === 'UNKNOWN') return { status: 'ERROR', transient: false, detail: 'READ_INCOMPLETE' }; return { status: 'OK', value: an !== null ? { state: 'ACTIVE', name: an } : { state: 'ABSENT', name: '' } };
      } catch (e) { if (e instanceof Error && e.message === 'WRITE_PATH_NOT_ALLOWED') throw e; return { status: 'ERROR', transient: true }; }
    },
    /** Each list is read independently; a list that cannot be read (403, malformed, error) is null = UNKNOWN. A 429 aborts the whole read so the workflow pauses instead of recording a false UNKNOWN. */
    async readAssociations(fieldId: string): Promise<PortOutcome<FieldAssociations>> {
      if (!FIELD_ID.test(fieldId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      const one = async (path: string, pick: (v: any) => unknown): Promise<readonly string[] | null | 'LIMIT'> => {
        try {
          const r = await send('GET', path); if (r.status === 429) return 'LIMIT'; if (!r.ok) return null;
          const pg = completePage(await r.json()); if (!pg.ok) return null;   // malformed, partial, misleadingly empty or contradictory pagination: UNKNOWN, never "none"
          const ids = pg.values.map(pick).filter((x): x is string | number => typeof x === 'string' || typeof x === 'number').map(String); return ids.slice(0, MAX_ASSOCIATION_IDS + 1);
        } catch (e) { if (e instanceof Error && e.message === 'WRITE_PATH_NOT_ALLOWED') throw e; return null; }
      };
      const [c, p, s] = [await one(ASSOC_PATHS.contexts(fieldId), (v) => v?.id), await one(ASSOC_PATHS.projects(fieldId), (v) => v?.projectId ?? v?.id), await one(ASSOC_PATHS.screens(fieldId), (v) => v?.id)];
      if (c === 'LIMIT' || p === 'LIMIT' || s === 'LIMIT') return { status: 'RATE_LIMITED', retryAfterSec: null };
      return { status: 'OK', value: { contextIds: c, projectIds: p, screenIds: s } };
    },
    async restoreField(fieldId: string, _idempotencyKey: string): Promise<PortOutcome<null>> {
      if (!FIELD_ID.test(fieldId)) throw new Error('WRITE_PATH_NOT_ALLOWED');
      try { const r = await send('POST', RESTORE_PATH(fieldId)); return classify(r, nowMs) ?? { status: 'OK', value: null }; }
      catch (e) { if (e instanceof Error && e.message === 'WRITE_PATH_NOT_ALLOWED') throw e; return { status: 'ERROR', transient: true }; }   // the write MAY have been applied: the workflow re-reads
    },
  };
}
