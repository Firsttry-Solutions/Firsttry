/**
 * Forge adapter of the deep access read port (R77 EFFCOV-DEEPER): READ-ONLY GETs as the INVOKING ADMINISTRATOR (`api.asUser()`), imported lazily by modules/accessDeepening.ts after the central authorisation decision.
 * An allowlist of exactly three paths (groups of one person, security levels of one project, one page of the members of one group); no body and no method other than GET, so no write is expressible. No scope beyond the shipped read:jira-user / read:jira-work.
 */
import api, * as forgeApi from '@forge/api';
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';

const assumeTrustedRoute = (r: string): unknown => (forgeApi as unknown as { assumeTrustedRoute: (x: string) => unknown }).assumeTrustedRoute(r);
const ALLOWED_RE: readonly RegExp[] = [/^\/rest\/api\/3\/user\/groups\?accountId=[A-Za-z0-9%:_-]{1,400}$/, /^\/rest\/api\/3\/project\/[A-Za-z0-9%_-]{1,40}\/securitylevel$/, /^\/rest\/api\/3\/group\/member\?groupname=[A-Za-z0-9%._~*()!'-]{1,800}&startAt=[0-9]{1,4}&maxResults=50$/];
export const deepPathAllowed = (path: string): boolean => typeof path === 'string' && path.length < 500 && ALLOWED_RE.some((re) => re.test(path));

export function forgeDeepAccessReadPort(): { get(path: string): Promise<HttpResponseLike> } {
  return {
    get: async (path: string) => {
      if (!deepPathAllowed(path)) throw new Error('DEEP_ACCESS_PATH_NOT_ALLOWED');
      return (api as any).asUser().requestJira(assumeTrustedRoute(path), { headers: { Accept: 'application/json' } });
    },
  };
}
