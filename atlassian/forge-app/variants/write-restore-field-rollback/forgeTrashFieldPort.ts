/**
 * ROLLBACK adapter (R77, VARIANT: not part of src/, not built, not wired). The inverse of a field restore is `POST /rest/api/3/field/{id}/trash` (documented: 200, Administer Jira, granular scope
 * `delete:field:jira`, classic `manage:jira-configuration` rejected). The same scope also authorises `DELETE /rest/api/3/field/{id}` (PERMANENT deletion): a scope cannot be narrowed to the trash
 * call, so this adapter's allowlist is the only barrier inside the app and the impact document says so. Runs as the invoking administrator (`asUser`).
 */
import api from '@forge/api';
import type { PortOutcome } from '../../src/domain/enterprise/writes/writePort';
import { parseRetryAfter } from '../../src/domain/enterprise/collection/retryAfter';

const { assumeTrustedRoute } = require('@forge/api') as { assumeTrustedRoute: (r: string) => unknown };
export interface FieldTrashRollbackPort { trashField(fieldId: string): Promise<PortOutcome<null>> }
export const TRASH_PATH = (id: string): string => `/rest/api/3/field/${id}/trash`;
export const trashPathAllowed = (path: string): boolean => typeof path === 'string' && path.length < 200 && /^\/rest\/api\/3\/field\/customfield_[0-9]{1,10}\/trash$/.test(path);

export function forgeTrashFieldPort(nowMs: () => number = Date.now): FieldTrashRollbackPort {
  return {
    async trashField(fieldId: string): Promise<PortOutcome<null>> {
      const path = TRASH_PATH(fieldId); if (!trashPathAllowed(path)) throw new Error('ROLLBACK_PATH_NOT_ALLOWED');
      try {
        const res = await (api as any).asUser().requestJira(assumeTrustedRoute(path), { method: 'POST', headers: { Accept: 'application/json' } }) as { ok: boolean; status: number; headers: { get(n: string): string | null } };
        if (res.ok) return { status: 'OK', value: null };
        if (res.status === 401 || res.status === 403) return { status: 'FORBIDDEN' };
        if (res.status === 404) return { status: 'NOT_FOUND' };
        if (res.status === 400 || res.status === 409) return { status: 'CONFLICT' };
        if (res.status === 429) { const ra = parseRetryAfter(res.headers.get('Retry-After'), nowMs()); return { status: 'RATE_LIMITED', retryAfterSec: ra.kind === 'SECONDS' ? ra.seconds : null }; }
        return { status: 'ERROR', transient: res.status >= 500 };
      } catch { return { status: 'ERROR', transient: true }; }
    },
  };
}
