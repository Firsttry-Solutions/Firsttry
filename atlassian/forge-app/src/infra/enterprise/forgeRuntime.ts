/**
 * The ONLY file of the enterprise infra layer that imports Forge. It hands the real `kvs`, `WhereConditions.beginsWith` and the as-user Jira permission request to
 * `createForgeEnterpriseDeps`. Importing this file has no side effect beyond the imports; nothing is called until the deps provider is evaluated, which
 * the registry does only when at least one enterprise module is registered.
 */
import api from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import type { ForgePorts } from './deps';
// @ts-ignore route() is exported from @forge/api but TS definitions may lag (same pattern as security/requireJiraAdmin.ts)
const { route } = require('@forge/api') as typeof import('@forge/api');

export function forgePorts(): ForgePorts {
  return {
    kvs,
    beginsWith: (prefix: string) => WhereConditions.beginsWith(prefix),
    requestMyPermissionsAsUser: () => (api as any).asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, { headers: { Accept: 'application/json' } }),
  };
}
