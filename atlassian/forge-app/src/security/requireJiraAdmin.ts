/**
 * Server-side authorisation for privileged FirstTry operations (evidence collection, exports, scheduling).
 * Dashboard visibility is NOT authorisation: any user who can view a dashboard can call any resolver key through the bridge, so every
 * privileged resolver must call this itself. The check is the calling user's own Jira global ADMINISTER permission, read from Jira
 * (GET /rest/api/3/mypermissions) with the invoking user's identity. Fail closed: any error or ambiguity denies.
 */
import api from '@forge/api';
// @ts-ignore route() is exported from @forge/api but TS definitions may lag
const { route } = require('@forge/api') as typeof import('@forge/api');

export const ADMIN_REQUIRED_MESSAGE = 'Jira administrator permission is required for this action.';

export async function isJiraAdmin(): Promise<boolean> {
  try {
    const resp = await (api as any).asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, { headers: { Accept: 'application/json' } });
    if (!resp || resp.ok !== true) return false;
    const body = await resp.json();
    // Jira returns permissions as an object keyed by permission key: { permissions: { ADMINISTER: { havePermission: true } } }
    return body?.permissions?.ADMINISTER?.havePermission === true;
  } catch {
    return false;
  }
}

export function forbiddenResult() {
  return { ok: false, status: 'FORBIDDEN', reason: ADMIN_REQUIRED_MESSAGE, debugCode: 'ADMIN_REQUIRED' };
}
