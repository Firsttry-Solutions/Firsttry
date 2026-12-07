/**
 * Administrator-context project listing for the START-JOB resolver ONLY (R66 integration B). This is the single file of the collection plane that reads Jira as the INVOKING USER
 * (`api.asUser()`); it is imported lazily by `resolvers/enterprise/modules/collection.ts` after the central authorisation decision allowed the administrator, and is NOT reachable from
 * the scheduled handler or the queue consumer (a static test pins that: no `asUser` in any file those entries import). It performs one read-only GET: the project listing whose comparison
 * with the app's listing lets `projects` reach COMPLETE.
 */
import api from '@forge/api';
import type { AdminGrantsPort, AdminProjectPort } from './collectionExecutor';
const { route } = require('@forge/api') as { route: any };

export function forgeAdminProjectPort(): AdminProjectPort {
  return { projectSearch: (startAt, max) => (api as any).asUser().requestJira(route`/rest/api/3/project/search?startAt=${startAt}&maxResults=${max}`, { headers: { Accept: 'application/json' } }) };
}

/** The administrator's per-project grant reads (R68 B1): four read-only GETs as the invoking user. Same lazy, administrator-only reachability as the project listing above. */
export function forgeAdminGrantsPort(): AdminGrantsPort {
  const get = (r: any) => (api as any).asUser().requestJira(r, { headers: { Accept: 'application/json' } });
  return {
    permissionSchemes: () => get(route`/rest/api/3/permissionscheme?expand=all`),
    projectScheme: (key) => get(route`/rest/api/3/project/${key}/permissionscheme`),
    projectRoles: (key) => get(route`/rest/api/3/project/${key}/role`),
    projectRole: (key, id) => get(route`/rest/api/3/project/${key}/role/${id}`),
  };
}
